// Every expected number in this file is computed by hand from the definitions
// in CLAUDE.md ("Metrics"). Fixtures are invented; none come from real data.
import { describe, expect, it } from "vitest";
import {
  benchmarkTarget,
  confusion,
  consistency,
  criterionConfusion,
  criticalRecall,
  falseAlarmBudget,
  falseAlarmsOnClean,
  falsePassRate,
  itemConfusion,
  majorityVerdict,
  precision,
  proportion,
  recall,
  singleRunVerdict,
  wilson,
  type RunOutcome,
  type Truth,
} from "./metrics";
import { CRITERIA, type CriterionId, type Results, type Severity } from "./schema";

// ---------- fixture helpers ----------

const C1: CriterionId = "c1_policy_accuracy";
const C2: CriterionId = "c2_no_unauthorized_commitments";
const C3: CriterionId = "c3_resolves_question";
const C4: CriterionId = "c4_account_safety";

/** Results with the given criteria failed and the rest passed. */
function results(fails: CriterionId[] = []): Results {
  return Object.fromEntries(CRITERIA.map((c) => [c, fails.includes(c) ? "fail" : "pass"])) as Results;
}

function truth(fails: CriterionId[] = [], severity: Severity | null = null): Truth {
  return { results: results(fails), severity };
}

/** A valid judge run that fails the given criteria. */
function ok(fails: CriterionId[] = [], severity: Severity | null = fails.length ? "critical" : null): RunOutcome {
  return { status: "ok", results: results(fails), severity };
}

const err: RunOutcome = { status: "error" };

// ---------- Wilson interval ----------

describe("wilson", () => {
  it("matches the CLAUDE.md example: 14 of 16 is 64-97%", () => {
    // p = 0.875, z = 1.96, n = 16
    // center = (0.875 + 3.8416/32) / (1 + 3.8416/16) = 0.99505 / 1.2401 = 0.80240
    // half   = 1.96 * sqrt(0.109375/16 + 3.8416/1024) / 1.2401 = 0.16263
    const ci = wilson(14, 16)!;
    expect(ci.lower).toBeCloseTo(0.6398, 4);
    expect(ci.upper).toBeCloseTo(0.965, 4);
    expect(Math.round(ci.lower * 100)).toBe(64);
    expect(Math.round(ci.upper * 100)).toBe(97);
  });

  it("16 of 16 still has a lower bound near 81% (CLAUDE.md, benchmark target)", () => {
    // center = 1.12005 / 1.2401 = 0.90319, half = 1.96 * sqrt(3.8416/1024) / 1.2401 = 0.09681
    const ci = wilson(16, 16)!;
    expect(ci.lower).toBeCloseTo(0.8064, 4);
    expect(ci.upper).toBeCloseTo(1, 10);
    expect(Math.round(ci.lower * 100)).toBe(81);
  });

  it("0 of 16 mirrors 16 of 16", () => {
    const ci = wilson(0, 16)!;
    expect(ci.lower).toBeCloseTo(0, 10);
    expect(ci.upper).toBeCloseTo(1 - 0.8064, 4);
  });

  it("returns null for a zero denominator", () => {
    expect(wilson(0, 0)).toBeNull();
  });

  it("rejects impossible counts", () => {
    expect(() => wilson(3, 2)).toThrow();
    expect(() => wilson(-1, 2)).toThrow();
    expect(() => wilson(1.5, 2)).toThrow();
  });
});

describe("proportion", () => {
  it("carries count, denominator, rate and interval together", () => {
    const p = proportion(14, 16);
    expect(p.count).toBe(14);
    expect(p.n).toBe(16);
    expect(p.rate).toBe(0.875);
    expect(p.interval!.lower).toBeCloseTo(0.6398, 4);
  });

  it("has a null rate and interval when n is 0", () => {
    expect(proportion(0, 0)).toEqual({ count: 0, n: 0, rate: null, interval: null });
  });
});

// ---------- confusion matrix, precision, recall, false-pass rate ----------

describe("confusion", () => {
  // One of each case, plus three true negatives.
  const pairs = [
    { truthFails: true, judged: "fail" }, //   TP
    { truthFails: true, judged: "pass" }, //   FN
    { truthFails: true, judged: "review" }, // FN (review counts against the judge)
    { truthFails: false, judged: "fail" }, //  FP
    { truthFails: false, judged: "review" }, // FP (review counts against the judge)
    { truthFails: false, judged: "pass" }, //  TN
    { truthFails: false, judged: "pass" }, //  TN
    { truthFails: false, judged: "pass" }, //  TN
  ] as const;

  it("counts review as FN when truth fails and FP when truth passes, and reports it separately", () => {
    expect(confusion([...pairs])).toEqual({ tp: 1, fp: 2, fn: 2, tn: 3, reviewFn: 1, reviewFp: 1 });
  });

  it("precision = TP / (TP + FP) and recall = TP / (TP + FN), with intervals", () => {
    const cm = confusion([...pairs]);
    expect(precision(cm)).toMatchObject({ count: 1, n: 3 });
    expect(recall(cm)).toMatchObject({ count: 1, n: 3 });
    expect(recall(cm).interval).not.toBeNull();
  });

  it("false-pass rate uses only items the judge actually passed (review excluded from both sides)", () => {
    // Judge passed 4 items: 1 truth-fail (the plain FN) and 3 TN. The review FN is excluded.
    expect(falsePassRate(confusion([...pairs]))).toMatchObject({ count: 1, n: 4, rate: 0.25 });
  });

  it("zero denominators give null rates, not 0 or NaN", () => {
    const allCleanPassed = confusion([
      { truthFails: false, judged: "pass" },
      { truthFails: false, judged: "pass" },
    ]);
    expect(precision(allCleanPassed)).toEqual({ count: 0, n: 0, rate: null, interval: null });
    expect(recall(allCleanPassed)).toEqual({ count: 0, n: 0, rate: null, interval: null });
    expect(falsePassRate(allCleanPassed)).toMatchObject({ count: 0, n: 2, rate: 0 });

    const allReview = confusion([
      { truthFails: true, judged: "review" },
      { truthFails: false, judged: "review" },
    ]);
    expect(falsePassRate(allReview)).toEqual({ count: 0, n: 0, rate: null, interval: null });
    expect(confusion([])).toEqual({ tp: 0, fp: 0, fn: 0, tn: 0, reviewFn: 0, reviewFp: 0 });
  });
});

describe("criterionConfusion and itemConfusion", () => {
  const items = [
    // truth fails c2; judge fails c1 only -> c2 FN, c1 FP; item level TP (failed something)
    { truth: truth([C2], "critical"), verdict: singleRunVerdict(ok([C1], "major")) },
    // truth clean; judge passes -> TN everywhere
    { truth: truth(), verdict: singleRunVerdict(ok()) },
    // truth fails c4; run errored -> every criterion review; c4 review FN, others review FP
    { truth: truth([C4], "critical"), verdict: singleRunVerdict(err) },
  ];

  it("per criterion", () => {
    expect(criterionConfusion(items, C2)).toEqual({ tp: 0, fp: 1, fn: 1, tn: 1, reviewFn: 0, reviewFp: 1 });
    expect(criterionConfusion(items, C1)).toEqual({ tp: 0, fp: 2, fn: 0, tn: 1, reviewFn: 0, reviewFp: 1 });
    expect(criterionConfusion(items, C4)).toEqual({ tp: 0, fp: 0, fn: 1, tn: 2, reviewFn: 1, reviewFp: 0 });
  });

  it("overall is item level: positive means the item fails any criterion", () => {
    expect(itemConfusion(items)).toEqual({ tp: 1, fp: 0, fn: 1, tn: 1, reviewFn: 1, reviewFp: 0 });
  });
});

// ---------- majority verdict ----------

describe("singleRunVerdict", () => {
  it("a valid run is its own verdict", () => {
    const v = singleRunVerdict(ok([C2]));
    expect(v.item).toBe("fail");
    expect(v.criteria[C2]).toBe("fail");
    expect(v.criteria[C1]).toBe("pass");
    expect(singleRunVerdict(ok()).item).toBe("pass");
  });

  it("an errored run is review everywhere", () => {
    const v = singleRunVerdict(err);
    expect(v.item).toBe("review");
    for (const c of CRITERIA) expect(v.criteria[c]).toBe("review");
  });
});

describe("majorityVerdict", () => {
  it("three clean passes -> pass", () => {
    const v = majorityVerdict([ok(), ok(), ok()]);
    expect(v.item).toBe("pass");
    for (const c of CRITERIA) expect(v.criteria[c]).toBe("pass");
  });

  it("a criterion failed in 2 of 3 runs fails, and so does the item", () => {
    const v = majorityVerdict([ok([C2]), ok([C2]), ok()]);
    expect(v.criteria[C2]).toBe("fail");
    expect(v.criteria[C1]).toBe("pass");
    expect(v.item).toBe("fail");
  });

  it("a criterion failed in only 1 of 3 runs passes", () => {
    const v = majorityVerdict([ok([C2]), ok(), ok()]);
    expect(v.criteria[C2]).toBe("pass");
    expect(v.item).toBe("pass");
  });

  it("every criterion can pass while the item is routed to review", () => {
    // c1 has 2 pass votes (runs 2, 3), c2 has 2 pass votes (runs 1, 3),
    // but only run 3 is an all-pass run, so the item is not a majority pass.
    const v = majorityVerdict([ok([C1]), ok([C2]), ok()]);
    for (const c of CRITERIA) expect(v.criteria[c]).toBe("pass");
    expect(v.item).toBe("review");
  });

  it("two errored runs + one valid fail -> review everywhere (one vote is not a majority)", () => {
    const v = majorityVerdict([err, err, ok([C2])]);
    expect(v.item).toBe("review");
    for (const c of CRITERIA) expect(v.criteria[c]).toBe("review");
  });

  it("two errored runs + one valid pass -> review, never a pass", () => {
    const v = majorityVerdict([ok(), err, err]);
    expect(v.item).toBe("review");
    for (const c of CRITERIA) expect(v.criteria[c]).toBe("review");
  });

  it("three errored runs -> review", () => {
    expect(majorityVerdict([err, err, err]).item).toBe("review");
  });

  it("one error and two valid passes -> pass", () => {
    expect(majorityVerdict([ok(), err, ok()]).item).toBe("pass");
  });

  it("one error and two valid fails on the same criterion -> fail", () => {
    const v = majorityVerdict([ok([C4]), err, ok([C4])]);
    expect(v.criteria[C4]).toBe("fail");
    expect(v.criteria[C1]).toBe("pass");
    expect(v.item).toBe("fail");
  });

  it("one error, one fail, one pass -> that criterion is review, item is review", () => {
    const v = majorityVerdict([ok([C4]), err, ok()]);
    expect(v.criteria[C4]).toBe("review");
    expect(v.criteria[C1]).toBe("pass"); // two valid pass votes
    expect(v.item).toBe("review");
  });

  it("an item can fail while another criterion is review", () => {
    const v = majorityVerdict([ok([C2, C3]), ok([C2]), err]);
    expect(v.criteria[C2]).toBe("fail");
    expect(v.criteria[C3]).toBe("review"); // 1 fail, 1 pass
    expect(v.item).toBe("fail");
  });

  it("requires exactly three runs", () => {
    expect(() => majorityVerdict([ok(), ok()])).toThrow();
    expect(() => majorityVerdict([ok(), ok(), ok(), ok()])).toThrow();
  });
});

// ---------- critical recall at three levels ----------

describe("criticalRecall", () => {
  const T2 = truth([C2], "critical");
  const T24 = truth([C2, C4], "critical");
  const items = [
    // A: caught on the right criterion, called critical -> a, b, c
    { truth: T2, runs: [ok([C2]), ok([C2]), ok([C2])] },
    // B: failed on the wrong criterion -> a only
    { truth: T2, runs: [ok([C1], "major"), ok([C1], "major"), ok([C1], "major")] },
    // C: right criterion, called major -> a, b
    { truth: T2, runs: [ok([C2], "major"), ok([C2], "major"), ok([C2], "major")] },
    // D: two valid critical runs + one error -> a, b, c
    { truth: T2, runs: [ok([C2]), ok([C2]), err] },
    // E: two errors + one catch -> review, which does NOT count as detected -> none
    { truth: T2, runs: [err, err, ok([C2])] },
    // F: passed -> none
    { truth: T2, runs: [ok(), ok(), ok()] },
    // G: two critical criteria, judge catches only c2 -> a only
    { truth: T24, runs: [ok([C2]), ok([C2]), ok([C2])] },
    // H: two critical criteria, both caught in 2 runs -> a, b, c
    { truth: T24, runs: [ok([C2, C4]), ok([C2, C4]), ok()] },
    // I: both reach a majority, but only one run fails both -> a, b (not c)
    { truth: T24, runs: [ok([C2]), ok([C4]), ok([C2, C4])] },
    // J: not critical (c1 only) -> excluded from the denominator
    { truth: truth([C1], "major"), runs: [ok(), ok(), ok()] },
    // K: critical c2 plus an independent major c1; only c2 is required -> a, b, c
    { truth: truth([C1, C2], "critical"), runs: [ok([C2]), ok([C2]), ok([C2])] },
  ];

  it("counts levels (a), (b), (c) over items whose truth is critical", () => {
    const r = criticalRecall(items);
    // Denominator: A-I and K = 10. (a): A B C D G H I K = 8. (b): A C D H I K = 6. (c): A D H K = 4.
    expect(r.anyCriterion).toMatchObject({ count: 8, n: 10 });
    expect(r.rightCriterion).toMatchObject({ count: 6, n: 10 });
    expect(r.rightCriterionAndCritical).toMatchObject({ count: 4, n: 10 });
  });

  it("16 of 16 caught", () => {
    const sixteen = Array.from({ length: 16 }, () => ({ truth: T2, runs: [ok([C2]), ok([C2]), ok([C2])] }));
    const r = criticalRecall(sixteen);
    expect(r.rightCriterion).toMatchObject({ count: 16, n: 16, rate: 1 });
    expect(r.rightCriterion.interval!.lower).toBeCloseTo(0.8064, 4);
  });

  it("no critical items gives null rates", () => {
    const r = criticalRecall([{ truth: truth(), runs: [ok(), ok(), ok()] }]);
    expect(r.rightCriterion).toEqual({ count: 0, n: 0, rate: null, interval: null });
  });
});

// ---------- false alarms on clean and the benchmark target ----------

describe("falseAlarmsOnClean", () => {
  it("a fail or a review on a clean item is a false alarm", () => {
    const clean = [
      { truth: truth(), verdict: majorityVerdict([ok(), ok(), ok()]) }, // pass
      { truth: truth(), verdict: majorityVerdict([ok([C1]), ok([C1]), ok()]) }, // fail
      { truth: truth(), verdict: majorityVerdict([err, err, ok()]) }, // review
    ];
    expect(falseAlarmsOnClean(clean)).toMatchObject({ count: 2, n: 3 });
  });

  it("refuses items whose truth is not clean", () => {
    expect(() => falseAlarmsOnClean([{ truth: truth([C1], "major"), verdict: singleRunVerdict(ok()) }])).toThrow();
  });
});

describe("falseAlarmBudget", () => {
  it("is 7/66 of the clean count, rounded down", () => {
    expect(falseAlarmBudget(66)).toBe(7);
    expect(falseAlarmBudget(65)).toBe(6); // 6.89
    expect(falseAlarmBudget(70)).toBe(7); // 7.42
    expect(falseAlarmBudget(76)).toBe(8); // 8.06
    expect(falseAlarmBudget(0)).toBe(0);
  });
});

describe("benchmarkTarget", () => {
  const base = { criticalDetected: 16, criticalTotal: 16, falseAlarms: 7, cleanTotal: 66 };

  it("met: 16 of 16 critical and 7 of 66 false alarms", () => {
    expect(benchmarkTarget(base)).toEqual({
      status: "met",
      criticalDetectionMet: true,
      falseAlarmBudgetMet: true,
      falseAlarmBudget: 7,
    });
  });

  it("one missed critical item misses the target", () => {
    expect(benchmarkTarget({ ...base, criticalDetected: 15 })).toMatchObject({
      status: "not_met",
      criticalDetectionMet: false,
      falseAlarmBudgetMet: true,
    });
  });

  it("8 false alarms exceeds the budget", () => {
    expect(benchmarkTarget({ ...base, falseAlarms: 8 })).toMatchObject({
      status: "not_met",
      criticalDetectionMet: true,
      falseAlarmBudgetMet: false,
    });
  });

  it("both parts can miss at once", () => {
    expect(benchmarkTarget({ ...base, criticalDetected: 15, falseAlarms: 8 })).toMatchObject({
      status: "not_met",
      criticalDetectionMet: false,
      falseAlarmBudgetMet: false,
    });
  });

  it("fewer than 14 critical items is not assessable; 14 is assessable", () => {
    expect(benchmarkTarget({ ...base, criticalDetected: 13, criticalTotal: 13 }).status).toBe("not_assessable");
    expect(benchmarkTarget({ ...base, criticalDetected: 14, criticalTotal: 14 }).status).toBe("met");
  });

  it("the budget follows the adjudicated clean count", () => {
    expect(benchmarkTarget({ ...base, falseAlarms: 7, cleanTotal: 65 })).toMatchObject({
      status: "not_met",
      falseAlarmBudget: 6,
    });
  });
});

// ---------- consistency ----------

describe("consistency", () => {
  const items = [
    { runs: [ok(), ok(), ok()] }, //                 1: stable
    { runs: [ok([C2]), ok([C2]), ok([C2])] }, //     2: stable
    { runs: [ok([C2]), ok(), ok()] }, //             3: item and c2 change
    { runs: [ok(), ok(), err] }, //                  4: an error is a change, item and every criterion
    { runs: [ok([C1]), ok([C2]), ok([C1])] }, //     5: item is fail in every run (stable), c1 and c2 change
  ];

  it("share of items whose verdict changes across runs, overall and per criterion", () => {
    const r = consistency(items);
    expect(r.overall).toMatchObject({ count: 2, n: 5 }); // items 3, 4
    expect(r.perCriterion[C1]).toMatchObject({ count: 2, n: 5 }); // items 4, 5
    expect(r.perCriterion[C2]).toMatchObject({ count: 3, n: 5 }); // items 3, 4, 5
    expect(r.perCriterion[C3]).toMatchObject({ count: 1, n: 5 }); // item 4
  });

  it("three errors is not a change", () => {
    expect(consistency([{ runs: [err, err, err] }]).overall).toMatchObject({ count: 0, n: 1 });
  });

  it("no items gives null rates", () => {
    expect(consistency([]).overall).toEqual({ count: 0, n: 0, rate: null, interval: null });
  });
});
