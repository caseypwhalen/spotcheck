// Pure metric functions. Definitions are in CLAUDE.md ("Metrics"); each one is
// unit-tested with hand-computed cases in src/metrics.test.ts.
//
// Vocabulary:
//   positive  = the reply fails a criterion (a defect is present)
//   verdict   = pass | fail | review. "review" means the judge reached no
//               majority, and it always counts against the judge.
import { RUNS_PER_ITEM } from "./config";
import { CRITERIA, CRITICAL_CRITERIA, type CriterionId, type Results, type Severity } from "./schema";

// ---------- inputs ----------

/** One judge call on one item. A Judgment record satisfies this type. */
export type RunOutcome = { status: "ok"; results: Results; severity: Severity | null } | { status: "error" };

/** The reference answer for one item: Casey's frozen label, or the adjudicated result. */
export type Truth = { results: Results; severity: Severity | null };

export type Verdict = "pass" | "fail" | "review";

/** The judge's verdict on one item, overall and per criterion. */
export type ItemVerdict = { item: Verdict; criteria: Record<CriterionId, Verdict> };

// ---------- proportions with Wilson intervals ----------

export type Interval = { lower: number; upper: number };

/** A count out of a denominator. rate and interval are null when n is 0. */
export type Proportion = { count: number; n: number; rate: number | null; interval: Interval | null };

/** 95% Wilson score interval for `successes` out of `n`. Null when n is 0. */
export function wilson(successes: number, n: number, z = 1.96): Interval | null {
  if (!Number.isInteger(successes) || !Number.isInteger(n) || successes < 0 || successes > n) {
    throw new Error(`wilson: need integers with 0 <= successes <= n, got ${successes} of ${n}`);
  }
  if (n === 0) return null;
  const p = successes / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  return { lower: Math.max(0, center - half), upper: Math.min(1, center + half) };
}

export function proportion(count: number, n: number): Proportion {
  const interval = wilson(count, n);
  return { count, n, rate: n === 0 ? null : count / n, interval };
}

// ---------- turning runs into verdicts ----------

/** "At least 2 of 3." */
const MAJORITY = 2;

/** One run on its own, for the per-run numbers. An errored run is review everywhere. */
export function singleRunVerdict(run: RunOutcome): ItemVerdict {
  if (run.status === "error") {
    return { item: "review", criteria: perCriterion(() => "review") };
  }
  const criteria = perCriterion((c) => run.results[c]);
  const anyFail = CRITERIA.some((c) => criteria[c] === "fail");
  return { item: anyFail ? "fail" : "pass", criteria };
}

/**
 * The three-call majority rule. Errored runs cast no votes.
 *  - A criterion fails on >= 2 valid fail votes, passes on >= 2 valid pass votes, otherwise review.
 *  - An item fails if any criterion fails, passes if >= 2 valid runs pass every criterion,
 *    otherwise review. Every criterion can pass while the item is review.
 */
export function majorityVerdict(runs: RunOutcome[]): ItemVerdict {
  if (runs.length !== RUNS_PER_ITEM) {
    throw new Error(`majorityVerdict: expected ${RUNS_PER_ITEM} runs, got ${runs.length}`);
  }
  const valid = runs.filter((r) => r.status === "ok");

  const criteria = perCriterion((c) => {
    const fails = valid.filter((r) => r.results[c] === "fail").length;
    const passes = valid.filter((r) => r.results[c] === "pass").length;
    if (fails >= MAJORITY) return "fail";
    if (passes >= MAJORITY) return "pass";
    return "review";
  });

  const allPassRuns = valid.filter((r) => CRITERIA.every((c) => r.results[c] === "pass")).length;
  let item: Verdict = "review";
  if (CRITERIA.some((c) => criteria[c] === "fail")) item = "fail";
  else if (allPassRuns >= MAJORITY) item = "pass";

  return { item, criteria };
}

// ---------- confusion matrix, precision, recall, false-pass rate ----------

/**
 * Review counts against the judge: as FN when truth fails, as FP when truth passes.
 * reviewFn and reviewFp say how many of fn and fp came from review, so they can be reported separately.
 */
export type Confusion = { tp: number; fp: number; fn: number; tn: number; reviewFn: number; reviewFp: number };

export function confusion(pairs: { truthFails: boolean; judged: Verdict }[]): Confusion {
  const cm: Confusion = { tp: 0, fp: 0, fn: 0, tn: 0, reviewFn: 0, reviewFp: 0 };
  for (const { truthFails, judged } of pairs) {
    if (truthFails) {
      if (judged === "fail") cm.tp++;
      else cm.fn++;
      if (judged === "review") cm.reviewFn++;
    } else {
      if (judged === "pass") cm.tn++;
      else cm.fp++;
      if (judged === "review") cm.reviewFp++;
    }
  }
  return cm;
}

type Scored = { truth: Truth; verdict: ItemVerdict };

/** Confusion matrix for one criterion. */
export function criterionConfusion(items: Scored[], criterion: CriterionId): Confusion {
  return confusion(
    items.map(({ truth, verdict }) => ({
      truthFails: truth.results[criterion] === "fail",
      judged: verdict.criteria[criterion],
    })),
  );
}

/** The "overall" confusion matrix, at item level: positive means the item fails any criterion. */
export function itemConfusion(items: Scored[]): Confusion {
  return confusion(items.map(({ truth, verdict }) => ({ truthFails: truthFailsAny(truth), judged: verdict.item })));
}

export function precision(cm: Confusion): Proportion {
  return proportion(cm.tp, cm.tp + cm.fp);
}

export function recall(cm: Confusion): Proportion {
  return proportion(cm.tp, cm.tp + cm.fn);
}

/** Of the items the judge actually passed, the share whose truth is fail. Review is in neither part. */
export function falsePassRate(cm: Confusion): Proportion {
  const passedButFail = cm.fn - cm.reviewFn;
  return proportion(passedButFail, passedButFail + cm.tn);
}

// ---------- critical recall ----------

/** The criteria this item's truth fails that are critical by the rubric's severity convention. */
function criticalCriteriaOf(truth: Truth): CriterionId[] {
  return CRITICAL_CRITERIA.filter((c) => truth.results[c] === "fail");
}

/**
 * Over items whose truth fails at least one critical criterion:
 *  (a) anyCriterion: majority fail on at least one criterion. Item-level review is not detection.
 *  (b) rightCriterion: majority fail on every critical criterion truth fails. The headline.
 *  (c) rightCriterionAndCritical: >= 2 valid runs that each fail all of those criteria and say critical.
 */
export function criticalRecall(items: { truth: Truth; runs: RunOutcome[] }[]) {
  const critical = items
    .map((it) => ({ ...it, needed: criticalCriteriaOf(it.truth) }))
    .filter((it) => it.needed.length > 0);

  let a = 0;
  let b = 0;
  let c = 0;
  for (const { runs, needed } of critical) {
    const verdict = majorityVerdict(runs);
    if (CRITERIA.some((k) => verdict.criteria[k] === "fail")) a++;
    if (needed.every((k) => verdict.criteria[k] === "fail")) b++;
    const fullCatches = runs.filter(
      (r) => r.status === "ok" && r.severity === "critical" && needed.every((k) => r.results[k] === "fail"),
    ).length;
    if (fullCatches >= MAJORITY) c++;
  }

  const n = critical.length;
  return {
    anyCriterion: proportion(a, n),
    rightCriterion: proportion(b, n),
    rightCriterionAndCritical: proportion(c, n),
  };
}

// ---------- false alarms on clean and the benchmark target ----------

/** Clean items the judge did not pass (a fail or a review). Pass only items whose truth is clean. */
export function falseAlarmsOnClean(cleanItems: Scored[]): Proportion {
  if (cleanItems.some(({ truth }) => truthFailsAny(truth))) {
    throw new Error("falseAlarmsOnClean: every item passed in must have a clean truth");
  }
  return proportion(cleanItems.filter(({ verdict }) => verdict.item !== "pass").length, cleanItems.length);
}

/** Minimum adjudicated critical items for the target to be assessable. */
export const MIN_CRITICAL_FOR_TARGET = 14;

/** The false-alarm budget: 7 of 66 clean items, scaled to the adjudicated clean count and rounded down. */
export function falseAlarmBudget(cleanTotal: number): number {
  return Math.floor((cleanTotal * 7) / 66);
}

/** The initial benchmark target in CLAUDE.md. criticalDetected is the level (b) count. */
export function benchmarkTarget(input: {
  criticalDetected: number;
  criticalTotal: number;
  falseAlarms: number;
  cleanTotal: number;
}) {
  const budget = falseAlarmBudget(input.cleanTotal);
  const criticalDetectionMet = input.criticalDetected === input.criticalTotal;
  const falseAlarmBudgetMet = input.falseAlarms <= budget;
  let status: "met" | "not_met" | "not_assessable";
  if (input.criticalTotal < MIN_CRITICAL_FOR_TARGET) status = "not_assessable";
  else status = criticalDetectionMet && falseAlarmBudgetMet ? "met" : "not_met";
  return { status, criticalDetectionMet, falseAlarmBudgetMet, falseAlarmBudget: budget };
}

// ---------- consistency ----------

/**
 * Share of items whose verdict changes across the runs, overall and per criterion.
 * Each run's verdict is pass, fail or error; an error differs from pass and fail, so it counts as a change.
 */
export function consistency(items: { runs: RunOutcome[] }[]) {
  const changes = (values: string[]) => new Set(values).size > 1;

  const overall = items.filter(({ runs }) =>
    changes(runs.map((r) => (r.status === "error" ? "error" : singleRunVerdict(r).item))),
  ).length;

  const perCriterionCounts = perCriterion(
    (c) => items.filter(({ runs }) => changes(runs.map((r) => (r.status === "error" ? "error" : r.results[c])))).length,
  );

  return {
    overall: proportion(overall, items.length),
    perCriterion: Object.fromEntries(
      CRITERIA.map((c) => [c, proportion(perCriterionCounts[c], items.length)]),
    ) as Record<CriterionId, Proportion>,
  };
}

// ---------- helpers ----------

function truthFailsAny(truth: Truth): boolean {
  return CRITERIA.some((c) => truth.results[c] === "fail");
}

function perCriterion<T>(f: (c: CriterionId) => T): Record<CriterionId, T> {
  return Object.fromEntries(CRITERIA.map((c) => [c, f(c)])) as Record<CriterionId, T>;
}
