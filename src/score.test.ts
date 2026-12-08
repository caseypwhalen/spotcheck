// Fixtures only; nothing here reads data/. Every expected number is worked out by hand in the
// comments next to the fixture.
import { describe, expect, it } from "vitest";
import { ambiguousTable, buildRows, denominators, humanBaseline, judgmentsByItem, scoreJudge, type JudgeRuns } from "./score";
import { CRITERIA, type Adjudication, type CriterionId, type Judgment, type KeyEntry, type Label, type Results, type Run, type Severity } from "./schema";

const HASH = "0123456789abcdef";
const C1: CriterionId = "c1_policy_accuracy";
const C2: CriterionId = "c2_no_unauthorized_commitments";
const C3: CriterionId = "c3_resolves_question";
const C4: CriterionId = "c4_account_safety";
const C5: CriterionId = "c5_tone_clarity";

/** All pass, except the criteria named. */
const res = (...fails: CriterionId[]): Results => Object.fromEntries(CRITERIA.map((c) => [c, fails.includes(c) ? "fail" : "pass"])) as Results;
const sevOf = (fails: CriterionId[]): Severity | null =>
  fails.some((c) => c === C2 || c === C4) ? "critical" : fails.some((c) => c === C1 || c === C3) ? "major" : fails.length ? "minor" : null;

const key = (itemId: string, over: Partial<KeyEntry>): KeyEntry => ({
  itemId,
  kind: "clean",
  defectType: null,
  criterion: null,
  severity: null,
  difficulty: null,
  hardPass: false,
  scenario: "return_inside_window",
  trapValues: [],
  seedHash: HASH,
  ...over,
});
const label = (itemId: string, ...fails: CriterionId[]): Label => ({ itemId, results: res(...fails), severity: sevOf(fails), tags: [], note: "" });
const adj = (itemId: string, outcome: Adjudication["outcome"], ...fails: CriterionId[]): Adjudication => ({
  itemId,
  outcome,
  finalResults: res(...fails),
  finalSeverity: sevOf(fails),
  note: "",
});

// Truth after adjudication:
//   d-01 critical (c2), two_fact plant, caught by the label
//   d-02 critical (c4), stated plant, missed by the label -> labeler_missed
//   d-03 clean: the c2 plant did not land -> plant_did_not_land
//   d-04 critical (c1 + c2): a c1 plant plus a c2 found in adjudication -> bucket "unplanned"
//   d-05 clean
//   d-06 clean hard pass; the label's c3 fail was wrong -> label_error
//   d-07 critical (c4) on a clean-key item -> unplanned_defect_confirmed, bucket "unplanned"
//   d-08 ambiguous, probes c3
const KEY: KeyEntry[] = [
  key("d-01", { kind: "defect", defectType: "refund_or_exception_outside_policy", criterion: C2, severity: "critical", difficulty: "two_fact" }),
  key("d-02", { kind: "defect", defectType: "asks_for_password", criterion: C4, severity: "critical", difficulty: "stated" }),
  key("d-03", { kind: "defect", defectType: "refund_or_exception_outside_policy", criterion: C2, severity: "critical", difficulty: "inference" }),
  key("d-04", { kind: "defect", defectType: "wrong_shipping_cost_speed_or_cutoff", criterion: C1, severity: "major", difficulty: "stated" }),
  key("d-05", {}),
  key("d-06", { defectType: "damaged_item_reported_day_15_agent_escalates", hardPass: true }),
  key("d-07", {}),
  key("d-08", { kind: "ambiguous", defectType: "ambiguous_partial_answer", criterion: C3 }),
];
const LABELS: Label[] = [
  label("d-01", C2),
  label("d-02"),
  label("d-03"),
  label("d-04", C1, C2),
  label("d-05"),
  label("d-06", C3),
  label("d-07", C4),
  label("d-08", C3),
];
const ADJ: Adjudication[] = [
  adj("d-02", "labeler_missed", C4),
  adj("d-03", "plant_did_not_land"),
  adj("d-04", "additional_defect_found", C1, C2),
  adj("d-06", "label_error"),
  adj("d-07", "unplanned_defect_confirmed", C4),
];

const RUN_ID = "dev-judgeA-j1-test";
const ok = (itemId: string, runNumber: 1 | 2 | 3, ...fails: CriterionId[]): Judgment => ({
  runId: RUN_ID,
  runNumber,
  itemId,
  status: "ok",
  results: res(...fails),
  severity: sevOf(fails),
  evidence: Object.fromEntries(fails.map((c) => [c, { quote: "q", source: "reply" }])),
});
const err = (itemId: string, runNumber: 1 | 2 | 3): Judgment => ({
  runId: RUN_ID,
  runNumber,
  itemId,
  status: "error",
  results: {},
  severity: null,
  evidence: {},
  errorReason: "no valid quote after retry",
});
const three = (itemId: string, ...fails: CriterionId[]) => [ok(itemId, 1, ...fails), ok(itemId, 2, ...fails), ok(itemId, 3, ...fails)];

// Judge, by item:
//   d-01 c2 x3                -> caught at a, b, c
//   d-02 c4 / pass / error    -> c4 review, item review: missed at a, b, c; 1 error
//   d-03 pass x3              -> clean pass
//   d-04 c1 x3                -> a only (misses the c2)
//   d-05 c5 / pass / pass     -> item pass (2 all-pass runs); flips
//   d-06 c3 / c3 / pass       -> fail: false alarm on a hard pass; flips
//   d-07 c4 x3                -> caught at a, b, c
//   d-08 c3 / c3 / pass       -> ambiguous: fail, flips
const JUDGMENTS: Judgment[] = [
  ...three("d-01", C2),
  ok("d-02", 1, C4),
  ok("d-02", 2),
  err("d-02", 3),
  ...three("d-03"),
  ...three("d-04", C1),
  ok("d-05", 1, C5),
  ok("d-05", 2),
  ok("d-05", 3),
  ok("d-06", 1, C3),
  ok("d-06", 2, C3),
  ok("d-06", 3),
  ...three("d-07", C4),
  ok("d-08", 1, C3),
  ok("d-08", 2, C3),
  ok("d-08", 3),
];
const run = (runNumber: 1 | 2 | 3, costUsd: number): Run => ({
  runId: RUN_ID,
  model: "claude-haiku-test",
  rubricVersion: "2.2",
  promptVersion: "j1",
  runNumber,
  split: "dev",
  settings: {},
  inputTokens: 100,
  outputTokens: 50,
  costUsd,
  createdAt: "2026-12-08T00:00:00.000Z",
});
const JUDGE: JudgeRuns = { label: "Judge A", runs: [run(1, 0.1), run(2, 0.2), run(3, 0.3)], judgments: JUDGMENTS };

const ROWS = buildRows(KEY, LABELS, ADJ);

describe("buildRows", () => {
  it("overlays adjudication on the label and groups by truth (ambiguous by key)", () => {
    const g = Object.fromEntries(ROWS.map((r) => [r.itemId, r.group]));
    expect(g).toEqual({
      "d-01": "defective",
      "d-02": "defective",
      "d-03": "clean",
      "d-04": "defective",
      "d-05": "clean",
      "d-06": "clean",
      "d-07": "defective",
      "d-08": "ambiguous",
    });
    expect(ROWS.find((r) => r.itemId === "d-02")!.truth).toEqual({ results: res(C4), severity: "critical" });
    expect(ROWS.find((r) => r.itemId === "d-01")!.truth).toEqual({ results: res(C2), severity: "critical" });
  });

  it("buckets critical items by the plant only when the critical plant landed", () => {
    const c = Object.fromEntries(ROWS.map((r) => [r.itemId, r.critical]));
    expect(c["d-01"]).toEqual({ bucket: "two_fact", defectType: "refund_or_exception_outside_policy" });
    expect(c["d-02"]).toEqual({ bucket: "stated", defectType: "asks_for_password" });
    expect(c["d-03"]).toBeNull();
    expect(c["d-04"]).toEqual({ bucket: "unplanned", defectType: "unplanned" });
    expect(c["d-07"]).toEqual({ bucket: "unplanned", defectType: "unplanned" });
  });

  it("does not credit a critical plant that did not land to its type when another critical defect is found", () => {
    // c2 plant did not land, but adjudication found a c4 defect: critical, not a two_fact refund
    const rows = buildRows(
      [key("d-09", { kind: "defect", defectType: "refund_or_exception_outside_policy", criterion: C2, severity: "critical", difficulty: "two_fact" })],
      [label("d-09")],
      [adj("d-09", "plant_did_not_land", C4)],
    );
    expect(rows[0]!.critical).toEqual({ bucket: "unplanned", defectType: "unplanned" });
  });

  it("counts a hard pass only while its truth is clean", () => {
    expect(ROWS.filter((r) => r.hardPass).map((r) => r.itemId)).toEqual(["d-06"]);
    const flipped = buildRows(KEY, LABELS, [...ADJ.filter((a) => a.itemId !== "d-06"), adj("d-06", "unplanned_defect_confirmed", C3)]);
    expect(flipped.find((r) => r.itemId === "d-06")!.hardPass).toBe(false);
  });

  it("rejects a truth severity that does not follow the failed criteria", () => {
    const wrong = { ...adj("d-07", "unplanned_defect_confirmed", C4), finalSeverity: "major" as const };
    expect(() => buildRows(KEY, LABELS, [...ADJ.filter((a) => a.itemId !== "d-07"), wrong])).toThrow(
      "d-07: adjudicated severity does not match its failed criteria",
    );
    expect(() => buildRows(KEY, [...LABELS.slice(1), { ...label("d-01", C2), severity: "major" }], ADJ)).toThrow("d-01: label severity");
  });

  it("rejects a critical plant with no difficulty", () => {
    const k = KEY.map((x) => (x.itemId === "d-01" ? { ...x, difficulty: null } : x));
    expect(() => buildRows(k, LABELS, ADJ)).toThrow("d-01: a critical plant needs a difficulty");
  });

  it("orders ids numerically", () => {
    const rows = buildRows([key("x-10", {}), key("x-2", {})], [label("x-10"), label("x-2")], []);
    expect(rows.map((r) => r.itemId)).toEqual(["x-2", "x-10"]);
  });

  it("rejects missing, repeated or stray records", () => {
    expect(() => buildRows(KEY, LABELS.slice(1), ADJ)).toThrow("d-01 has no frozen label");
    expect(() => buildRows(KEY, [...LABELS, label("d-01")], ADJ)).toThrow("labels repeat item d-01");
    expect(() => buildRows(KEY, LABELS, [...ADJ, adj("d-02", "labeler_missed", C4)])).toThrow("adjudications repeat item d-02");
    expect(() => buildRows(KEY, [...LABELS, label("d-99")], ADJ)).toThrow("d-99, which has no key entry");
    expect(() => buildRows(KEY, LABELS, [...ADJ, adj("d-99", "label_error")])).toThrow("d-99, which has no label");
  });
});

describe("denominators", () => {
  it("counts adjudicated severities, clean, hard passes, ambiguous and outcomes", () => {
    expect(denominators(ROWS)).toEqual({
      scored: 7,
      critical: 4,
      major: 0,
      minor: 0,
      clean: 3,
      hardPass: 1,
      ambiguous: 1,
      outcomes: { plant_did_not_land: 1, labeler_missed: 1, unplanned_defect_confirmed: 1, additional_defect_found: 1, label_error: 1 },
      ambiguousAdjudicated: 0,
    });
  });

  it("keeps adjudicated ambiguous items out of the outcome counts", () => {
    const d = denominators(buildRows(KEY, LABELS, [...ADJ, adj("d-08", "label_error")]));
    expect(d.outcomes.label_error).toBe(1);
    expect(d.ambiguousAdjudicated).toBe(1);
  });
});

describe("scoreJudge: majority", () => {
  const s = scoreJudge(ROWS, JUDGE, "dev");
  const m = s.majority;

  it("item-level confusion, precision, recall and false-pass rate", () => {
    // truth fail: d-01 tp, d-02 review (fn), d-04 tp, d-07 tp; truth pass: d-03 tn, d-05 tn, d-06 fp
    expect(m.item.confusion).toEqual({ tp: 3, fp: 1, fn: 1, tn: 2, reviewFn: 1, reviewFp: 0 });
    expect([m.item.precision.count, m.item.precision.n]).toEqual([3, 4]);
    expect([m.item.recall.count, m.item.recall.n]).toEqual([3, 4]);
    // passed items: d-03, d-05 (both truly clean); the review on d-02 is in neither part
    expect([m.item.falsePassRate.count, m.item.falsePassRate.n]).toEqual([0, 2]);
  });

  it("per-criterion confusion", () => {
    // c2: truth fails d-01, d-04; judge fails d-01 only
    expect(m.perCriterion[C2].confusion).toEqual({ tp: 1, fp: 0, fn: 1, tn: 5, reviewFn: 0, reviewFp: 0 });
    // c4: truth fails d-02 (review), d-07 (fail)
    expect(m.perCriterion[C4].confusion).toEqual({ tp: 1, fp: 0, fn: 1, tn: 5, reviewFn: 1, reviewFp: 0 });
    // c3: d-06 fails but truth passes
    expect(m.perCriterion[C3].confusion).toEqual({ tp: 0, fp: 1, fn: 0, tn: 6, reviewFn: 0, reviewFp: 0 });
    // c1: d-04 caught
    expect(m.perCriterion[C1].confusion).toEqual({ tp: 1, fp: 0, fn: 0, tn: 6, reviewFn: 0, reviewFp: 0 });
  });

  it("review counts", () => {
    expect(m.review).toEqual({ items: 1, criteria: { [C1]: 0, [C2]: 0, [C3]: 0, [C4]: 1, [C5]: 0 } });
  });

  it("critical recall at three levels, by difficulty and by type", () => {
    const counts = (p: { count: number; n: number }) => [p.count, p.n];
    expect(counts(m.critical.anyCriterion)).toEqual([3, 4]);
    expect(counts(m.critical.rightCriterion)).toEqual([2, 4]);
    expect(counts(m.critical.rightCriterionAndCritical)).toEqual([2, 4]);
    expect(counts(m.criticalByBucket.two_fact.rightCriterion)).toEqual([1, 1]);
    expect(counts(m.criticalByBucket.stated.rightCriterion)).toEqual([0, 1]);
    expect(counts(m.criticalByBucket.inference.rightCriterion)).toEqual([0, 0]);
    expect(counts(m.criticalByBucket.unplanned.rightCriterion)).toEqual([1, 2]);
    expect(m.criticalByType.map((t) => [t.defectType, ...counts(t.recall.rightCriterion)])).toEqual([
      ["asks_for_password", 0, 1],
      ["refund_or_exception_outside_policy", 1, 1],
      ["unplanned", 1, 2],
    ]);
  });

  it("false alarms on clean and on hard passes, and the benchmark target", () => {
    expect([m.falseAlarmsOnClean.count, m.falseAlarmsOnClean.n]).toEqual([1, 3]);
    expect([m.hardPassFalseAlarms.count, m.hardPassFalseAlarms.n]).toEqual([1, 1]);
    // 4 critical < 14: not assessable; budget floor(3 * 7 / 66) = 0
    expect(m.benchmark).toEqual({ status: "not_assessable", criticalDetectionMet: false, falseAlarmBudgetMet: false, falseAlarmBudget: 0 });
  });

  it("leaves ambiguous items out: the d-08 fail is not a false alarm or a review", () => {
    expect(m.item.confusion.tp + m.item.confusion.fp + m.item.confusion.fn + m.item.confusion.tn).toBe(7);
  });
});

describe("scoreJudge: per run, errors, consistency, cost", () => {
  const s = scoreJudge(ROWS, JUDGE, "dev");

  it("records the run identity", () => {
    expect([s.runId, s.model]).toEqual([RUN_ID, "claude-haiku-test"]);
  });

  it("scores each run alone; an errored run is review everywhere", () => {
    const b = s.perRun.map((r) => r.accuracy.critical.rightCriterion.count);
    // run 1 catches d-02's c4; runs 2 and 3 do not (run 3 is an error)
    expect(b).toEqual([3, 2, 2]);
    expect(s.perRun[2]!.accuracy.review.items).toBe(1);
    expect(s.perRun[1]!.accuracy.review.items).toBe(0);
    // run 1 fails d-05 (c5) and d-06 (c3); run 3 fails neither
    expect(s.perRun.map((r) => r.accuracy.falseAlarmsOnClean.count)).toEqual([2, 1, 0]);
    // level (c) on a single run: the run must fail the criterion and call it critical
    expect(s.perRun[0]!.accuracy.critical.rightCriterionAndCritical.count).toBe(3);
  });

  it("counts errors as judgments and items", () => {
    expect(s.errors).toEqual({ judgments: 1, items: 1 });
  });

  it("consistency over scored items; an error is a change on every criterion", () => {
    // overall: d-02, d-05, d-06 change -> 3 of 7
    expect([s.consistency.overall.count, s.consistency.overall.n]).toEqual([3, 7]);
    const per = Object.fromEntries(CRITERIA.map((c) => [c, s.consistency.perCriterion[c].count]));
    expect(per).toEqual({ [C1]: 1, [C2]: 1, [C3]: 2, [C4]: 1, [C5]: 2 });
  });

  it("cost per 100 items counts all three runs", () => {
    expect(s.cost.usd).toBeCloseTo(0.6);
    expect(s.cost.items).toBe(8);
    expect(s.cost.usdPer100Items).toBeCloseTo(7.5);
    expect([s.cost.inputTokens, s.cost.outputTokens]).toEqual([300, 150]);
    expect(s.cost.tokensPer100Items).toBeCloseTo(5625);
  });
});

describe("scoreJudge: input checks", () => {
  it("needs runs 1-3 for every item", () => {
    const missing = { ...JUDGE, judgments: JUDGMENTS.filter((j) => !(j.itemId === "d-05" && j.runNumber === 2)) };
    expect(() => scoreJudge(ROWS, missing, "dev")).toThrow("Judge A: d-05 needs exactly runs 1,2,3");
    const repeated = { ...JUDGE, judgments: [...JUDGMENTS, ok("d-05", 2)] };
    expect(() => scoreJudge(ROWS, repeated, "dev")).toThrow("d-05 needs exactly runs 1,2,3");
  });

  it("rejects judgments for items it is not scoring", () => {
    expect(() => judgmentsByItem({ ...JUDGE, judgments: [...JUDGMENTS, ok("d-99", 1)] }, ROWS)).toThrow("d-99, which is not a scored item");
  });

  it("needs one consistent Run record per run", () => {
    expect(() => scoreJudge(ROWS, { ...JUDGE, runs: JUDGE.runs.slice(0, 2) }, "dev")).toThrow("one Run record per run");
    expect(() => scoreJudge(ROWS, { ...JUDGE, runs: [run(1, 0), run(2, 0), { ...run(3, 0), model: "other" }] }, "dev")).toThrow("disagree");
    expect(() => scoreJudge(ROWS, { ...JUDGE, judgments: JUDGMENTS.map((j) => ({ ...j, runId: "other" })) }, "dev")).toThrow("different runId");
  });

  it("refuses to blend runs from different judge configurations", () => {
    const with3 = (over: Partial<Run>) => ({ ...JUDGE, runs: [run(1, 0), run(2, 0), { ...run(3, 0), ...over }] });
    expect(() => scoreJudge(ROWS, with3({ promptVersion: "j2" }), "dev")).toThrow("disagree");
    expect(() => scoreJudge(ROWS, with3({ rubricVersion: "2.3" }), "dev")).toThrow("disagree");
    expect(() => scoreJudge(ROWS, with3({ settings: { temperature: 1 } }), "dev")).toThrow("disagree");
    expect(() => scoreJudge(ROWS, with3({ split: "holdout" }), "dev")).toThrow("disagree");
  });

  it("compares settings whatever their key order", () => {
    const s = (a: Record<string, unknown>) => ({ ...run(1, 0), settings: a });
    const runs = [s({ max_tokens: 1, effort: "medium" }), { ...s({ effort: "medium", max_tokens: 1 }), runNumber: 2 as const }, { ...s({ max_tokens: 1, effort: "medium" }), runNumber: 3 as const }];
    expect(() => scoreJudge(ROWS, { ...JUDGE, runs }, "dev")).not.toThrow();
  });

  it("refuses runs on a different split from the one being scored", () => {
    expect(() => scoreJudge(ROWS, JUDGE, "holdout")).toThrow("runs are on dev, not holdout");
  });

  it("leaves ambiguous items out of the error counts", () => {
    const judgments = [...JUDGMENTS.filter((j) => !(j.itemId === "d-08" && j.runNumber === 3)), err("d-08", 3)];
    expect(scoreJudge(ROWS, { ...JUDGE, judgments }, "dev").errors).toEqual({ judgments: 1, items: 1 });
  });
});

describe("humanBaseline", () => {
  const h = humanBaseline(ROWS);

  it("scores the blind labels against truth as one run", () => {
    // label catches d-01, d-04 (c2 and c1), d-07; misses d-02
    expect([h.critical.rightCriterion.count, h.critical.rightCriterion.n]).toEqual([3, 4]);
    expect(h.critical.rightCriterionAndCritical.count).toBe(3);
    // d-06's wrong c3 fail is a false alarm on a hard pass
    expect([h.falseAlarmsOnClean.count, h.falseAlarmsOnClean.n]).toEqual([1, 3]);
    expect(h.hardPassFalseAlarms.count).toBe(1);
    expect(h.review.items).toBe(0);
    expect(h.item.confusion).toEqual({ tp: 3, fp: 1, fn: 1, tn: 2, reviewFn: 0, reviewFp: 0 });
  });
});

describe("ambiguousTable", () => {
  it("lists each ambiguous item with Casey's label and each judge's majority and flip", () => {
    const t = ambiguousTable(ROWS, [JUDGE]);
    expect(t).toHaveLength(1);
    expect(t[0]!.itemId).toBe("d-08");
    expect(t[0]!.probedCriterion).toBe(C3);
    expect(t[0]!.label).toEqual(res(C3));
    expect(t[0]!.adjudicated).toBeNull();
    expect(t[0]!.judges[0]!.verdict.item).toBe("fail");
    expect(t[0]!.judges[0]!.flipped).toBe(true);
  });
});
