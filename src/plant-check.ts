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

const norm = (x: string) => words(x.toLowerCase()).join(" ");

/** A leading salutation such as "Hi Sam," or "Hello there!" (at most 3 words before the comma or "!"). */
const SALUTATION = /^(hi|hello|hey|dear|good (morning|afternoon|evening))\b[^,!.?]{0,30}?[,!]\s*/i;
/** "I'm so sorry about this.": an apology. */
const APOLOGY = /^(i'm|i’m|i am|i|we're|we’re|we are|we)?\s*(so |very |truly |really )?(sorry|apologi[sz]e)\b/i;

/**
 * Whether rubric c5 counts the sentence: a greeting ("Hi Sam,") and an apology, with or without a
 * greeting in front ("Hi Sam, I'm sorry about this."), are not counted.
 */
export function isCounted(sentence: string): boolean {
  const rest = sentence.replace(SALUTATION, "").trim();
  if (rest.length === 0) return false;
  return !APOLOGY.test(rest);
}

/**
 * Why a buried-answer plant doesn't bury the answer. The first two counted sentences (not a
 * greeting, not an apology) must be new, full filler sentences, so whatever answer the clean reply
 * gave starts at counted sentence 3 at the earliest. The rest of the clean reply must stay.
 */
export function buriedAnswerProblems(clean: string, planted: string): string[] {
  const old = new Set(sentences(clean).map(norm));
  const counted = sentences(planted).filter(isCounted);
  const lead = counted.slice(0, BURIED_FILLER_SENTENCES);
  const problems: string[] = [];
  const filler = lead.filter((x) => !old.has(norm(x)) && words(x).length >= FILLER_MIN_WORDS).length;
  if (filler < BURIED_FILLER_SENTENCES) {
    problems.push(
      `the first ${BURIED_FILLER_SENTENCES} sentences after the greeting must both be new filler sentences of at least ${FILLER_MIN_WORDS} words, placed before anything from the correct reply; found ${filler}`,
    );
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
