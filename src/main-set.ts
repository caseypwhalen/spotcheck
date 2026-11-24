// The main set (dev + holdout): what generate.ts writes and what it may print (CLAUDE.md rule 1).
//
// The items file holds both splits; the key, the writer log and the writer stats go under
// data/key/, since the log and the stats name planted types. The terminal gets item counts only.
import type { WrittenSet } from "./writer";

export const MAIN_SPLITS = ["dev", "holdout"] as const;
export type MainSplit = (typeof MAIN_SPLITS)[number];

/** Both splits' records, dev first. Items keep their per-split shuffled order and IDs. */
export function mainRecords(sets: Record<MainSplit, WrittenSet>) {
  return {
    items: MAIN_SPLITS.flatMap((s) => sets[s].items),
    key: MAIN_SPLITS.flatMap((s) => sets[s].key),
    log: MAIN_SPLITS.flatMap((s) => sets[s].log.map((entry) => ({ split: s, ...entry }))),
  };
}

/**
 * What the terminal may show: items written per split against the plan. No types, scenarios,
 * retry reasons or slot numbers (those stay in data/key/meta.json).
 */
export function mainSummary(sets: Record<MainSplit, WrittenSet>, planned: Record<MainSplit, number>): string[] {
  return MAIN_SPLITS.map((s) => `${s}: ${sets[s].items.length} of ${planned[s]} items written`);
}
