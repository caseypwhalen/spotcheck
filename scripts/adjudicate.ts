// adjudicate.ts: the frozen labels against the key (CLAUDE.md step 5).
//
//   npm run adjudicate -- --split dev
//     first run:  writes data/key/dev-disagreements.csv for Casey to fill in
//                 (or, with no disagreements, an empty data/key/adjudication.jsonl right away)
//     second run: validates the filled-in sheet and writes data/key/adjudication.jsonl
//   Either way that writes data/key/adjudication.jsonl, it also writes labels/dev.adjudication.freeze.json
//   (count + SHA-256 of adjudication.jsonl and of the sheet, no contents). Commit it before any judge
//   run on dev: data/key/ is git-ignored, so that commit is the git evidence for rule 2.
//
// Guards:
//   - dev only (holdout is sealed in v1, the pilot is never labeled);
//   - needs labels/dev.jsonl and labels/dev.freeze.json (rule 1: the key is read only for a frozen split);
//   - refuses if any runs/*.meta.jsonl records a dev run (rule 2: adjudication comes before judging);
//   - refuses if data/key/adjudication.jsonl or the freeze record exists (adjudication is written once);
//   - prints counts and file paths only, never key values or item text.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adjudicationFreezeRecord, disagreementSheet, findDisagreements, metaHasSplit, readAdjudications } from "../src/adjudicate";
import { PATHS } from "../src/config";
import { EXPORTABLE_SPLITS } from "../src/export-labels";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const path = (p: string) => resolve(ROOT, p);
const USAGE = "usage: npm run adjudicate -- --split dev";

function parseArgs(argv: string[]): "dev" {
  if (argv.length !== 2 || argv[0] !== "--split") throw new Error(USAGE);
  const split = argv[1];
  if (split === "holdout") throw new Error("holdout is sealed in v1 and is not labeled (CLAUDE.md rule 7).");
  if (split === "pilot") throw new Error("pilot items are throwaway and are never adjudicated.");
  if (!(EXPORTABLE_SPLITS as readonly string[]).includes(split!)) throw new Error(USAGE);
  return split as "dev";
}

const jsonl = (p: string): unknown[] =>
  readFileSync(path(p), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l, i) => {
      try {
        return JSON.parse(l) as unknown;
      } catch {
        throw new Error(`${p} line ${i + 1} is not valid JSON`);
      }
    });

function main(argv: string[]): void {
  const split = parseArgs(argv);
  const labels = `${PATHS.labelsDir}/${split}.jsonl`;
  const freeze = `${PATHS.labelsDir}/${split}.freeze.json`;
  const sheet = `${PATHS.keyDir}/${split}-disagreements.csv`;
  const out = PATHS.adjudication;
  const adjFreeze = `${PATHS.labelsDir}/${split}.adjudication.freeze.json`;

  for (const f of [labels, freeze]) {
    if (!existsSync(path(f))) throw new Error(`${f} not found. Freeze the ${split} labels first (npm run import-labels -- --split ${split}).`);
  }
  for (const f of [out, adjFreeze]) {
    if (existsSync(path(f))) throw new Error(`${f} exists: adjudication is already final. Later changes go in labels/changes.jsonl.`);
  }
  if (existsSync(path(PATHS.runsDir))) {
    for (const f of readdirSync(path(PATHS.runsDir)).filter((f) => f.endsWith(".meta.jsonl"))) {
      if (metaHasSplit(readFileSync(path(`${PATHS.runsDir}/${f}`), "utf8"), split)) {
        throw new Error(`${PATHS.runsDir}/${f} records a ${split} judge run. Adjudication must finish before any judge runs on ${split} (CLAUDE.md rule 2).`);
      }
    }
  }
  for (const f of [PATHS.items, PATHS.key]) if (!existsSync(path(f))) throw new Error(`${f} not found.`);

  const finalize = (adjudicationText: string, sheetText: string | null, count: number) => {
    writeFileSync(path(out), adjudicationText, { flag: "wx" });
    const record = adjudicationFreezeRecord(split, adjudicationText, sheetText, count, new Date().toISOString());
    writeFileSync(path(adjFreeze), JSON.stringify(record, null, 2) + "\n", { flag: "wx" });
    console.log(`Wrote ${out} (${count} adjudication(s)) and ${adjFreeze}.`);
    console.log(`Commit now, before any judge run:  git add ${adjFreeze} && git commit -m "labels: freeze ${split} adjudication"`);
  };

  const ds = findDisagreements(jsonl(PATHS.items), jsonl(PATHS.key), jsonl(labels), split);

  if (!existsSync(path(sheet))) {
    if (ds.length === 0) {
      console.log(`No disagreements between the ${split} labels and the key.`);
      finalize("", null, 0);
      return;
    }
    writeFileSync(path(sheet), disagreementSheet(ds), { flag: "wx" });
    console.log(`Wrote ${sheet} (${ds.length} disagreement(s)).`);
    console.log("For each row fill in outcome, final c1-c5 (pass or fail) and, optionally, note. Leave the other columns as they are.");
    console.log("Save as CSV UTF-8, then run this command again to finalize.");
    return;
  }

  const sheetText = readFileSync(path(sheet), "utf8");
  const adjudications = readAdjudications(sheetText, ds);
  finalize(adjudications.map((a) => JSON.stringify(a)).join("\n") + (adjudications.length ? "\n" : ""), sheetText, adjudications.length);
  console.log(`Adjudication is final. Next: npm run judge -- --judge A --split ${split} --dry-run`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`adjudicate: ${(e as Error).message}`);
  process.exit(1);
}
