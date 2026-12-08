// publish-dev-key.ts: copies the dev rows of the key and the dev adjudication into data/published/,
// so that `npm run score -- --split dev` works from a fresh clone.
//
//   npm run publish-dev-key
//
// Dev only, once the dev evaluation is done (labels and adjudication frozen, both headline j1 runs
// present). Holdout rows, the writer log and the rest of data/key/ stay git-ignored. Refuses to
// overwrite. Prints counts and paths only, never key contents (CLAUDE.md rule 1).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PATHS } from "../src/config";
import { PUBLISHED, publishDev } from "../src/publish-dev-key";
import { Item, Run } from "../src/schema";
import { parseJsonl, type MetaFile } from "../src/score-inputs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const path = (p: string) => resolve(ROOT, p);
const read = (p: string) => readFileSync(path(p), "utf8");

function main(argv: string[]): void {
  if (argv.length) throw new Error("usage: npm run publish-dev-key (takes no arguments; dev only)");
  const adjFreeze = `${PATHS.labelsDir}/dev.adjudication.freeze.json`;
  for (const f of [PATHS.items, PATHS.key, PATHS.adjudication, adjFreeze]) if (!existsSync(path(f))) throw new Error(`${f} not found.`);

  const devIds = new Set(parseJsonl(read(PATHS.items), Item, PATHS.items).filter((it) => it.split === "dev").map((it) => it.id));
  const metas: MetaFile[] = existsSync(path(PATHS.runsDir))
    ? readdirSync(path(PATHS.runsDir))
        .filter((f) => f.startsWith("dev-") && f.endsWith(".meta.jsonl"))
        .sort()
        .map((f) => ({ file: `${PATHS.runsDir}/${f}`, runs: parseJsonl(read(`${PATHS.runsDir}/${f}`), Run, `${PATHS.runsDir}/${f}`) }))
    : [];

  const out = publishDev({
    devIds,
    keyText: read(PATHS.key),
    adjudicationText: read(PATHS.adjudication),
    adjudicationFreezeText: read(adjFreeze),
    labelsFrozen: existsSync(path(`${PATHS.labelsDir}/dev.freeze.json`)),
    metas,
    alreadyPublished: existsSync(path(PUBLISHED.key)) || existsSync(path(PUBLISHED.adjudication)),
  });

  mkdirSync(path(PUBLISHED.dir), { recursive: true });
  writeFileSync(path(PUBLISHED.key), out.key, { flag: "wx" });
  writeFileSync(path(PUBLISHED.adjudication), out.adjudication, { flag: "wx" });
  const n = (t: string) => t.split("\n").filter((l) => l.trim()).length;
  console.log(`Wrote ${PUBLISHED.key} (${n(out.key)} dev entries) and ${PUBLISHED.adjudication} (${n(out.adjudication)} adjudications).`);
  console.log(`Commit them: git add ${PUBLISHED.dir} && git commit -m "data: publish dev key and adjudication"`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`publish-dev-key: ${(e as Error).message}`);
  process.exit(1);
}
