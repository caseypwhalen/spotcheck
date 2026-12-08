// judge.ts: runs one judge over a split, RUNS_PER_ITEM calls per item.
//
//   npm run judge -- --judge A|B --split pilot|dev --dry-run    prints the runId, the estimate and the
//                                                               prompts for the first item; no calls
//   npm run judge -- --judge A|B --split pilot|dev [--max-usd N]
//
// Writes runs/<runId>.jsonl (one Judgment per item per run) and runs/<runId>.meta.jsonl (one Run
// record per runNumber). Guards:
//   - reads items only, never the key or labels' contents;
//   - never overwrites a run (CLAUDE.md rule 8): refuses if either file for the runId exists;
//   - dev needs labels/dev.jsonl, labels/dev.freeze.json, data/key/adjudication.jsonl and
//     labels/dev.adjudication.freeze.json to exist first (rule 2: labels freeze and adjudication
//     finishes before any judge runs; the committed freeze records are the git evidence of that order);
//   - holdout is refused until the rubric and judge prompt are frozen (rule 7);
//   - prints counts, tokens and cost only, never verdicts or quotes, so judge output on dev is
//     not seen before adjudication (rule 2). The verdicts are in the run file.
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JUDGE_CONCURRENCY, JUDGE_MAX_USD, JUDGE_PROMPT_VERSION, JUDGES, PATHS, RUNS_PER_ITEM, THINKING, type JudgeKey } from "../src/config";
import { judgeItems, judgeSystemPrompt, judgeUserPrompt, makeRunId, promptDigest, type JudgeStats, type RunConfig } from "../src/judge";
import { anthropicCall, assertModelReady, costUsd, envValue, type Usage } from "../src/llm";
import { Item, Run, type Split } from "../src/schema";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const path = (p: string) => resolve(ROOT, p);
const USAGE = "usage: npm run judge -- --judge A|B --split pilot|dev [--dry-run] [--max-usd N]";

/** Rough per-call token counts for the up-front estimate (policy + rubric ~3K in; adaptive thinking at medium effort). */
const ESTIMATE = { inputTokens: 3_500, outputTokens: 2_000 };

type Args = { judge: JudgeKey; split: Split; dryRun: boolean; maxUsd: number };

function parseArgs(args: string[]): Args {
  let judge: string | undefined;
  let split: string | undefined;
  let dryRun = false;
  let maxUsd = JUDGE_MAX_USD;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--judge") judge = args[++i];
    else if (a === "--split") split = args[++i];
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--max-usd") {
      maxUsd = Number(args[++i]);
      if (!(maxUsd > 0)) throw new Error(`--max-usd needs a positive number\n${USAGE}`);
    } else throw new Error(`unknown argument: ${a}\n${USAGE}`);
  }
  if (judge !== "A" && judge !== "B") throw new Error(`--judge must be A or B (Judge C comes after A and B work end to end)\n${USAGE}`);
  if (split === "holdout") throw new Error("holdout is not judged until the rubric and judge prompt are frozen (CLAUDE.md rule 7).");
  if (split !== "pilot" && split !== "dev") throw new Error(`--split must be pilot or dev\n${USAGE}`);
  return { judge, split, dryRun, maxUsd };
}

function loadItems(split: Split): Item[] {
  const file = split === "pilot" ? PATHS.pilotItems : PATHS.items;
  if (!existsSync(path(file))) throw new Error(`${file} not found.`);
  const items = readFileSync(path(file), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l, n) => {
      const r = Item.safeParse(JSON.parse(l));
      if (!r.success) throw new Error(`${file} line ${n + 1} is not a valid item.`);
      return r.data;
    })
    .filter((it) => it.split === split);
  if (items.length === 0) throw new Error(`no ${split} items in ${file}.`);
  if (new Set(items.map((i) => i.id)).size !== items.length) throw new Error(`${file} repeats an item ID.`);
  return items;
}

async function main(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  if (args.split === "dev" && !existsSync(path(`${PATHS.labelsDir}/dev.jsonl`))) {
    throw new Error(`${PATHS.labelsDir}/dev.jsonl not found. Dev labels must be frozen before any judge runs on dev (CLAUDE.md rule 2).`);
  }
  if (args.split === "dev" && !existsSync(path(`${PATHS.labelsDir}/dev.freeze.json`))) {
    throw new Error(`${PATHS.labelsDir}/dev.freeze.json not found. Dev labels must be frozen before any judge runs on dev (CLAUDE.md rule 2).`);
  }
  if (args.split === "dev" && !existsSync(path(PATHS.adjudication))) {
    throw new Error(`${PATHS.adjudication} not found. Finish adjudication before any judge runs on dev (npm run adjudicate -- --split dev; CLAUDE.md rule 2).`);
  }
  if (args.split === "dev" && !existsSync(path(`${PATHS.labelsDir}/dev.adjudication.freeze.json`))) {
    throw new Error(`${PATHS.labelsDir}/dev.adjudication.freeze.json not found. Commit it before any judge runs on dev (CLAUDE.md rule 2).`);
  }
  const judge = JUDGES[args.judge];
  const items = loadItems(args.split);
  const policy = readFileSync(path(PATHS.policy), "utf8");
  const rubricJson = readFileSync(path(PATHS.rubric), "utf8");
  const rubricVersion = (JSON.parse(rubricJson) as { version: string }).version;

  const system = judgeSystemPrompt(policy, rubricJson);
  const cfg: RunConfig = {
    model: judge.model.id,
    rubricVersion,
    promptVersion: JUDGE_PROMPT_VERSION,
    // promptDigest is not sent to the API; it is recorded here so a run file names the exact prompt.
    settings: { ...judge.settings, thinking: THINKING, promptDigest: promptDigest(system) },
    split: args.split,
  };
  const runId = makeRunId(judge.name, cfg);
  const files = { judgments: `${PATHS.runsDir}/${runId}.jsonl`, meta: `${PATHS.runsDir}/${runId}.meta.jsonl` };
  for (const f of Object.values(files)) {
    if (existsSync(path(f))) throw new Error(`${f} already exists. A run is never overwritten; change the configuration for a new runId.`);
  }

  assertModelReady(judge.name, judge.model);
  const calls = items.length * RUNS_PER_ITEM;
  const estimate = costUsd(judge.model, { inputTokens: calls * ESTIMATE.inputTokens, outputTokens: calls * ESTIMATE.outputTokens });
  console.log(`${runId}: ${judge.model.id} (effort ${judge.settings.effort}, prompt ${cfg.settings.promptDigest}), ${items.length} ${args.split} items x ${RUNS_PER_ITEM} runs.`);
  console.log(`${calls} calls before retries, estimated $${estimate.toFixed(2)}; stops at $${args.maxUsd.toFixed(2)}.`);

  if (args.dryRun) {
    console.log("\n--- system prompt ---\n" + system);
    console.log("\n--- user prompt, first item ---\n" + judgeUserPrompt(items[0]!));
    console.log("\nDry run: no model calls, nothing written.");
    return;
  }

  const envPath = path(".env");
  const envText = existsSync(envPath) ? readFileSync(envPath, "utf8") : null;
  const apiKey = envValue("ANTHROPIC_API_KEY", envText, process.env.ANTHROPIC_API_KEY);
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is missing from .env and the shell.");

  const total: Usage = { inputTokens: 0, outputTokens: 0 };
  const spent = () => costUsd(judge.model, total);
  const call = anthropicCall(judge.model, judge.settings, new Anthropic({ apiKey, maxRetries: 4 }));
  let result;
  try {
    result = await judgeItems(system, items, runId, {
      call,
      spend: (u) => {
        total.inputTokens += u.inputTokens;
        total.outputTokens += u.outputTokens;
        if (spent() > args.maxUsd) throw new Error(`spent $${spent().toFixed(2)}, over the $${args.maxUsd.toFixed(2)} cap`);
      },
    }, JUDGE_CONCURRENCY);
  } catch (e) {
    throw new Error(`${(e as Error).message}. Nothing written; spent $${spent().toFixed(2)}.`);
  }

  const createdAt = new Date().toISOString();
  const runs = result.usage.map((u, i) =>
    Run.parse({
      runId,
      model: cfg.model,
      rubricVersion,
      promptVersion: cfg.promptVersion,
      runNumber: i + 1,
      split: args.split,
      settings: cfg.settings,
      ...u,
      costUsd: Number(costUsd(judge.model, u).toFixed(6)),
      createdAt,
    }),
  );
  mkdirSync(path(PATHS.runsDir), { recursive: true });
  const jsonl = (xs: unknown[]) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";
  writeFileSync(path(files.judgments), jsonl(result.judgments), { flag: "wx" });
  writeFileSync(path(files.meta), jsonl(runs), { flag: "wx" });

  console.log(`Wrote ${result.judgments.length} judgments to ${files.judgments} (${total.inputTokens} in, ${total.outputTokens} out tokens, $${spent().toFixed(2)}).`);
  for (const r of runs) {
    const js = result.judgments.filter((j) => j.runNumber === r.runNumber);
    const errors = js.filter((j) => j.status === "error").length;
    console.log(`  run ${r.runNumber}: ${js.length - errors} ok, ${errors} error; $${r.costUsd.toFixed(2)}`);
  }
  printStats(result.stats);
}

/** Counts only; no verdicts or quotes. */
function printStats(s: JudgeStats): void {
  const bad = Object.entries(s.badResponses).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
  const checks = Object.entries(s.checkFailures).map(([k, n]) => `${k} ${n}`).join(", ");
  console.log(`  ${s.calls} calls, ${s.retries} retries, ${s.refusals} refusals, ${s.errors} errors; unusable: ${bad}; rejected answers: ${checks}`);
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`judge: ${(e as Error).message}`);
  process.exit(1);
});
