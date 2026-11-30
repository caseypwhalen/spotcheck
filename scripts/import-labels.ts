// import-labels.ts: freezes Casey's blind labels (CLAUDE.md step 4).
//
//   npm run import-labels -- --split dev   labels/dev-to-label.csv -> labels/dev.jsonl + labels/dev.freeze.json
//
// Guards:
//   - dev only; holdout is not labeled in v1 (rule 7), and the pilot is never labeled;
//   - reads the sheet and data/items.jsonl only, never data/key/ (rule 1);
//   - refuses if labels/dev.jsonl or the freeze record already exists (labels freeze once);
//   - writes nothing unless every row passes; prints counts and the sheet hash only.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PATHS } from "../src/config";
import { EXPORTABLE_SPLITS } from "../src/export-labels";
import { freezeRecord, importLabels } from "../src/import-labels";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const path = (p: string) => resolve(ROOT, p);
const USAGE = "usage: npm run import-labels -- --split dev";

function parseArgs(argv: string[]): "dev" {
  if (argv.length !== 2 || argv[0] !== "--split") throw new Error(USAGE);
  const split = argv[1];
  if (split === "holdout") throw new Error("holdout is sealed in v1 and is not labeled (CLAUDE.md rule 7).");
  if (split === "pilot") throw new Error("pilot items are throwaway and are never labeled.");
  if (!(EXPORTABLE_SPLITS as readonly string[]).includes(split!)) throw new Error(USAGE);
  return split as "dev";
}

function main(argv: string[]): void {
  const split = parseArgs(argv);
  const sheet = `${PATHS.labelsDir}/${split}-to-label.csv`;
  const frozen = `${PATHS.labelsDir}/${split}.jsonl`;
  const freeze = `${PATHS.labelsDir}/${split}.freeze.json`;
  for (const f of [frozen, freeze]) if (existsSync(path(f))) throw new Error(`${f} exists: ${split} labels are already frozen.`);
  if (!existsSync(path(sheet))) throw new Error(`${sheet} not found. Run npm run export-labels -- --split ${split} first.`);
  if (!existsSync(path(PATHS.items))) throw new Error(`${PATHS.items} not found.`);

  const sheetText = readFileSync(path(sheet), "utf8");
  const items = readFileSync(path(PATHS.items), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as unknown);
  const labels = importLabels(sheetText, items, split);
  const record = freezeRecord(split, sheetText, labels.length, new Date().toISOString());

  writeFileSync(path(frozen), labels.map((l) => JSON.stringify(l)).join("\n") + "\n", { flag: "wx" });
  writeFileSync(path(freeze), JSON.stringify(record, null, 2) + "\n", { flag: "wx" });
  console.log(`Froze ${labels.length} ${split} labels to ${frozen}.`);
  console.log(`Sheet SHA-256: ${record.sheetSha256} (recorded in ${freeze}).`);
  console.log(`Commit now, before any judge or adjudicate run:  git add ${frozen} ${freeze} && git commit -m "labels: freeze blind ${split} labels"`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`import-labels: ${(e as Error).message}`);
  process.exit(1);
}
