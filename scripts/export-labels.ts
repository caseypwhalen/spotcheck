// export-labels.ts: the blind labeling sheet (CLAUDE.md step 4).
//
//   npm run export-labels -- --split dev   writes labels/dev-to-label.csv
//
// Guards:
//   - dev only; holdout is not labeled until the rubric and judge prompt are frozen (rule 7), and
//     the pilot is never labeled;
//   - reads data/items.jsonl only, never data/key/ (rule 1);
//   - refuses if the sheet already exists (it may hold labels) or the split's labels are frozen;
//   - prints counts only, never item contents.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PATHS } from "../src/config";
import { EXPORTABLE_SPLITS, labelSheet } from "../src/export-labels";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const path = (p: string) => resolve(ROOT, p);
const USAGE = "usage: npm run export-labels -- --split dev";

function parseArgs(argv: string[]): "dev" {
  if (argv.length !== 2 || argv[0] !== "--split") throw new Error(USAGE);
  const split = argv[1];
  if (split === "holdout") {
    throw new Error("holdout is not labeled until the rubric and judge prompt are frozen (CLAUDE.md rule 7).");
  }
  if (split === "pilot") throw new Error("pilot items are throwaway and are never labeled.");
  if (!(EXPORTABLE_SPLITS as readonly string[]).includes(split!)) throw new Error(USAGE);
  return split as "dev";
}

function main(argv: string[]): void {
  const split = parseArgs(argv);
  const sheet = `${PATHS.labelsDir}/${split}-to-label.csv`;
  const frozen = `${PATHS.labelsDir}/${split}.jsonl`;
  if (existsSync(path(frozen))) throw new Error(`${frozen} exists: ${split} labels are frozen. Nothing to export.`);
  if (existsSync(path(sheet))) throw new Error(`${sheet} already exists; it may hold your labels. Delete it yourself to start over.`);
  if (!existsSync(path(PATHS.items))) throw new Error(`${PATHS.items} not found. Run npm run generate first.`);

  const items = readFileSync(path(PATHS.items), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as unknown);
  const { csv, count } = labelSheet(items, split);

  mkdirSync(path(PATHS.labelsDir), { recursive: true });
  writeFileSync(path(sheet), csv, { flag: "wx" });
  console.log(`Wrote ${sheet} (${count} items).`);
  console.log("Fill each c1-c5 with pass or fail; leave severity blank (import derives it from the failed criteria); tags separated by ';' (only 'ambiguous').");
  console.log("Before labeling, read docs/labeling-notes.md.");
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`export-labels: ${(e as Error).message}`);
  process.exit(1);
}
