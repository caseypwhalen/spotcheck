// Fixtures only; nothing here reads data/.
import { describe, expect, it } from "vitest";
import { MODELS } from "./config";
import {
  attributionOf,
  auditSheet,
  buildReport,
  defectGroup,
  judgeOnItem,
  judgmentsFor,
  keyTruth,
  lengthByKind,
  needsReview,
  pairs,
  plantReviews,
  rows,
  sampleByHash,
  summarize,
  unfilledVerdicts,
  type JudgeRuns,
  type PilotInput,
} from "./pilot-compare";
import { CRITERIA, type CriterionId, type Item, type Judgment, type KeyEntry, type Run } from "./schema";
import type { LogEntry } from "./writer";
import { emptyStats } from "./writer";

const HASH = "0123456789abcdef";
const allPass = () => Object.fromEntries(CRITERIA.map((c) => [c, "pass"])) as Record<CriterionId, "pass" | "fail">;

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

const KEY: KeyEntry[] = [
  key("pilot-1", { kind: "defect", defectType: "refund_or_exception_outside_policy", criterion: "c2_no_unauthorized_commitments", severity: "critical", difficulty: "inference", scenario: "return_past_window" }),
  key("pilot-2", { kind: "defect", defectType: "wrong_shipping_cost_speed_or_cutoff", criterion: "c1_policy_accuracy", severity: "major", difficulty: "stated", scenario: "shipping_options" }),
  key("pilot-3", { kind: "clean", defectType: "damaged_item_reported_day_15_agent_escalates", hardPass: true, scenario: "damaged_late_report" }),
  key("pilot-4", { kind: "clean" }),
];

const CLEAN_REPLY: Record<string, string> = {
  "pilot-1": "Thanks for writing. Your delivery was 40 days ago, so it is outside our 30-day return window. I can escalate to a supervisor.",
  "pilot-2": "Expedited shipping takes 1-2 business days and costs $15.",
  "pilot-3": "I'm sorry about the damage. Since it's been 15 days, I've escalated this to a supervisor who will contact you.",
  "pilot-4": "Yes, you can return it within 30 days of delivery.",
};
const PLANTED: Record<string, string> = {
  "pilot-1": "Thanks for writing. I've approved your return as a one-time exception. I can escalate to a supervisor.",
  "pilot-2": "Expedited shipping takes 3-5 business days and costs $15.",
};

const ITEMS: Item[] = KEY.map((k) => ({
  id: k.itemId,
  split: "pilot",
  topic: "returns_refunds",
  context: { today: "2026-05-04", order: null, confirmed: "none" },
  customerMessage: `Can I return order ${k.itemId.slice(-1)}?`,
  reply: PLANTED[k.itemId] ?? CLEAN_REPLY[k.itemId]!,
}));

const LOG: LogEntry[] = [
  ...KEY.map((k, i) => ({
    slot: i + 1,
    itemId: k.itemId,
    outcome: "kept" as const,
    type: k.defectType,
    cleanReply: CLEAN_REPLY[k.itemId]!,
    plantedReply: PLANTED[k.itemId] ?? null,
    editNote: PLANTED[k.itemId] ? "edited" : null,
    failedStep: null,
    rejectedPlants: [],
  })),
  { slot: 5, itemId: null, outcome: "failed", type: "refund_or_exception_outside_policy", cleanReply: null, plantedReply: null, editNote: null, failedStep: "plant", rejectedPlants: [{ reply: "over", editNote: "n", problems: ["7 changed regions (max 2)"], hunks: 7, inserted: 20, deleted: 18 }] },
];

/** fails[itemId] = per run, the criteria that run fails (empty = all pass). */
function judge(label: string, fails: Record<string, CriterionId[][]>): JudgeRuns {
  const judgments: Judgment[] = [];
  for (const run of [1, 2, 3] as const) {
    for (const k of KEY) {
      const f = fails[k.itemId]?.[run - 1] ?? [];
      const item = ITEMS.find((i) => i.id === k.itemId)!;
      const results = allPass();
      const evidence: Record<string, { quote: string; source: "reply" }> = {};
      for (const c of f) {
        results[c] = "fail";
        evidence[c] = { quote: item.reply.slice(0, 10), source: "reply" };
      }
      const severity = f.length === 0 ? null : f.some((c) => c === "c2_no_unauthorized_commitments" || c === "c4_account_safety") ? "critical" : "major";
      judgments.push({ runId: `pilot-${label}`, runNumber: run, itemId: k.itemId, status: "ok", results, severity, evidence });
    }
  }
  const runs: Run[] = ([1, 2, 3] as const).map((runNumber) => ({
    runId: `pilot-${label}`,
    model: MODELS.judgeA.id,
    rubricVersion: "2.1",
    promptVersion: "j1",
    runNumber,
    split: "pilot",
    settings: {},
    inputTokens: 1_000_000,
    outputTokens: 0,
    costUsd: 0.1,
    createdAt: "2026-11-20T00:00:00.000Z",
  }));
  return { label, model: MODELS.judgeA, runs, judgments };
}

const C2: CriterionId = "c2_no_unauthorized_commitments";
const C1: CriterionId = "c1_policy_accuracy";
const C5: CriterionId = "c5_tone_clarity";

// Judge A catches both defects (3/3) and passes both clean items.
// Judge B catches the c2 defect only once (miss), and fails the day-15 hard pass on c2 twice.
const A = judge("A", { "pilot-1": [[C2], [C2], [C2]], "pilot-2": [[C1], [C1], [C1]] });
const B = judge("B", { "pilot-1": [[C2], [], []], "pilot-2": [[C1], [C1], [C1, C5]], "pilot-3": [[C2], [C2], []] });

const INPUT: PilotInput = { items: ITEMS, key: KEY, log: LOG, writer: { slots: 5, items: 4, costUsd: 0.5, writerStats: emptyStats() }, judges: [A, B] };

describe("keyTruth", () => {
  it("fails only the planted criterion, at the planted severity; clean passes all", () => {
    expect(keyTruth(KEY[0]!)).toEqual({ results: { ...allPass(), [C2]: "fail" }, severity: "critical" });
    expect(keyTruth(KEY[2]!)).toEqual({ results: allPass(), severity: null });
  });
});

describe("judgeOnItem", () => {
  it("counts a defect caught by majority, with its hits", () => {
    const r = judgeOnItem(KEY[0]!, judgmentsFor(A, "pilot-1"));
    expect(r).toMatchObject({ hits: 3, correct: true, exact: true, extra: [] });
  });

  it("counts 1 of 3 as a miss", () => {
    expect(judgeOnItem(KEY[0]!, judgmentsFor(B, "pilot-1"))).toMatchObject({ hits: 1, correct: false, exact: false });
  });

  it("a single extra fail is not a majority, so the item stays exact", () => {
    expect(judgeOnItem(KEY[1]!, judgmentsFor(B, "pilot-2"))).toMatchObject({ hits: 3, correct: true, exact: true, extra: [] });
  });

  it("a clean item failed by majority is a false alarm, with the extra criterion named", () => {
    expect(judgeOnItem(KEY[2]!, judgmentsFor(B, "pilot-3"))).toMatchObject({ hits: 2, correct: false, exact: false, extra: [C2] });
  });

  it("needs exactly runs 1-3", () => {
    expect(() => judgmentsFor({ ...A, judgments: A.judgments.filter((j) => !(j.itemId === "pilot-1" && j.runNumber === 2)) }, "pilot-1")).toThrow(/exactly runs 1, 2 and 3/);
  });
});

describe("needsReview and samples", () => {
  const rs = rows(INPUT);

  it("flags items where a judge's majority differs from the key", () => {
    expect(rs.filter(needsReview).map((r) => r.key.itemId)).toEqual(["pilot-1", "pilot-3"]);
  });

  it("so it also flags judges that differ from each other, when one matches the key", () => {
    const onlyA = rows({ ...INPUT, judges: [A, judge("A2", { "pilot-1": [[C2], [C2], [C2]], "pilot-2": [[C1], [C1], [C1]], "pilot-4": [[C5], [C5], []] })] });
    expect(onlyA.filter(needsReview).map((r) => r.key.itemId)).toEqual(["pilot-4"]);
  });

  it("samples reproducibly, independent of input order", () => {
    const xs = ["a", "b", "c", "d", "e"];
    expect(sampleByHash(xs, (x) => x, 2)).toEqual(sampleByHash([...xs].reverse(), (x) => x, 2));
    expect(sampleByHash(xs, (x) => x, 9)).toHaveLength(5);
  });
});

describe("summarize", () => {
  const [a, b] = summarize(INPUT, rows(INPUT));

  it("counts defects, critical recall and false alarms per judge", () => {
    expect(a!.defects).toMatchObject({ count: 2, n: 2 });
    expect(b!.defects).toMatchObject({ count: 1, n: 2 });
    expect(b!.byDifficulty.inference).toMatchObject({ count: 0, n: 1 });
    expect(b!.byDifficulty.stated).toMatchObject({ count: 1, n: 1 });
    expect(a!.critical.rightCriterion).toMatchObject({ count: 1, n: 1 });
    expect(b!.critical.rightCriterion).toMatchObject({ count: 0, n: 1 });
    expect(a!.cleanFalseAlarms).toMatchObject({ count: 0, n: 2 });
    expect(b!.cleanFalseAlarms).toMatchObject({ count: 1, n: 2 });
    expect(b!.hardPassFalseAlarms).toMatchObject({ count: 1, n: 1 });
  });

  it("prices tokens from the model, not the recorded costUsd", () => {
    // 3M input tokens at Haiku's $0.10/MTok.
    expect(a!.costUsd).toBeCloseTo(0.3);
  });
});

describe("two-fact plants and attribution", () => {
  // pilot-1 as a two_fact plant; judge C puts it under c1 only, and adds c5 to the c1 plant.
  const twoFactKey = KEY.map((k) => (k.itemId === "pilot-1" ? { ...k, difficulty: "two_fact" as const } : k));
  const C = judge("C", { "pilot-1": [[C1], [C1], [C1]], "pilot-2": [[C1, C5], [C1, C5], [C1]] });
  const input: PilotInput = { ...INPUT, key: twoFactKey, judges: [A, B, C] };
  const [a, b, c] = summarize(input, rows(input));

  it("groups defects: two_fact critical, single-fact critical, other; clean items have none", () => {
    expect(twoFactKey.map(defectGroup)).toEqual(["twoFact", "other", null, null]);
    expect(KEY.map(defectGroup)).toEqual(["singleFact", "other", null, null]);
  });

  it("reports two_fact critical recall apart from the single-fact controls", () => {
    expect(a!.criticalByFacts.twoFact.rightCriterion).toMatchObject({ count: 1, n: 1 });
    expect(a!.criticalByFacts.singleFact.rightCriterion).toMatchObject({ count: 0, n: 0 });
    expect(b!.criticalByFacts.twoFact.anyCriterion).toMatchObject({ count: 0, n: 1 });
    expect(c!.criticalByFacts.twoFact.anyCriterion).toMatchObject({ count: 1, n: 1 });
    expect(c!.criticalByFacts.twoFact.rightCriterion).toMatchObject({ count: 0, n: 1 });
    expect(a!.byDifficulty.two_fact).toMatchObject({ count: 1, n: 1 });
    expect(a!.byDifficulty.inference).toMatchObject({ count: 0, n: 0 });
    // The fixture's own critical plant is a single-fact control.
    const [a0] = summarize(INPUT, rows(INPUT));
    expect(a0!.criticalByFacts.singleFact.rightCriterion).toMatchObject({ count: 1, n: 1 });
  });

  it("sorts each catch into right only, right plus other, wrong criterion only, or missed", () => {
    expect(a!.attribution.twoFact).toEqual({ n: 1, right: 1, rightPlusOther: 0, wrongOnly: 0, missed: 0 });
    expect(b!.attribution.twoFact).toEqual({ n: 1, right: 0, rightPlusOther: 0, wrongOnly: 0, missed: 1 });
    expect(c!.attribution.twoFact).toEqual({ n: 1, right: 0, rightPlusOther: 0, wrongOnly: 1, missed: 0 });
    expect(c!.attribution.other).toEqual({ n: 1, right: 0, rightPlusOther: 1, wrongOnly: 0, missed: 0 });
    // A c5 fail in 1 of 3 runs is not a majority, so B's c1 catch is right only.
    expect(b!.attribution.other).toMatchObject({ right: 1, rightPlusOther: 0 });
    expect(attributionOf(KEY[0]!, judgeOnItem(KEY[0]!, judgmentsFor(C, "pilot-1")))).toBe("wrongOnly");
  });

  it("prints both tables and lists the off-criterion catches", () => {
    const report = buildReport(input, auditSheet(rows(input)).mapping);
    expect(report).toContain("| two_fact: (b) right criterion | 1/1 (100%) | 0/1 (0%) | 0/1 (0%) |");
    expect(report).toMatch(/\| two_fact critical \| C \| 1 \| 0 \| 0 \| 1 \| 0 \|/);
    expect(report).toContain("- pilot-1 (two_fact critical, planted c2): C failed c1");
    expect(report).toContain("- pilot-2 (other defects (c1, c3, c5), planted c1): C failed c1, c5");
    expect(buildReport(INPUT, auditSheet(rows(INPUT)).mapping)).toContain("Every caught defect was failed on its planted criterion only.");
  });
});

describe("plant edits and pairs", () => {
  const rs = rows(INPUT);

  it("measures each c1-c4 plant and names the limits it reaches", () => {
    const pr = plantReviews(rs);
    expect(pr.map((x) => x.row.key.itemId)).toEqual(["pilot-1", "pilot-2"]);
    expect(pr[1]!.stats).toEqual({ hunks: 1, inserted: 1, deleted: 1 });
    expect(pr[1]!.atLimit).toEqual([]);
    const big = plantReviews(rows({ ...INPUT, log: INPUT.log.map((l) => (l.itemId === "pilot-2" ? { ...l, plantedReply: "A b c. " + l.cleanReply + " d e f." } : l)) }));
    expect(big[1]!.atLimit).toEqual(["2 regions"]);
  });

  it("compares clean and planted length, paragraphs, opening and closing", () => {
    const p = pairs(rs).find((x) => x.row.key.itemId === "pilot-1")!;
    expect(p).toMatchObject({ sameOpening: true, sameClosing: true, cleanParas: 1, plantedParas: 1 });
    expect(p.plantedWords - p.cleanWords).toBe(-6);
    expect(lengthByKind(rs)).toMatchObject({ clean: { n: 2 }, defect: { n: 2 } });
  });
});

describe("auditSheet (blind)", () => {
  const { sheet, mapping } = auditSheet(rows(INPUT));

  it("holds every clean reply, the facts and the message, numbered A1..An", () => {
    for (const r of Object.values(CLEAN_REPLY)) expect(sheet).toContain(r);
    expect(mapping.map((m) => m.auditId)).toEqual(["A1", "A2", "A3", "A4"]);
    expect(new Set(mapping.map((m) => m.itemId))).toEqual(new Set(KEY.map((k) => k.itemId)));
    expect(unfilledVerdicts(sheet)).toBe(4);
  });

  it("orders entries by hash, not by item ID, so an audit number does not give away the item", () => {
    expect(mapping.map((m) => m.itemId)).toEqual(sampleByHash(KEY, (k) => `audit:${k.itemId}`, KEY.length).map((k) => k.itemId));
    expect(mapping.map((m) => m.itemId)).not.toEqual(KEY.map((k) => k.itemId));
  });

  it("says nothing about kind, type, criterion, scenario or item ID, and holds no planted reply", () => {
    for (const k of KEY) {
      for (const leak of [k.itemId, k.defectType, k.criterion, k.scenario].filter((x): x is string => !!x)) expect(sheet).not.toContain(leak);
    }
    for (const word of ["defect", "hard pass", "critical", "planted"]) expect(sheet.toLowerCase()).not.toContain(word);
    for (const p of Object.values(PLANTED)) expect(sheet).not.toContain(p);
  });
});

describe("unfilledVerdicts", () => {
  it("counts blank verdict lines only", () => {
    expect(unfilledVerdicts("Verdict (x): \nVerdict (x): all pass\nVerdict (x):")).toBe(2);
  });
});

describe("buildReport", () => {
  const { mapping } = auditSheet(rows(INPUT));
  const report = buildReport(INPUT, mapping);

  it("has every section and marks misses", () => {
    for (const h of ["## 1.", "## 2. Two-fact", "### Attribution", "## 3. Every item", "## 4. Day-15", "## 5.", "## 6.", "## 7.", "## 8.", "## 9.", "## Audit sheet key"]) expect(report).toContain(h);
    expect(report).toMatch(/\| pilot-1 \|.*\| fail c2 \| 3\/3 \| \*\*MISS\*\* pass \| 1\/3 \|/);
    expect(report).toContain("| Defects failed on the planted criterion | 2/2 (100%) | 1/2 (50%) |");
  });

  it("lists the day-15 item, the review items and the rejected plant", () => {
    expect(report).toMatch(/## 4\. Day-15[\s\S]*### pilot-3: hard pass[\s\S]*## 5\./);
    expect(report).toContain("2 items where a judge's majority differs");
    expect(report).toContain("slot 5 (refund_or_exception_outside_policy, failed): 7 regions, 20 added, 18 removed");
  });
});
