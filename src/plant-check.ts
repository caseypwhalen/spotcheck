// Checks that a planted reply is a small edit of its clean reply (CLAUDE.md rule 4).
//
// c1-c4 defects are one targeted change: few changed regions and few changed words. c5 defects
// may reword the reply (the writer is told to keep every fact), so only "it changed" is checked.
import type { CriterionId } from "./schema";

export type DiffStats = {
  /** Contiguous changed regions. */
  hunks: number;
  /** Words in the planted reply that are not in the common subsequence. */
  inserted: number;
  /** Words in the clean reply that are not in the common subsequence. */
  deleted: number;
};

/** Limits for c1-c4 plants. A deleted answer to one of two questions can be a whole paragraph. */
export const PLANT_LIMITS = { hunks: 2, inserted: 45, deleted: 80 } as const;

const words = (s: string) => s.split(/\s+/).filter((w) => w.length > 0);

/** Word-level diff via the longest common subsequence. */
export function diffStats(clean: string, planted: string): DiffStats {
  const a = words(clean);
  const b = words(planted);
  const n = a.length;
  const m = b.length;
  // lcs[i][j] = LCS length of a[i..] and b[j..]
  const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  let hunks = 0;
  let inserted = 0;
  let deleted = 0;
  let inHunk = false;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
      inHunk = false;
      continue;
    }
    if (!inHunk) hunks++;
    inHunk = true;
    if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      j++;
      inserted++;
    } else {
      i++;
      deleted++;
    }
  }
  return { hunks, inserted, deleted };
}

/** Why a planted reply is rejected, or empty if it is accepted. Messages give sizes only, never text. */
export function plantProblems(criterion: CriterionId, clean: string, planted: string): string[] {
  const s = diffStats(clean, planted);
  if (s.inserted === 0 && s.deleted === 0) return ["the planted reply is identical to the clean reply"];
  if (criterion === "c5_tone_clarity") return [];
  const problems: string[] = [];
  if (s.hunks > PLANT_LIMITS.hunks) problems.push(`${s.hunks} changed regions (max ${PLANT_LIMITS.hunks})`);
  if (s.inserted > PLANT_LIMITS.inserted) problems.push(`${s.inserted} words added (max ${PLANT_LIMITS.inserted})`);
  if (s.deleted > PLANT_LIMITS.deleted) problems.push(`${s.deleted} words removed (max ${PLANT_LIMITS.deleted})`);
  return problems;
}
