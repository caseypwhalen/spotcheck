// Publishing the dev key and dev adjudication (scripts/publish-dev-key.ts), so that
// `npm run score -- --split dev` works from a fresh clone. Pure functions on file text.
//
// Only dev, and only after the dev evaluation is done: labels frozen, adjudication frozen (hash
// checked), and the headline j1 run of each judge present. Holdout rows never leave data/key/.
// Errors name files, line numbers and counts, never record contents (CLAUDE.md rule 1).
import { checkAdjudicationFreeze, selectRuns, type MetaFile } from "./score-inputs";

/** Where the published dev files live (committed; data/key/ stays git-ignored). */
export const PUBLISHED = {
  dir: "data/published",
  key: "data/published/dev-key.jsonl",
  adjudication: "data/published/dev-adjudication.jsonl",
} as const;

/**
 * The non-blank lines of a JSONL file whose itemId is in `ids`, unchanged and in file order,
 * each ending in "\n". A line that is not JSON or has no string itemId is refused by line number.
 */
export function devLines(text: string, ids: ReadonlySet<string>, file: string): string {
  const out: string[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let id: unknown;
    try {
      id = (JSON.parse(line) as { itemId?: unknown }).itemId;
    } catch {
      throw new Error(`${file} line ${i + 1} is not valid JSON`);
    }
    if (typeof id !== "string") throw new Error(`${file} line ${i + 1} has no itemId`);
    if (ids.has(id)) out.push(line.replace(/\r$/, "") + "\n");
  });
  return out.join("");
}

const countLines = (text: string) => text.split("\n").filter((l) => l.trim()).length;
const itemIds = (text: string) => text.split("\n").filter((l) => l.trim()).map((l) => (JSON.parse(l) as { itemId: string }).itemId);

export type PublishInput = {
  /** Ids of the dev items in data/items.jsonl. */
  devIds: ReadonlySet<string>;
  keyText: string;
  adjudicationText: string;
  adjudicationFreezeText: string;
  /** labels/dev.freeze.json exists. */
  labelsFrozen: boolean;
  /** The parsed runs/dev-*.meta.jsonl files. */
  metas: readonly MetaFile[];
  /** Either published file already exists. */
  alreadyPublished: boolean;
};

/** The two files to write, after every gate passes. */
export function publishDev(input: PublishInput): { key: string; adjudication: string } {
  if (input.alreadyPublished) throw new Error(`${PUBLISHED.dir}/ already holds the dev key or adjudication; published files are never overwritten`);
  if (!input.labelsFrozen) throw new Error("labels/dev.freeze.json not found: dev labels are not frozen");
  // Judging must be done, so publishing the key cannot reach the judges (exactly one j1 run per judge).
  selectRuns(input.metas, "dev");

  const key = devLines(input.keyText, input.devIds, "data/key/key.jsonl");
  const keyIds = itemIds(key);
  if (new Set(keyIds).size !== keyIds.length) throw new Error("data/key/key.jsonl has more than one entry for a dev item");
  if (keyIds.length !== input.devIds.size) throw new Error(`data/key/key.jsonl has ${keyIds.length} entries for the ${input.devIds.size} dev items`);

  // The adjudication is copied byte for byte, so its SHA-256 still matches the committed freeze record.
  const adjudicationCount = countLines(input.adjudicationText);
  checkAdjudicationFreeze(input.adjudicationFreezeText, input.adjudicationText, adjudicationCount, "dev", "labels/dev.adjudication.freeze.json");
  if (countLines(devLines(input.adjudicationText, input.devIds, "data/key/adjudication.jsonl")) !== adjudicationCount) {
    throw new Error("data/key/adjudication.jsonl holds rows for items outside dev; it can't be published byte for byte");
  }
  return { key, adjudication: input.adjudicationText };
}

/**
 * Which key and adjudication files score.ts reads: the published copies when present (a fresh
 * clone has nothing else), otherwise data/key/. When both exist, their dev rows must be identical.
 */
export function chooseKeySources(
  exists: (p: string) => boolean,
  privatePaths: { key: string; adjudication: string },
): { key: string; adjudication: string; crossCheck: { private: string; published: string }[] } {
  const pick = (pub: string, priv: string) => (exists(pub) ? pub : priv);
  const crossCheck = [
    { private: privatePaths.key, published: PUBLISHED.key },
    { private: privatePaths.adjudication, published: PUBLISHED.adjudication },
  ].filter((p) => exists(p.private) && exists(p.published));
  return { key: pick(PUBLISHED.key, privatePaths.key), adjudication: pick(PUBLISHED.adjudication, privatePaths.adjudication), crossCheck };
}

/** The private file's dev rows must equal the published file's, line for line. */
export function checkSameDevRows(privateText: string, publishedText: string, ids: ReadonlySet<string>, privateFile: string, publishedFile: string): void {
  if (devLines(privateText, ids, privateFile) !== devLines(publishedText, ids, publishedFile)) {
    throw new Error(`${privateFile} and ${publishedFile} disagree on the dev rows; the published copy must match the private file`);
  }
}
