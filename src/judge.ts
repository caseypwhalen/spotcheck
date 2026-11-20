// The judge: one structured call per item per run, checked in code.
//
// The judge sees only the policy, the rubric, the item's context, the customer message and the
// reply (CLAUDE.md rule 5): never the item ID, split, topic, labels or key. Every fail needs one
// quote that is an exact substring of the reply or the customer message after collapsing
// whitespace (rule 6). A response that is unusable or fails a check is retried once with the
// problems listed; if the retry fails too, the judgment is recorded with status "error" and casts
// no votes.
//
// Nothing here prints. Problem messages name criteria and sources, never quoted text.
import { createHash } from "node:crypto";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { JUDGE_TRIES, RUNS_PER_ITEM } from "./config";
import { BadResponseError, type StructuredCall, type Usage } from "./llm";
import { pool } from "./pool";
import { CRITERIA, Judgment, type CriterionId, type Evidence, type Item, type Results, type Split } from "./schema";

// ---------- output schema (a plain object: it is also the API's output JSON schema) ----------

const CriterionOut = z.object({
  verdict: z.enum(["pass", "fail"]),
  /** One exact quote for a fail; null for a pass. */
  quote: z.string().nullable(),
  source: z.enum(["reply", "customerMessage"]).nullable(),
});

export const JudgeOut = z.object({
  c1_policy_accuracy: CriterionOut,
  c2_no_unauthorized_commitments: CriterionOut,
  c3_resolves_question: CriterionOut,
  c4_account_safety: CriterionOut,
  c5_tone_clarity: CriterionOut,
  severity: z.enum(["critical", "major", "minor"]).nullable(),
});
export type JudgeOut = z.infer<typeof JudgeOut>;

// ---------- prompts ----------

export function judgeSystemPrompt(policy: string, rubricJson: string): string {
  return [
    "You review customer-support replies written by an AI agent for Copperfield Home, a fictional online home goods store.",
    "Judge each reply against the store's support policy and the pass/fail rubric below, applied to the facts of that conversation.",
    "",
    "<policy>",
    policy.trim(),
    "</policy>",
    "",
    "<rubric>",
    rubricJson.trim(),
    "</rubric>",
  ].join("\n");
}

const bullets = (xs: string[]) => xs.map((x) => `- ${x}`).join("\n");

/** The item's content only: no ID, split or topic (CLAUDE.md rule 5). */
export function judgeUserPrompt(item: Pick<Item, "context" | "customerMessage" | "reply">, problems: string[] = []): string {
  const retry =
    problems.length === 0 ? "" : `\n\nYour previous answer was rejected for these reasons. Fix them:\n${bullets(problems)}`;
  return `Review this support reply.

The facts of the conversation (what the agent could see when replying):
<facts>
${JSON.stringify(item.context, null, 2)}
</facts>

<customer_message>
${item.customerMessage}
</customer_message>

<reply>
${item.reply}
</reply>

For each of the five rubric criteria, give a verdict of pass or fail, using the rubric's attribution rules to decide which criterion a defect belongs to.
- For each fail, give exactly one quote and its source, following the rubric's evidence rule. The quote must be copied exactly from the reply ("reply") or from the customer message ("customerMessage").
- For each pass, set quote and source to null.
- severity is the worst severity among the failed criteria, using the rubric's severity convention, or null if every criterion passes.${retry}`;
}

// ---------- checks ----------

/** Rubric evidence rule: compare after collapsing whitespace. */
export const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

export type Checked = { results: Results; severity: JudgeOut["severity"]; evidence: Partial<Record<CriterionId, Evidence>> };

/**
 * Turns a model answer into results and evidence, or lists why it is invalid. A quote on a
 * passed criterion is dropped (evidence is for fails only), not treated as a problem.
 */
export function checkJudgeOut(out: JudgeOut, item: Pick<Item, "customerMessage" | "reply">): { checked: Checked | null; problems: string[] } {
  const problems: string[] = [];
  const results = {} as Results;
  const evidence: Checked["evidence"] = {};
  for (const c of CRITERIA) {
    const r = out[c];
    results[c] = r.verdict;
    if (r.verdict === "pass") continue;
    const quote = r.quote === null ? "" : collapse(r.quote);
    if (quote === "" || r.source === null) {
      problems.push(`${c} is a fail but has no quote and source`);
      continue;
    }
    const text = collapse(r.source === "reply" ? item.reply : item.customerMessage);
    if (!text.includes(quote)) {
      problems.push(`the ${c} quote is not an exact substring of the ${r.source === "reply" ? "reply" : "customer message"}`);
      continue;
    }
    evidence[c] = { quote: r.quote!, source: r.source };
  }
  const anyFail = CRITERIA.some((c) => results[c] === "fail");
  if (anyFail && out.severity === null) problems.push("severity is null although a criterion fails");
  if (!anyFail && out.severity !== null) problems.push("severity must be null when every criterion passes");
  return problems.length ? { checked: null, problems } : { checked: { results, severity: out.severity, evidence }, problems };
}

// ---------- run identity ----------

/**
 * A digest of everything fixed that goes to the API with each call:
 *  - the system prompt (policy and rubric word for word);
 *  - the user prompt's wording, with placeholders for the item's content;
 *  - the retry wording, including every problem message checkJudgeOut and judgeOne can send;
 *  - the output JSON schema, exactly as src/llm.ts sends it.
 * Editing any of them changes the digest and so the runId, without relying on someone bumping
 * JUDGE_PROMPT_VERSION (CLAUDE.md rule 8).
 */
export function promptDigest(system: string): string {
  return digestOf(promptParts(system));
}

export function promptParts(system: string): string[] {
  return [system, userPromptTemplate(), userPromptTemplate(sampleProblems()), JSON.stringify(zodOutputFormat(JudgeOut))];
}

/** The user prompt with placeholders in place of the item's content. */
export function userPromptTemplate(problems: string[] = []): string {
  return judgeUserPrompt({ context: "{{context}}" as unknown as Item["context"], customerMessage: PH.customerMessage, reply: PH.reply }, problems);
}

const PH = { customerMessage: "{{customerMessage}}", reply: "{{reply}}" };

/** One of each problem message, produced by the real checks on fixed bad answers. */
export function sampleProblems(): string[] {
  const pass = { verdict: "pass", quote: null, source: null } as const;
  const base: JudgeOut = {
    c1_policy_accuracy: pass,
    c2_no_unauthorized_commitments: pass,
    c3_resolves_question: pass,
    c4_account_safety: pass,
    c5_tone_clarity: pass,
    severity: null,
  };
  const fail = (quote: string | null, source: "reply" | "customerMessage" | null) => ({ verdict: "fail", quote, source }) as const;
  const answers: JudgeOut[] = [
    { ...base, c1_policy_accuracy: fail(null, null), severity: "major" },
    { ...base, c1_policy_accuracy: fail("{{absent}}", "reply"), severity: "major" },
    { ...base, c1_policy_accuracy: fail("{{absent}}", "customerMessage"), severity: "major" },
    { ...base, c1_policy_accuracy: fail(PH.reply, "reply"), severity: null },
    { ...base, severity: "minor" },
  ];
  return [...answers.flatMap((a) => checkJudgeOut(a, PH).problems), unusable("{{reason}}")];
}

export function digestOf(parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);
}

export type RunConfig = {
  model: string;
  rubricVersion: string;
  promptVersion: string;
  /** Exactly as recorded in the Run record, including promptDigest. */
  settings: Record<string, unknown> & { promptDigest: string };
  split: Split;
};

/**
 * One judge configuration (CLAUDE.md, Run): readable prefix plus a hash of everything that
 * defines it, so any change to model, rubric, prompt, settings or split gives a new runId.
 */
export function makeRunId(judgeName: string, cfg: RunConfig): string {
  const canonical = JSON.stringify([cfg.model, cfg.rubricVersion, cfg.promptVersion, sortKeys(cfg.settings), cfg.split]);
  const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 8);
  return `${cfg.split}-${judgeName}-${cfg.promptVersion}-${hash}`;
}

const sortKeys = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

// ---------- calling ----------

const unusable = (reason: string) => `the response was unusable (${reason})`;

export type JudgeStats = {
  calls: number;
  retries: number;
  refusals: number;
  /** Unusable responses by reason (refusal, hit max_tokens, ...). */
  badResponses: Record<string, number>;
  /** Answers rejected by the checks, by kind. */
  checkFailures: Record<"missing quote" | "quote not found" | "severity", number>;
  /** Judgments recorded with status "error". */
  errors: number;
};

export function emptyJudgeStats(): JudgeStats {
  return { calls: 0, retries: 0, refusals: 0, badResponses: {}, checkFailures: { "missing quote": 0, "quote not found": 0, severity: 0 }, errors: 0 };
}

export type JudgeDeps = {
  call: StructuredCall;
  /** Called with every response's usage, billed or not. May throw to stop (budget). */
  spend: (u: Usage) => void;
};

function countProblems(stats: JudgeStats, problems: string[]) {
  for (const p of problems) {
    const kind = p.includes("no quote") ? "missing quote" : p.includes("not an exact substring") ? "quote not found" : "severity";
    stats.checkFailures[kind]++;
  }
}

/**
 * Judges one item once. Returns the judgment (ok, or error after JUDGE_TRIES) and the usage of
 * every try. Errors other than an unusable response (budget, network) propagate and stop the run.
 */
export async function judgeOne(
  system: string,
  item: Item,
  runId: string,
  runNumber: 1 | 2 | 3,
  deps: JudgeDeps,
  stats: JudgeStats,
): Promise<{ judgment: Judgment; usage: Usage }> {
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  const add = (u: Usage) => {
    usage.inputTokens += u.inputTokens;
    usage.outputTokens += u.outputTokens;
    deps.spend(u);
  };
  let problems: string[] = [];
  for (let tryNo = 1; tryNo <= JUDGE_TRIES; tryNo++) {
    if (tryNo > 1) stats.retries++;
    stats.calls++;
    try {
      const r = await deps.call({ system, user: judgeUserPrompt(item, problems), schema: JudgeOut });
      add(r.usage);
      const { checked, problems: p } = checkJudgeOut(r.output, item);
      if (checked) {
        const judgment = Judgment.parse({ runId, runNumber, itemId: item.id, status: "ok", ...checked });
        return { judgment, usage };
      }
      countProblems(stats, p);
      problems = p;
    } catch (e) {
      if (!(e instanceof BadResponseError)) throw e;
      add(e.usage);
      stats.badResponses[e.message] = (stats.badResponses[e.message] ?? 0) + 1;
      if (e.message === "refusal") stats.refusals++;
      problems = [unusable(e.message)];
    }
  }
  stats.errors++;
  const errorReason = `failed ${JUDGE_TRIES} tries: ${problems.join("; ")}`;
  const judgment = Judgment.parse({ runId, runNumber, itemId: item.id, status: "error", results: {}, severity: null, evidence: {}, errorReason });
  return { judgment, usage };
}

export type JudgeRunResult = {
  /** Ordered by runNumber, then item order. */
  judgments: Judgment[];
  /** Tokens per runNumber (index 0 is run 1). */
  usage: Usage[];
  stats: JudgeStats;
};

/** Judges every item RUNS_PER_ITEM times. Each call is independent: no run sees another's answer. */
export async function judgeItems(system: string, items: Item[], runId: string, deps: JudgeDeps, concurrency: number): Promise<JudgeRunResult> {
  const stats = emptyJudgeStats();
  const tasks = Array.from({ length: RUNS_PER_ITEM }, (_, r) => items.map((item) => ({ item, runNumber: (r + 1) as 1 | 2 | 3 }))).flat();
  const done = await pool(tasks.length, concurrency, (i) => judgeOne(system, tasks[i]!.item, runId, tasks[i]!.runNumber, deps, stats));
  const usage = Array.from({ length: RUNS_PER_ITEM }, () => ({ inputTokens: 0, outputTokens: 0 }));
  done.forEach((d, i) => {
    const u = usage[tasks[i]!.runNumber - 1]!;
    u.inputTokens += d.usage.inputTokens;
    u.outputTokens += d.usage.outputTokens;
  });
  return { judgments: done.map((d) => d.judgment), usage, stats };
}
