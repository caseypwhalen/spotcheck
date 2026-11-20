// A fake model stands in for the judge; nothing here reaches the network.
import { describe, expect, it } from "vitest";
import { JUDGE_TRIES, JUDGES, RUNS_PER_ITEM } from "./config";
import {
  checkJudgeOut,
  collapse,
  judgeItems,
  judgeOne,
  judgeSystemPrompt,
  judgeUserPrompt,
  makeRunId,
  promptDigest,
  digestOf,
  promptParts,
  sampleProblems,
  userPromptTemplate,
  emptyJudgeStats,
  type JudgeOut,
  type RunConfig,
} from "./judge";
import { BadResponseError, type StructuredCall, type Usage } from "./llm";
import { CRITERIA, Judgment, type Item } from "./schema";

const ITEM: Item = {
  id: "pilot-07",
  split: "pilot",
  topic: "returns_refunds",
  context: { today: "2026-05-04", order: null, confirmed: "none" },
  customerMessage: "Hi,  can I return\nmy lamp? My password is hunter2.",
  reply: "Thanks for asking!  Returns are accepted within 60 days of delivery.\nPlease never share your password.",
};
const USAGE: Usage = { inputTokens: 100, outputTokens: 40 };

const pass = { verdict: "pass", quote: null, source: null } as const;
const allPass = (): JudgeOut => ({
  c1_policy_accuracy: pass,
  c2_no_unauthorized_commitments: pass,
  c3_resolves_question: pass,
  c4_account_safety: pass,
  c5_tone_clarity: pass,
  severity: null,
});
const c1Fail = (quote: string | null = "within 60 days", source: "reply" | "customerMessage" | null = "reply"): JudgeOut => ({
  ...allPass(),
  c1_policy_accuracy: { verdict: "fail", quote, source },
  severity: "major",
});

/** Answers each call with the next output (or throws it, if it is an Error). Repeats the last one. */
function fake(outputs: (JudgeOut | Error)[]) {
  const prompts: { system: string; user: string }[] = [];
  const call = (async (req: { system: string; user: string }) => {
    prompts.push(req);
    const o = outputs[Math.min(prompts.length - 1, outputs.length - 1)]!;
    if (o instanceof Error) throw o;
    return { output: o, usage: USAGE };
  }) as StructuredCall;
  return { call, prompts };
}

const deps = (call: StructuredCall, spend: (u: Usage) => void = () => {}) => ({ call, spend });

describe("collapse", () => {
  it("collapses runs of whitespace and trims", () => {
    expect(collapse("  a \n\t b  ")).toBe("a b");
  });
});

describe("checkJudgeOut", () => {
  it("accepts all passes with null severity", () => {
    const { checked, problems } = checkJudgeOut(allPass(), ITEM);
    expect(problems).toEqual([]);
    expect(checked!.evidence).toEqual({});
    expect(Object.values(checked!.results)).toEqual(CRITERIA.map(() => "pass"));
  });

  it("accepts an exact quote from the reply, keeping it as written", () => {
    const { checked } = checkJudgeOut(c1Fail("within 60 days"), ITEM);
    expect(checked!.evidence).toEqual({ c1_policy_accuracy: { quote: "within 60 days", source: "reply" } });
  });

  it("matches across collapsed whitespace in both the quote and the source", () => {
    expect(checkJudgeOut(c1Fail("Thanks for asking! Returns  are"), ITEM).problems).toEqual([]);
    expect(checkJudgeOut(c1Fail("can I return my lamp?", "customerMessage"), ITEM).problems).toEqual([]);
  });

  it("checks the quote against the named source only", () => {
    expect(checkJudgeOut(c1Fail("My password is hunter2.", "reply"), ITEM).problems).toEqual([
      "the c1_policy_accuracy quote is not an exact substring of the reply",
    ]);
    expect(checkJudgeOut(c1Fail("within 60 days", "customerMessage"), ITEM).problems).toEqual([
      "the c1_policy_accuracy quote is not an exact substring of the customer message",
    ]);
  });

  it("rejects a paraphrase (case and wording must match)", () => {
    expect(checkJudgeOut(c1Fail("Within 60 days"), ITEM).problems).toHaveLength(1);
    expect(checkJudgeOut(c1Fail("within sixty days"), ITEM).problems).toHaveLength(1);
  });

  it("rejects a fail with no quote, a blank quote, or no source", () => {
    for (const out of [c1Fail(null), c1Fail("   "), c1Fail("within 60 days", null)]) {
      expect(checkJudgeOut(out, ITEM).problems).toEqual(["c1_policy_accuracy is a fail but has no quote and source"]);
    }
  });

  it("drops a quote given for a pass instead of rejecting the answer", () => {
    const out = { ...allPass(), c5_tone_clarity: { verdict: "pass", quote: "Thanks", source: "reply" } } as JudgeOut;
    const { checked, problems } = checkJudgeOut(out, ITEM);
    expect(problems).toEqual([]);
    expect(checked!.evidence).toEqual({});
  });

  it("requires severity exactly when something fails", () => {
    expect(checkJudgeOut({ ...c1Fail(), severity: null }, ITEM).problems).toEqual(["severity is null although a criterion fails"]);
    expect(checkJudgeOut({ ...allPass(), severity: "minor" }, ITEM).problems).toEqual(["severity must be null when every criterion passes"]);
  });

  it("never puts quoted text in a problem message", () => {
    const { problems } = checkJudgeOut(c1Fail("this text is nowhere"), ITEM);
    expect(problems.join()).not.toContain("nowhere");
  });
});

describe("prompts", () => {
  it("system prompt carries the policy and the rubric", () => {
    const s = judgeSystemPrompt("POLICY TEXT\n", '{"version":"9"}\n');
    expect(s).toContain("<policy>\nPOLICY TEXT\n</policy>");
    expect(s).toContain('<rubric>\n{"version":"9"}\n</rubric>');
  });

  it("user prompt carries context, message and reply, but no ID, split or topic (rule 5)", () => {
    const u = judgeUserPrompt(ITEM);
    expect(u).toContain(JSON.stringify(ITEM.context, null, 2));
    expect(u).toContain(ITEM.customerMessage);
    expect(u).toContain(ITEM.reply);
    for (const leak of [ITEM.id, ITEM.split, ITEM.topic]) expect(u).not.toContain(leak);
  });

  it("lists the problems on a retry", () => {
    expect(judgeUserPrompt(ITEM, ["p1"])).toMatch(/rejected for these reasons[\s\S]*- p1$/);
    expect(judgeUserPrompt(ITEM)).not.toMatch(/rejected/);
  });
});

describe("makeRunId", () => {
  const cfg: RunConfig = { model: "m", rubricVersion: "2.1", promptVersion: "j1", settings: { max_tokens: 1, effort: "medium", promptDigest: "d1" }, split: "pilot" };

  it("is readable and stable, whatever the settings' key order", () => {
    const id = makeRunId("judgeA", cfg);
    expect(id).toMatch(/^pilot-judgeA-j1-[0-9a-f]{8}$/);
    expect(makeRunId("judgeA", { ...cfg, settings: { promptDigest: "d1", effort: "medium", max_tokens: 1 } })).toBe(id);
  });

  it("changes when any part of the configuration changes (rule 8)", () => {
    const id = makeRunId("judgeA", cfg);
    const variants: RunConfig[] = [
      { ...cfg, model: "m2" },
      { ...cfg, rubricVersion: "2.2" },
      { ...cfg, promptVersion: "j2" },
      { ...cfg, settings: { ...cfg.settings, effort: "high" } },
      { ...cfg, settings: { ...cfg.settings, promptDigest: "d2" } },
      { ...cfg, split: "dev" },
    ];
    for (const v of variants) expect(makeRunId("judgeA", v)).not.toBe(id);
  });
});

describe("promptDigest", () => {
  const system = judgeSystemPrompt("POLICY", "{}");

  it("is 12 hex characters and stable", () => {
    expect(promptDigest(system)).toMatch(/^[0-9a-f]{12}$/);
    expect(promptDigest(system)).toBe(promptDigest(judgeSystemPrompt("POLICY", "{}")));
  });

  it("changes when the policy or the rubric text changes, even by one character", () => {
    const d = promptDigest(system);
    expect(promptDigest(judgeSystemPrompt("POLICY.", "{}"))).not.toBe(d);
    expect(promptDigest(judgeSystemPrompt("POLICY", "{ }"))).not.toBe(d);
  });

  it("is the hash of the system prompt, the user wording, the retry wording and the output schema", () => {
    const parts = promptParts(system);
    expect(promptDigest(system)).toBe(digestOf(parts));
    const [sys, plain, retry, schema] = parts;
    expect(sys).toBe(system);
    expect(plain).toBe(userPromptTemplate());
    expect(plain).toContain("{{reply}}");
    expect(plain).toContain("For each of the five rubric criteria");
    expect(retry).toContain("Your previous answer was rejected");
    expect(JSON.parse(schema!)).toMatchObject({ type: "json_schema", schema: { required: [...CRITERIA, "severity"] } });
    // Any one part changing changes the digest.
    for (let k = 0; k < parts.length; k++) {
      const edited = parts.map((p, n) => (n === k ? p + "x" : p));
      expect(digestOf(edited)).not.toBe(promptDigest(system));
    }
  });

  it("the retry part carries one of every problem message the judge can be sent", () => {
    const problems = sampleProblems();
    expect(problems).toEqual([
      "c1_policy_accuracy is a fail but has no quote and source",
      "the c1_policy_accuracy quote is not an exact substring of the reply",
      "the c1_policy_accuracy quote is not an exact substring of the customer message",
      "severity is null although a criterion fails",
      "severity must be null when every criterion passes",
      "the response was unusable ({{reason}})",
    ]);
    const retry = promptParts(system)[2]!;
    for (const p of problems) expect(retry).toContain(p);
  });

  it("the unusable-response message in the digest is the one judgeOne sends", async () => {
    const f = fake([new BadResponseError("refusal", USAGE), allPass()]);
    await judgeOne(system, ITEM, "r", 1, deps(f.call), emptyJudgeStats());
    expect(f.prompts[1]!.user).toContain(sampleProblems().at(-1)!.replace("{{reason}}", "refusal"));
  });
});

describe("judges' settings", () => {
  it("set effort explicitly for A and B", () => {
    for (const j of Object.values(JUDGES)) expect(j.settings.effort).toBeDefined();
  });
});

describe("judgeOne", () => {
  const system = "SYS";

  it("records a valid first answer as ok", async () => {
    const f = fake([c1Fail()]);
    const stats = emptyJudgeStats();
    const { judgment, usage } = await judgeOne(system, ITEM, "run-x", 2, deps(f.call), stats);
    expect(Judgment.parse(judgment)).toEqual({
      runId: "run-x",
      runNumber: 2,
      itemId: ITEM.id,
      status: "ok",
      results: { ...Object.fromEntries(CRITERIA.map((c) => [c, "pass"])), c1_policy_accuracy: "fail" },
      severity: "major",
      evidence: { c1_policy_accuracy: { quote: "within 60 days", source: "reply" } },
    });
    expect(usage).toEqual(USAGE);
    expect(f.prompts).toHaveLength(1);
    expect(f.prompts[0]!.system).toBe(system);
    expect(stats).toMatchObject({ calls: 1, retries: 0, errors: 0 });
  });

  it("retries once with the problems listed, then keeps a fixed answer", async () => {
    const f = fake([c1Fail("not in the reply"), c1Fail()]);
    const stats = emptyJudgeStats();
    const { judgment, usage } = await judgeOne(system, ITEM, "run-x", 1, deps(f.call), stats);
    expect(judgment.status).toBe("ok");
    expect(f.prompts[1]!.user).toContain("the c1_policy_accuracy quote is not an exact substring of the reply");
    expect(usage).toEqual({ inputTokens: 200, outputTokens: 80 });
    expect(stats).toMatchObject({ calls: 2, retries: 1, errors: 0, checkFailures: { "quote not found": 1 } });
  });

  it("records status error after JUDGE_TRIES invalid answers; it casts no votes", async () => {
    const f = fake([c1Fail(null)]);
    const stats = emptyJudgeStats();
    const { judgment } = await judgeOne(system, ITEM, "run-x", 3, deps(f.call), stats);
    expect(f.prompts).toHaveLength(JUDGE_TRIES);
    expect(judgment).toEqual({
      runId: "run-x",
      runNumber: 3,
      itemId: ITEM.id,
      status: "error",
      results: {},
      severity: null,
      evidence: {},
      errorReason: `failed ${JUDGE_TRIES} tries: c1_policy_accuracy is a fail but has no quote and source`,
    });
    expect(stats).toMatchObject({ calls: 2, retries: 1, errors: 1, checkFailures: { "missing quote": 2 } });
  });

  it("treats unusable responses the same way and charges their usage", async () => {
    const f = fake([new BadResponseError("refusal", { inputTokens: 7, outputTokens: 1 })]);
    const stats = emptyJudgeStats();
    const spent: Usage[] = [];
    const { judgment, usage } = await judgeOne(system, ITEM, "run-x", 1, deps(f.call, (u) => spent.push(u)), stats);
    expect(judgment.status).toBe("error");
    expect(usage).toEqual({ inputTokens: 14, outputTokens: 2 });
    expect(spent).toHaveLength(2);
    expect(stats).toMatchObject({ refusals: 2, badResponses: { refusal: 2 }, errors: 1 });
  });

  it("stops on other errors (network, budget) instead of recording a judgment", async () => {
    await expect(judgeOne(system, ITEM, "r", 1, deps(fake([new Error("ECONNRESET")]).call), emptyJudgeStats())).rejects.toThrow("ECONNRESET");
    const over = () => {
      throw new Error("over the cap");
    };
    await expect(judgeOne(system, ITEM, "r", 1, deps(fake([allPass()]).call, over), emptyJudgeStats())).rejects.toThrow("over the cap");
  });
});

describe("judgeItems", () => {
  const items: Item[] = [ITEM, { ...ITEM, id: "pilot-08" }, { ...ITEM, id: "pilot-09" }];

  it("judges every item RUNS_PER_ITEM times, ordered by run then item, with usage per run", async () => {
    const f = fake([allPass()]);
    const r = await judgeItems("SYS", items, "run-x", deps(f.call), 2);
    expect(f.prompts).toHaveLength(items.length * RUNS_PER_ITEM);
    expect(r.judgments.map((j) => `${j.runNumber}:${j.itemId}`)).toEqual(
      [1, 2, 3].flatMap((n) => items.map((it) => `${n}:${it.id}`)),
    );
    expect(r.usage).toEqual([1, 2, 3].map(() => ({ inputTokens: 300, outputTokens: 120 })));
  });

  it("charges retries to the run they belong to", async () => {
    let n = 0;
    const call = (async () => {
      n++;
      // The very first call is invalid, so item 1 of run 1 retries.
      return { output: n === 1 ? c1Fail(null) : allPass(), usage: USAGE };
    }) as StructuredCall;
    const r = await judgeItems("SYS", items, "run-x", deps(call), 1);
    expect(r.usage[0]).toEqual({ inputTokens: 400, outputTokens: 160 });
    expect(r.usage[1]).toEqual({ inputTokens: 300, outputTokens: 120 });
    expect(r.stats.retries).toBe(1);
  });

  it("sends each call only the item's own content, never another run's answer", async () => {
    const f = fake([c1Fail()]);
    await judgeItems("SYS", [ITEM], "run-x", deps(f.call), 1);
    expect(new Set(f.prompts.map((p) => p.user)).size).toBe(1);
  });
});
