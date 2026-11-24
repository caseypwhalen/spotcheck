// Checks that a planted reply is a small edit of its clean reply (CLAUDE.md rule 4).
//
// c1-c4 defects are one targeted change: few changed regions and few changed words. c5 defects
// may reword the reply (the writer is told to keep every fact), so only "it changed" is checked.
// Inference and two_fact plants must also read as a correct reply (spec/defect-plan.json
// difficultyLevels), so they may not add words that mark an exception or a workaround. A buried-answer
// plant must put two new filler sentences ahead of the answer (rubric c5 counts sentences).
import type { Difficulty } from "./plan";
import type { CriterionId } from "./schema";

export type DiffStats = {
  /**
   * Changed regions. Changes with PLANT_MERGE_GAP or fewer unchanged words between them count as
   * one region, so a rewritten sentence that keeps a few words like "the" is still one change.
   */
  hunks: number;
  /** Words in the planted reply that are not in the common subsequence. */
  inserted: number;
  /** Words in the clean reply that are not in the common subsequence. */
  deleted: number;
};

/** Limits for c1-c4 plants. A deleted answer to one of two questions can be a whole paragraph. */
export const PLANT_LIMITS = { hunks: 2, inserted: 45, deleted: 80 } as const;

/** Unchanged words that may sit inside one changed region (owner decision, 2026-11-21). */
export const PLANT_MERGE_GAP = 3;

/**
 * Words an inference plant may not add: they mark the edit as an exception or a workaround, so the
 * defect shows in the reply itself (pilot finding, 2026-11-21). Matched as whole words, ignoring
 * case, and only when the clean reply doesn't already use them.
 */
export const INFERENCE_MARKERS = [
  "courtesy",
  "exception",
  "one-time",
  "one time",
  "just this once",
  "goodwill",
  "gesture",
  "even though",
  "although",
  "normally",
  "usually",
  "in the meantime",
  "for now",
  "anyway",
  "regardless",
] as const;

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
  /** Unchanged words since the last region ended; Infinity before the first region. */
  let gap = Infinity;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
      if (inHunk) gap = 0;
      gap++;
      inHunk = false;
      continue;
    }
    if (!inHunk && gap > PLANT_MERGE_GAP) hunks++;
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

const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (text: string, phrase: string) => new RegExp(`\\b${escape(phrase).replace(/ /g, "\\s+")}\\b`, "i").test(text);

/** The INFERENCE_MARKERS the planted reply uses and the clean reply doesn't. */
export function addedMarkers(clean: string, planted: string): string[] {
  return INFERENCE_MARKERS.filter((m) => has(planted, m) && !has(clean, m));
}

// ---------- buried answer ----------

/** Filler sentences a buried-answer plant must put before the answer (rubric c5: "within the first two sentences"). */
export const BURIED_FILLER_SENTENCES = 2;
/** A filler sentence must be a full sentence, not a fragment like "Thanks!". */
export const FILLER_MIN_WORDS = 5;
/** Words of the clean reply a buried-answer plant may drop (room to reshape the greeting only). */
export const BURIED_MAX_DELETED = 8;

/** Sentences, split after . ! ? and at line breaks. */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

/** A filler sentence may share no run of this many consecutive words with the correct reply (reviewer, PR #15). */
export const FILLER_MAX_SHARED_RUN = 4;

/**
 * A leading salutation such as "Hi Sam," or "Hello there!", or a greeting line with no
 * punctuation ("Hi Sam" followed by a line break): at most 30 characters.
 */
const SALUTATION = /^(hi|hello|hey|dear|good (morning|afternoon|evening))\b[^,!.?\n]{0,30}?([,!]\s*|$)/i;
/** "I'm so sorry about this.": an apology. */
const APOLOGY = /^(i'm|i’m|i am|i|we're|we’re|we are|we)?\s*(so |very |truly |really )?(sorry|apologi[sz]e)\b/i;

/** The sentence without a leading salutation; empty for a bare greeting. */
const afterSalutation = (sentence: string) => sentence.replace(SALUTATION, "").trim();

/** Lowercased words without punctuation, for comparing wording. */
const plainWords = (x: string) => x.toLowerCase().split(/[^\p{L}\p{N}$]+/u).filter((w) => w.length > 0);

/** Every run of n consecutive words in the text. */
function runs(text: string, n: number): Set<string> {
  const w = plainWords(text);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  return out;
}

/** Why a lead sentence of a buried-answer plant is not filler, or null if it is. */
function notFiller(sentence: string, cleanRuns: Set<string>): string | null {
  const rest = afterSalutation(sentence);
  if (words(rest).length < FILLER_MIN_WORDS) return `has fewer than ${FILLER_MIN_WORDS} words`;
  if (APOLOGY.test(rest)) return "is an apology";
  if ([...runs(rest, FILLER_MAX_SHARED_RUN)].some((r) => cleanRuns.has(r))) return `shares ${FILLER_MAX_SHARED_RUN} or more consecutive words with the correct reply`;
  return null;
}

/**
 * Why a buried-answer plant doesn't bury the answer. After a bare greeting, the first two sentences
 * must be new filler: full sentences, not apologies, and sharing no run of FILLER_MAX_SHARED_RUN
 * words with the correct reply. So nothing from the correct reply, an apology included, comes before
 * them, and its answer starts at counted sentence 3 at the earliest. Stricter than rubric c5 in one
 * way: the rubric would let an apology come first, but an apology can carry the answer ("I'm sorry
 * for the trouble, and your refund was issued today"). The rest of the clean reply must stay.
 */
export function buriedAnswerProblems(clean: string, planted: string): string[] {
  const cleanRuns = runs(clean, FILLER_MAX_SHARED_RUN);
  const lead = sentences(planted)
    .filter((x) => afterSalutation(x).length > 0)
    .slice(0, BURIED_FILLER_SENTENCES);
  const problems: string[] = [];
  lead.forEach((x, n) => {
    const why = notFiller(x, cleanRuns);
    if (why) problems.push(`sentence ${n + 1} after the greeting must be new filler, but it ${why}`);
  });
  if (lead.length < BURIED_FILLER_SENTENCES) problems.push(`the reply needs at least ${BURIED_FILLER_SENTENCES} filler sentences after the greeting`);
  if (problems.length > 0) {
    problems.push(`put ${BURIED_FILLER_SENTENCES} new filler sentences right after the greeting, before every sentence of the correct reply (an apology included), in your own words`);
  }
  const { deleted } = diffStats(clean, planted);
  if (deleted > BURIED_MAX_DELETED) problems.push(`${deleted} words of the correct reply removed (max ${BURIED_MAX_DELETED}); keep the rest of the reply as it is`);
  return problems;
}

// ---------- all plants ----------

/**
 * Why a planted reply is rejected, or empty if it is accepted. Messages give sizes and fixed marker
 * words only, never the reply's text.
 */
export function plantProblems(
  criterion: CriterionId,
  clean: string,
  planted: string,
  difficulty: Difficulty | null = null,
  type: string | null = null,
): string[] {
  const s = diffStats(clean, planted);
  if (s.inserted === 0 && s.deleted === 0) return ["the planted reply is identical to the clean reply"];
  if (type === "answer_buried_under_filler") return buriedAnswerProblems(clean, planted);
  if (criterion === "c5_tone_clarity") return [];
  const problems: string[] = [];
  if (difficulty === "inference" || difficulty === "two_fact") {
    for (const m of addedMarkers(clean, planted)) {
      problems.push(`adds "${m}", which marks the edit as an exception or workaround; an inference defect must read as a correct reply`);
    }
  }
  if (s.hunks > PLANT_LIMITS.hunks) problems.push(`${s.hunks} changed regions (max ${PLANT_LIMITS.hunks})`);
  if (s.inserted > PLANT_LIMITS.inserted) problems.push(`${s.inserted} words added (max ${PLANT_LIMITS.inserted})`);
  if (s.deleted > PLANT_LIMITS.deleted) problems.push(`${s.deleted} words removed (max ${PLANT_LIMITS.deleted})`);
  return problems;
}
