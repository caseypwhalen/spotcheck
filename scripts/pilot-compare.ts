// pilot-compare.ts: the pilot judges' runs against the pilot key (CLAUDE.md step 2).
//
//   npm run pilot-compare -- --audit   writes data/pilot/clean-audit.md: every clean reply, blind,
//                                      for Casey to audit before reading any judge result
//   npm run pilot-compare              writes data/pilot/comparison.md; refuses until every
//                                      verdict on the audit sheet is filled in
//
// Reads data/pilot/ and runs/pilot-*; never data/key/. Prints file paths only, no results, so the
// audit stays blind even in the terminal. Both outputs are under data/pilot/ (git-ignored).
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODELS, PATHS, type ModelConfig } from "../src/config";
import { auditSheet, buildReport, rows, unfilledVerdicts, type JudgeRuns, type PilotInput, type WriterMeta } from "../src/pilot-compare";
import { Item, Judgment, KeyEntry, Run } from "../src/schema";
import type { LogEntry } from "../src/writer";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const path = (p: string) => resolve(ROOT, p);
const AUDIT = `${PATHS.pilotDir}/clean-audit.md`;
const REPORT = `${PATHS.pilotDir}/comparison.md`;
const JUDGE_LABELS = { judgeA: "Judge A", judgeB: "Judge B" } as const;

const jsonl = (file: string) =>
  readFileSync(path(file), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as unknown);

function modelFor(id: string): ModelConfig {
  const m = Object.values(MODELS).find((x) => x.id === id);
  if (!m) throw new Error(`no model in src/config.ts with ID ${id}`);
  return m;
}

function loadJudges(): JudgeRuns[] {
  const files = existsSync(path(PATHS.runsDir)) ? readdirSync(path(PATHS.runsDir)) : [];
  return (Object.keys(JUDGE_LABELS) as (keyof typeof JUDGE_LABELS)[]).map((name) => {
    const metas = files.filter((f) => f.startsWith(`pilot-${name}-`) && f.endsWith(".meta.jsonl"));
    if (metas.length !== 1) throw new Error(`expected one pilot run for ${name} in ${PATHS.runsDir}/, found ${metas.length}`);
    const runId = metas[0]!.replace(/\.meta\.jsonl$/, "");
    const runs = jsonl(`${PATHS.runsDir}/${metas[0]}`).map((r) => Run.parse(r));
    const judgments = jsonl(`${PATHS.runsDir}/${runId}.jsonl`).map((j) => Judgment.parse(j));
    if (runs.some((r) => r.runId !== runId || r.split !== "pilot") || judgments.some((j) => j.runId !== runId)) {
      throw new Error(`${runId}: records name a different runId or split`);
    }
    return { label: JUDGE_LABELS[name], model: modelFor(runs[0]!.model), runs, judgments };
  });
}

function load(withJudges: boolean): PilotInput {
  for (const f of [PATHS.pilotItems, PATHS.pilotKey, PATHS.pilotWriterLog, PATHS.pilotMeta]) {
    if (!existsSync(path(f))) throw new Error(`${f} not found. Run the pilot first.`);
  }
  return {
    items: jsonl(PATHS.pilotItems).map((x) => Item.parse(x)),
    key: jsonl(PATHS.pilotKey).map((x) => KeyEntry.parse(x)),
    log: jsonl(PATHS.pilotWriterLog) as LogEntry[],
    writer: JSON.parse(readFileSync(path(PATHS.pilotMeta), "utf8")) as WriterMeta,
    judges: withJudges ? loadJudges() : [],
  };
}

function main(argv: string[]): void {
  const audit = argv.includes("--audit");
  if (argv.some((a) => a !== "--audit")) throw new Error("usage: npm run pilot-compare [-- --audit]");
  const input = load(!audit);
  const { sheet, mapping } = auditSheet(rows(input));

  if (audit) {
    if (existsSync(path(AUDIT))) throw new Error(`${AUDIT} already exists; it may hold your verdicts. Delete it yourself to start over.`);
    writeFileSync(path(AUDIT), sheet + "\n", { flag: "wx" });
    console.log(`Wrote ${AUDIT} (${mapping.length} replies). Fill in every verdict line, then run: npm run pilot-compare`);
    return;
  }

  if (!existsSync(path(AUDIT))) throw new Error(`do the blind audit first: npm run pilot-compare -- --audit`);
  const left = unfilledVerdicts(readFileSync(path(AUDIT), "utf8"));
  if (left > 0) throw new Error(`${AUDIT} has ${left} blank verdicts. Finish the blind audit before reading judge results.`);
  writeFileSync(path(REPORT), buildReport(input, mapping) + "\n");
  console.log(`Wrote ${REPORT}.`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`pilot-compare: ${(e as Error).message}`);
  process.exit(1);
}
