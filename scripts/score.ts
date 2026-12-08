// score.ts: the frozen evaluation (CLAUDE.md step 6, docs/finish-line.md PR 5).
//
//   npm run score -- --split dev
//
// Writes reports/<runId>.md for each headline judge run and reports/dev-summary.md (Judges A and
// B vs Casey's blind labels). Reports are derived files: a rerun overwrites them.
//
// Guards (refuse, never warn):
//   - dev only (holdout is sealed in v1, the pilot is never scored);
//   - reads the key and adjudication from data/published/ when present (npm run publish-dev-key),
//     else from data/key/; when both exist their dev rows must match;
//   - needs the frozen labels, the frozen adjudication (its SHA-256 must match the committed
//     freeze record), the key, items, plan and rubric; every record is parsed with its schema;
//   - headline = exactly one j1 runId per judge on the split, on the current rubric version;
//     other runIds on the split are listed in the report as exploratory and not scored;
//   - labels/changes.jsonl is optional, listed in the report, never applied to truth;
//   - prints the report paths and one line per judge, never item ids, key values or verdicts.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PATHS } from "../src/config";
import { checkSameDevRows, chooseKeySources } from "../src/publish-dev-key";
import { loadPlan } from "../src/plan";
import { plannedCounts, renderRunReport, renderSummary, terminalSummary, type ReportInput } from "../src/report";
import { ambiguousTable, buildRows, denominators, humanBaseline, scoreJudge, type JudgeRuns } from "../src/score";
import {
  checkAdjudicationFreeze,
  checkLabelFreeze,
  checkRubricVersion,
  parseJsonl,
  parseScoreArgs,
  requiredFiles,
  selectRuns,
  type MetaFile,
} from "../src/score-inputs";
import { Adjudication, Item, Judgment, KeyEntry, Label, LabelChange, Run } from "../src/schema";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const path = (p: string) => resolve(ROOT, p);
const read = (p: string) => readFileSync(path(p), "utf8");

function main(argv: string[]): void {
  const split = parseScoreArgs(argv);
  const labelsFile = `${PATHS.labelsDir}/${split}.jsonl`;
  const labelFreeze = `${PATHS.labelsDir}/${split}.freeze.json`;
  const adjFreeze = `${PATHS.labelsDir}/${split}.adjudication.freeze.json`;

  // The published dev copies (data/published/) when present, so a fresh clone can score; else data/key/.
  const src = chooseKeySources((p) => existsSync(path(p)), PATHS);
  for (const f of requiredFiles(split, { ...PATHS, key: src.key, adjudication: src.adjudication })) if (!existsSync(path(f))) throw new Error(`${f} not found.`);

  const labels = parseJsonl(read(labelsFile), Label, labelsFile);
  checkLabelFreeze(read(labelFreeze), labels.length, split, labelFreeze);
  const adjText = read(src.adjudication);
  const adjudications = parseJsonl(adjText, Adjudication, src.adjudication);
  checkAdjudicationFreeze(read(adjFreeze), adjText, adjudications.length, split, adjFreeze);

  // The key has no split field: its entries for this split are the ones whose itemId is a split item.
  const items = parseJsonl(read(PATHS.items), Item, PATHS.items).filter((it) => it.split === split);
  const ids = new Set(items.map((it) => it.id));
  for (const c of src.crossCheck) checkSameDevRows(read(c.private), read(c.published), ids, c.private, c.published);
  const key = parseJsonl(read(src.key), KeyEntry, src.key).filter((k) => ids.has(k.itemId));
  if (key.length !== items.length) throw new Error(`${src.key} has ${key.length} entries for the ${items.length} ${split} items`);

  const changes = existsSync(path(PATHS.labelChanges)) ? parseJsonl(read(PATHS.labelChanges), LabelChange, PATHS.labelChanges) : [];
  const rubricVersion = (JSON.parse(read(PATHS.rubric)) as { version: string }).version;

  const metas: MetaFile[] = existsSync(path(PATHS.runsDir))
    ? readdirSync(path(PATHS.runsDir))
        .filter((f) => f.startsWith(`${split}-`) && f.endsWith(".meta.jsonl"))
        .sort()
        .map((f) => {
          const file = `${PATHS.runsDir}/${f}`;
          return { file, runs: parseJsonl(read(file), Run, file) };
        })
    : [];
  const selection = selectRuns(metas, split);

  const rows = buildRows(key, labels, adjudications);
  const judgeRuns: JudgeRuns[] = selection.headline.map(({ label, runId }) => {
    const runs = metas.find((m) => m.runs[0]!.runId === runId)!.runs;
    checkRubricVersion(runs, rubricVersion, label);
    const file = `${PATHS.runsDir}/${runId}.jsonl`;
    if (!existsSync(path(file))) throw new Error(`${file} not found.`);
    return { label, runs, judgments: parseJsonl(read(file), Judgment, file) };
  });

  const judges = judgeRuns.map((j) => {
    const score = scoreJudge(rows, j, split);
    return { score, run: j.runs[0]! };
  });
  const input: ReportInput = {
    split,
    items: items.length,
    planned: plannedCounts(loadPlan(path(PATHS.defectPlan))),
    denominators: denominators(rows),
    judges,
    human: humanBaseline(rows),
    ambiguous: ambiguousTable(rows, judgeRuns),
    changes,
    exploratory: selection.exploratory,
  };

  mkdirSync(path(PATHS.reportsDir), { recursive: true });
  const written: string[] = [];
  for (const j of judges) {
    const f = `${PATHS.reportsDir}/${j.score.runId}.md`;
    writeFileSync(path(f), renderRunReport(input, j));
    written.push(f);
  }
  const summary = `${PATHS.reportsDir}/${split}-summary.md`;
  writeFileSync(path(summary), renderSummary(input));
  written.push(summary);

  for (const line of terminalSummary(input)) console.log(line);
  if (selection.exploratory.length) console.log(`${selection.exploratory.length} exploratory run(s) on ${split} listed in the summary, not scored.`);
  console.log(`Wrote ${written.join(", ")}.`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`score: ${(e as Error).message}`);
  process.exit(1);
}
