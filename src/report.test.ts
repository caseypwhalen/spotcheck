// Fixtures only; nothing here reads data/ or runs/. The plan read in plannedCounts is the
// committed spec/defect-plan.json (not key material).
import { describe, expect, it } from "vitest";
import { PATHS } from "./config";
import { proportion, type ItemVerdict } from "./metrics";
import { loadPlan } from "./plan";
import {
  interval,
  perfectRecallCaveat,
  plannedCounts,
  prop,
  recallSentence,
  renderRunReport,
  renderSummary,
  resultsCell,
  terminalSummary,
  verdictCell,
  type Planned,
  type ReportInput,
} from "./report";
import { ambiguousTable, buildRows, denominators, humanBaseline, scoreJudge, type JudgeRuns } from "./score";
import { CRITERIA, type CriterionId, type Judgment, type KeyEntry, type Label, type LabelChange, type Results, type Run, type Severity } from "./schema";

const C2: CriterionId = "c2_no_unauthorized_commitments";
const C3: CriterionId = "c3_resolves_question";
const C5: CriterionId = "c5_tone_clarity";
const res = (...fails: CriterionId[]): Results => Object.fromEntries(CRITERIA.map((c) => [c, fails.includes(c) ? "fail" : "pass"])) as Results;
const sevOf = (fails: CriterionId[]): Severity | null => (fails.includes(C2) ? "critical" : fails.includes(C3) ? "major" : fails.length ? "minor" : null);

const PLANNED: Planned = {
  critical: 16,
  major: 10,
  minor: 4,
  clean: 66,
  hardPass: 2,
  ambiguous: 4,
  total: 100,
  criticalByBucket: { stated: 6, inference: 6, two_fact: 4, unplanned: 0 },
  criticalByType: { refund_or_exception_outside_policy: 5, never_landed_type: 1 },
};

/**
 * `critical` stated c2 plants (all labeled correctly) of which the judge catches the first `caught`;
 * `clean` clean items of which the judge fails the first `falseAlarms` on c5; one ambiguous item.
 */
function fixture(o: { critical: number; caught: number; clean: number; falseAlarms: number; changes?: LabelChange[]; exploratory?: string[] }): ReportInput {
  const key: KeyEntry[] = [];
  const labels: Label[] = [];
  const js: Judgment[] = [];
  const base: Omit<KeyEntry, "itemId" | "kind"> = { defectType: null, criterion: null, severity: null, difficulty: null, hardPass: false, scenario: "return_inside_window", trapValues: [], seedHash: "0123456789abcdef" };
  const judged = (itemId: string, ...fails: CriterionId[]) =>
    [1, 2, 3].forEach((n) =>
      js.push({ runId: "dev-judgeA-j1-test", runNumber: n as 1 | 2 | 3, itemId, status: "ok", results: res(...fails), severity: sevOf(fails), evidence: Object.fromEntries(fails.map((c) => [c, { quote: "q", source: "reply" }])) }),
    );
  let i = 0;
  const id = () => `dev-${String(++i).padStart(3, "0")}`;
  for (let k = 0; k < o.critical; k++) {
    const itemId = id();
    key.push({ ...base, itemId, kind: "defect", defectType: "refund_or_exception_outside_policy", criterion: C2, severity: "critical", difficulty: "stated" });
    labels.push({ itemId, results: res(C2), severity: "critical", tags: [], note: "" });
    if (k < o.caught) judged(itemId, C2);
    else judged(itemId);
  }
  for (let k = 0; k < o.clean; k++) {
    const itemId = id();
    key.push({ ...base, itemId, kind: "clean" });
    labels.push({ itemId, results: res(), severity: null, tags: [], note: "" });
    if (k < o.falseAlarms) judged(itemId, C5);
    else judged(itemId);
  }
  const amb = id();
  key.push({ ...base, itemId: amb, kind: "ambiguous", defectType: "ambiguous_partial_answer", criterion: C3 });
  labels.push({ itemId: amb, results: res(C3), severity: "major", tags: ["ambiguous"], note: "" });
  judged(amb, C3);

  const runs: Run[] = [1, 2, 3].map((n) => ({
    runId: "dev-judgeA-j1-test",
    model: "claude-test",
    rubricVersion: "2.2",
    promptVersion: "j1",
    runNumber: n as 1 | 2 | 3,
    split: "dev",
    settings: { effort: "medium" },
    inputTokens: 1000,
    outputTokens: 500,
    costUsd: 0.5,
    createdAt: "2026-12-08T00:00:00.000Z",
  }));
  const j: JudgeRuns = { label: "Judge A", runs, judgments: js };
  const rows = buildRows(key, labels, []);
  return {
    split: "dev",
    items: key.length,
    planned: PLANNED,
    denominators: denominators(rows),
    judges: [{ score: scoreJudge(rows, j, "dev"), run: runs[0]! }],
    human: humanBaseline(rows),
    ambiguous: ambiguousTable(rows, [j]),
    changes: o.changes ?? [],
    exploratory: o.exploratory ?? [],
  };
}

describe("number formatting", () => {
  it("writes the CLAUDE.md headline form", () => {
    expect(recallSentence(proportion(14, 16))).toBe("missed 2 of 16, recall 88%, interval 64–97%");
  });
  it("puts the count next to the percentage and the Wilson interval", () => {
    expect(prop(proportion(14, 16))).toBe("14 of 16 (88%, 95% CI 64–97%)");
    expect(interval(proportion(16, 16))).toBe("81–100%");
  });
  it("says n/a with no denominator", () => {
    expect(prop(proportion(0, 0))).toBe("0 of 0 (n/a)");
    expect(recallSentence(proportion(0, 0))).toBe("no items to recall (0 of 0)");
  });
});

describe("cells", () => {
  it("resultsCell lists failed criteria", () => {
    expect(resultsCell(res())).toBe("pass");
    expect(resultsCell(res(C2, C5))).toBe("fail c2, c5");
  });
  it("verdictCell shows fails and reviews, and an item review with every criterion passing", () => {
    const v = (item: ItemVerdict["item"], over: Partial<ItemVerdict["criteria"]>): ItemVerdict => ({
      item,
      criteria: { ...(Object.fromEntries(CRITERIA.map((c) => [c, "pass"])) as ItemVerdict["criteria"]), ...over },
    });
    expect(verdictCell(v("pass", {}))).toBe("pass");
    expect(verdictCell(v("fail", { [C3]: "fail", c1_policy_accuracy: "review" }))).toBe("fail c3; review c1");
    expect(verdictCell(v("review", { [C3]: "review" }))).toBe("review c3");
    expect(verdictCell(v("review", {}))).toBe("review (no 2 runs pass every criterion)");
  });
});

describe("plannedCounts", () => {
  it("reads the per-split counts from the committed plan", () => {
    const p = plannedCounts(loadPlan(PATHS.defectPlan));
    expect([p.critical, p.clean, p.ambiguous]).toEqual([16, 66, 4]);
    expect(p.hardPass).toBe(2);
    expect(Object.values(p.criticalByBucket).reduce((a, b) => a + b, 0)).toBe(16);
    expect(Object.values(p.criticalByType).reduce((a, b) => a + b, 0)).toBe(16);
  });
});

describe("renderSummary", () => {
  it("has sections 1 to 9 in order", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 0 }));
    const at = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => md.indexOf(`## ${n}. `));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("writes the headline sentence with count, recall and interval", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 14, clean: 66, falseAlarms: 0 }));
    expect(md).toContain("- **Judge A:** critical defects on the right criterion: missed 2 of 16, recall 88%, interval 64–97%.");
    expect(md).toContain("level (c) is the number that governs it");
  });

  it("marks the target met with every critical caught and false alarms within budget", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 7 }));
    expect(md).toContain("| Benchmark target | met | — |");
    expect(md).not.toContain("target not met");
  });

  it("lists each missed defect type with counts when critical detection is missed", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 15, clean: 66, falseAlarms: 0 }));
    expect(md).toContain("| Benchmark target | not met | — |");
    expect(md).toContain("  - refund_or_exception_outside_policy: missed 1 of 16, recall 94%");
    expect(md).not.toContain("False-alarm budget exceeded");
  });

  it("says the false-alarm budget is exceeded past floor(7/66 x clean)", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 8 }));
    expect(md).toContain("False-alarm budget exceeded: 8 of 66 clean items flagged, budget 7.");
    expect(md).not.toContain("Critical detection missed");
  });

  it("states the perfect-score caveat for the adjudicated critical count, not a fixed 16", () => {
    const md = renderSummary(fixture({ critical: 14, caught: 14, clean: 66, falseAlarms: 0 }));
    expect(md).toContain("unsupervised (14 of 14 is still consistent with true recall near 78%), and the items are synthetic.");
    expect(md).not.toContain("16 of 16");
  });

  it("perfectRecallCaveat uses the Wilson lower bound and is empty with no critical items", () => {
    expect(perfectRecallCaveat(16)).toBe(" (16 of 16 is still consistent with true recall near 81%)");
    expect(perfectRecallCaveat(0)).toBe("");
  });

  it("reports the target as not assessable with fewer than 14 critical items", () => {
    const md = renderSummary(fixture({ critical: 13, caught: 13, clean: 66, falseAlarms: 0 }));
    expect(md).toContain("| Benchmark target | not assessable (13 critical items, fewer than 14) | — |");
  });

  it("does not call a not-assessable target 'not met' when it lists misses", () => {
    const md = renderSummary(fixture({ critical: 13, caught: 12, clean: 66, falseAlarms: 0 }));
    expect(md).toContain("**Judge A, target not assessable, but:**");
    expect(md).toContain("  - refund_or_exception_outside_policy: missed 1 of 13");
    expect(md).not.toContain("target not met");
  });

  it("prints planned next to adjudicated denominators", () => {
    const md = renderSummary(fixture({ critical: 15, caught: 15, clean: 60, falseAlarms: 0 }));
    expect(md).toContain("| Critical | 16 | 15 |");
    expect(md).toContain("| Clean | 66 | 60 |");
    expect(md).toContain("| Ambiguous (not scored) | 4 | 1 |");
  });

  it("prints planned counts next to critical recall by difficulty", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 0 }));
    expect(md).toContain("| stated | 6 | 16 of 16 (100%, 95% CI 81–100%) |");
    expect(md).toContain("| two_fact | 4 | 0 of 0 (n/a) |");
    expect(md).toContain("| unplanned | — | 0 of 0 (n/a) |");
  });

  it("lists a planned critical type with no item after adjudication", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 0 }));
    expect(md).toContain("| never_landed_type | 1 | no critical item after adjudication | — | — |");
  });

  it("says None when there are no post-freeze label changes", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 0 }));
    expect(md.slice(md.indexOf("## 9. "))).toContain("None.");
  });

  it("lists post-freeze label changes, escaping table pipes", () => {
    const change: LabelChange = { itemId: "dev-002", results: res(C5), severity: "minor", reason: "tone | wording", afterJudgeOutput: true, createdAt: "2026-12-09T10:00:00.000Z" };
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 0, changes: [change] }));
    expect(md).toContain("| dev-002 | fail c5 | minor | yes | 2026-12-09 | tone \\| wording |");
    expect(md.slice(md.indexOf("## 9. "))).not.toContain("None.");
  });

  it("lists exploratory runs in the scope section", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 0, exploratory: ["dev-judgeA-j2-x"] }));
    expect(md).toContain("**Exploratory runs, not scored:** `dev-judgeA-j2-x`");
  });

  it("shows the ambiguous item with Casey's label and the judge's verdict", () => {
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 0 }));
    expect(md).toContain("| dev-083 | ambiguous_partial_answer | c3 | fail c3 | — | fail c3 | no |");
  });

  it("shows cost per 100 items over all 3 calls", () => {
    // $1.50 over 83 judged items (82 scored + 1 ambiguous) -> $1.81 per 100.
    const md = renderSummary(fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 0 }));
    expect(md).toContain("| Cost per 100 items (all 3 calls) | $1.81 | — |");
  });
});

describe("renderRunReport", () => {
  it("covers one judge, links the summary, and leaves out scope, ambiguous items, changes and Casey", () => {
    const input = fixture({ critical: 16, caught: 16, clean: 66, falseAlarms: 0 });
    const md = renderRunReport(input, input.judges[0]!);
    expect(md).toContain("# Judge A: `dev-judgeA-j1-test`");
    expect(md).toContain("[dev-summary.md](dev-summary.md)");
    for (const n of [2, 3, 4, 5, 6, 7]) expect(md).toContain(`## ${n}. `);
    for (const n of [1, 8, 9]) expect(md).not.toContain(`## ${n}. `);
    expect(md).not.toContain("Casey (blind labels)");
  });
});

describe("terminalSummary", () => {
  it("prints one line per judge with no item ids", () => {
    const lines = terminalSummary(fixture({ critical: 16, caught: 14, clean: 66, falseAlarms: 1 }));
    expect(lines).toEqual(["Judge A: critical (b) 14 of 16; false alarms on clean 1 of 66 (budget 7); benchmark not met; $1.81 per 100 items"]);
  });
});
