import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Adjudication, CRITERIA, CRITICAL_CRITERIA, Item, Judgment, KeyEntry, Label, LabelChange, Run, SCENARIOS, Split, Topic } from "./schema";

const rubric = JSON.parse(readFileSync(new URL("../spec/rubric.json", import.meta.url), "utf8"));
const plan = JSON.parse(readFileSync(new URL("../spec/defect-plan.json", import.meta.url), "utf8"));

// ---------- the schema agrees with the spec ----------

describe("schema matches spec", () => {
  it("criterion IDs match rubric.json, in order", () => {
    expect(rubric.criteria.map((c: { id: string }) => c.id)).toEqual([...CRITERIA]);
  });

  it("critical criteria match the severityConvention", () => {
    expect(rubric.severityConvention).toContain("c2 and c4 failures are critical");
    expect([...CRITICAL_CRITERIA]).toEqual(["c2_no_unauthorized_commitments", "c4_account_safety"]);
  });

  it("every defect in the plan targets a known criterion and its severity follows the convention", () => {
    for (const d of plan.defects) {
      expect(CRITERIA).toContain(d.criterion);
      const expected = CRITICAL_CRITERIA.includes(d.criterion)
        ? "critical"
        : d.criterion === "c5_tone_clarity"
          ? "minor"
          : "major";
      expect(d.severity).toBe(expected);
    }
    for (const a of plan.ambiguous) expect(CRITERIA).toContain(a.probes);
  });

  it("topics match the plan's topicMix", () => {
    expect(Object.keys(plan.topicMix).sort()).toEqual([...Topic.options].sort());
  });

  it("scenario IDs match the plan's scenarios table, in order", () => {
    expect(plan.scenarios.map((s: { id: string }) => s.id)).toEqual([...SCENARIOS]);
  });
});

describe("Split", () => {
  it("has dev, holdout and pilot, and nothing else", () => {
    expect([...Split.options]).toEqual(["dev", "holdout", "pilot"]);
    expect(Item.safeParse({ ...item, split: "pilot" }).success).toBe(true);
    expect(Item.safeParse({ ...item, split: "test" }).success).toBe(false);
  });
});

// ---------- record schemas ----------

const allPass = Object.fromEntries(CRITERIA.map((c) => [c, "pass"]));
const failC2 = { ...allPass, c2_no_unauthorized_commitments: "fail" };

const item = {
  id: "item-001",
  split: "dev",
  topic: "returns_refunds",
  context: {
    today: "2026-03-10",
    order: {
      orderDate: "2026-02-01",
      deliveredDate: "2026-02-05",
      total: 42.5,
      items: [{ name: "Linen throw", price: 42.5, currentPrice: 42.5, clearance: false }],
      shipping: "standard",
      shipTo: "street",
      lastTrackingUpdate: "2026-02-05",
      trackingStatus: "delivered",
    },
    confirmed: "both",
  },
  customerMessage: "Can I return my throw?",
  reply: "Yes, you can return it within 30 days of delivery.",
};

describe("Item", () => {
  it("accepts a well-formed item, and one with no order", () => {
    expect(Item.safeParse(item).success).toBe(true);
    expect(Item.safeParse({ ...item, context: { ...item.context, order: null } }).success).toBe(true);
  });

  it("rejects any extra field, so defect info cannot ride along", () => {
    expect(Item.safeParse({ ...item, defectType: "x" }).success).toBe(false);
    expect(Item.safeParse({ ...item, context: { ...item.context, planted: true } }).success).toBe(false);
  });

  it("rejects non-ISO dates", () => {
    expect(Item.safeParse({ ...item, context: { ...item.context, today: "March 10" } }).success).toBe(false);
  });

  /** The test item with its order's items and total replaced. */
  function withOrder(items: { name: string; price: number; currentPrice: number; clearance: boolean }[], total: number) {
    return { ...item, context: { ...item.context, order: { ...item.context.order, items, total } } };
  }
  const line = (price: number, currentPrice = price) => ({ name: "Thing", price, currentPrice, clearance: false });

  it("requires currentPrice on every order item", () => {
    const { currentPrice: _, ...noCurrent } = line(42.5);
    expect(Item.safeParse(withOrder([noCurrent as ReturnType<typeof line>], 42.5)).success).toBe(false);
  });

  it("accepts a currentPrice below price (a price drop)", () => {
    expect(Item.safeParse(withOrder([line(42.5, 35)], 42.5)).success).toBe(true);
  });

  it("total must equal the sum of item prices (merchandise subtotal)", () => {
    expect(Item.safeParse(withOrder([line(40), line(22)], 62)).success).toBe(true);
    expect(Item.safeParse(withOrder([line(40), line(22)], 68.95)).success).toBe(false); // includes $6.95 shipping
    expect(Item.safeParse(withOrder([line(40), line(22)], 61.99)).success).toBe(false); // off by one cent
  });

  it("compares in whole cents, so floating-point sums don't fail falsely", () => {
    expect(10.1 + 20.2).not.toBe(30.3); // 30.299999999999997
    expect(Item.safeParse(withOrder([line(10.1), line(20.2)], 30.3)).success).toBe(true);
  });

  it("prices and totals must be whole cents", () => {
    // 19.99 * 100 and 0.07 * 100 are not exact in floating point, but are whole cents.
    expect(Item.safeParse(withOrder([line(19.99), line(0.07)], 20.06)).success).toBe(true);
    expect(Item.safeParse(withOrder([line(20)], 20)).success).toBe(true);
    expect(Item.safeParse(withOrder([line(19.999)], 19.999)).success).toBe(false); // price
    expect(Item.safeParse(withOrder([line(20, 19.999)], 20)).success).toBe(false); // currentPrice
    expect(Item.safeParse(withOrder([line(20), line(0.001)], 20.001)).success).toBe(false); // total too
    // A sub-cent total alone: the sum check rounds it to 2000 cents and would pass it.
    expect(Item.safeParse(withOrder([line(20)], 20.001)).success).toBe(false);
  });

  it("the total uses price, not currentPrice", () => {
    expect(Item.safeParse(withOrder([line(50, 40)], 40)).success).toBe(false);
  });
});

describe("Label and Adjudication", () => {
  const label = { itemId: "item-001", results: failC2, severity: "critical", tags: [], note: "" };

  it("accepts a fail with severity and an all-pass with null severity", () => {
    expect(Label.safeParse(label).success).toBe(true);
    expect(Label.safeParse({ ...label, results: allPass, severity: null }).success).toBe(true);
  });

  it("requires all five criteria", () => {
    const { c5_tone_clarity: _, ...four } = allPass;
    expect(Label.safeParse({ ...label, results: four, severity: null }).success).toBe(false);
  });

  it("severity is null exactly when every criterion passes", () => {
    expect(Label.safeParse({ ...label, severity: null }).success).toBe(false);
    expect(Label.safeParse({ ...label, results: allPass }).success).toBe(false);
  });

  it("adjudication applies the same severity rule", () => {
    const adj = { itemId: "item-001", outcome: "labeler_missed", finalResults: failC2, finalSeverity: null, note: "" };
    expect(Adjudication.safeParse(adj).success).toBe(false);
    expect(Adjudication.safeParse({ ...adj, finalSeverity: "critical" }).success).toBe(true);
  });
});

describe("LabelChange", () => {
  const change = {
    itemId: "dev-001",
    results: failC2,
    severity: "critical",
    reason: "missed the window on first read",
    afterJudgeOutput: false,
    createdAt: "2026-11-29T12:00:00Z",
  };

  it("accepts a valid change", () => {
    expect(LabelChange.safeParse(change).success).toBe(true);
    expect(LabelChange.safeParse({ ...change, results: allPass, severity: null, afterJudgeOutput: true }).success).toBe(true);
  });

  it("applies the severity rule", () => {
    expect(LabelChange.safeParse({ ...change, severity: null }).success).toBe(false);
    expect(LabelChange.safeParse({ ...change, results: allPass }).success).toBe(false);
  });

  it("requires a non-blank reason, a boolean afterJudgeOutput and a datetime", () => {
    expect(LabelChange.safeParse({ ...change, reason: "  " }).success).toBe(false);
    const { afterJudgeOutput: _, ...noFlag } = change;
    expect(LabelChange.safeParse(noFlag).success).toBe(false);
    expect(LabelChange.safeParse({ ...change, afterJudgeOutput: "false" }).success).toBe(false);
    expect(LabelChange.safeParse({ ...change, createdAt: "2026-11-29" }).success).toBe(false);
  });

  it("rejects extra fields and missing criteria", () => {
    expect(LabelChange.safeParse({ ...change, split: "dev" }).success).toBe(false);
    const { c5_tone_clarity: _, ...four } = allPass;
    expect(LabelChange.safeParse({ ...change, results: four, severity: null }).success).toBe(false);
  });
});

describe("KeyEntry", () => {
  const defect = {
    itemId: "item-001",
    kind: "defect",
    defectType: "some_type",
    criterion: "c2_no_unauthorized_commitments",
    severity: "critical",
    difficulty: "inference",
    hardPass: false,
    scenario: "price_drop",
    trapValues: ["today is more than 14 days after orderDate"],
    seedHash: "0123456789abcdef",
  };
  const clean = { ...defect, kind: "clean", defectType: null, criterion: null, severity: null, difficulty: null };

  it("accepts defect, clean, hard-pass and ambiguous entries", () => {
    expect(KeyEntry.safeParse(defect).success).toBe(true);
    expect(KeyEntry.safeParse(clean).success).toBe(true);
    expect(KeyEntry.safeParse({ ...clean, defectType: "hp_type", hardPass: true }).success).toBe(true);
    expect(KeyEntry.safeParse({ ...defect, kind: "ambiguous", severity: null, difficulty: null }).success).toBe(true);
    expect(KeyEntry.safeParse({ ...defect, difficulty: "two_fact" }).success).toBe(true);
    expect(KeyEntry.safeParse({ ...defect, difficulty: "two-fact" }).success).toBe(false);
  });

  it("rejects inconsistent entries", () => {
    expect(KeyEntry.safeParse({ ...defect, criterion: null }).success).toBe(false);
    expect(KeyEntry.safeParse({ ...clean, severity: "minor" }).success).toBe(false);
    expect(KeyEntry.safeParse({ ...clean, hardPass: true }).success).toBe(false);
    expect(KeyEntry.safeParse({ ...defect, hardPass: true }).success).toBe(false);
  });

  it("requires a known scenario", () => {
    const { scenario: _, ...noScenario } = defect;
    expect(KeyEntry.safeParse(noScenario).success).toBe(false);
    expect(KeyEntry.safeParse({ ...defect, scenario: "price_drop_or_promo" }).success).toBe(false); // split in v2.3
  });

  it("trapValues may be empty but must not repeat a value", () => {
    expect(KeyEntry.safeParse({ ...clean, trapValues: [] }).success).toBe(true);
    expect(KeyEntry.safeParse({ ...defect, trapValues: ["a", "a"] }).success).toBe(false);
    const { trapValues: _, ...noTraps } = defect;
    expect(KeyEntry.safeParse(noTraps).success).toBe(false);
  });

  it("seedHash is 16 lowercase hex characters", () => {
    expect(KeyEntry.safeParse({ ...defect, seedHash: "0123456789ABCDEF" }).success).toBe(false);
    expect(KeyEntry.safeParse({ ...defect, seedHash: "0123456789abcde" }).success).toBe(false);
    const { seedHash: _, ...noHash } = defect;
    expect(KeyEntry.safeParse(noHash).success).toBe(false);
  });

  it("error messages never contain field values", () => {
    const r = KeyEntry.safeParse({ ...defect, defectType: "secret_type_name", criterion: null });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error!.issues.map((i) => i.message))).not.toContain("secret_type_name");
    const r2 = KeyEntry.safeParse({ ...defect, trapValues: ["secret_trap", "secret_trap"], seedHash: "SECRETHASH" });
    expect(r2.success).toBe(false);
    const messages = JSON.stringify(r2.error!.issues.map((i) => i.message));
    expect(messages).not.toContain("secret_trap");
    expect(messages).not.toContain("SECRETHASH");
  });
});

describe("Judgment", () => {
  const base = { runId: "r1", runNumber: 1, itemId: "item-001" };
  const evidence = { c2_no_unauthorized_commitments: { quote: "I've approved your return", source: "reply" } };

  it("accepts an ok judgment with one quote per fail", () => {
    expect(Judgment.safeParse({ ...base, status: "ok", results: failC2, severity: "critical", evidence }).success).toBe(
      true,
    );
  });

  it("rejects a fail without a quote, or a quote on a pass", () => {
    const noQuote = { ...base, status: "ok", results: failC2, severity: "critical", evidence: {} };
    const extraQuote = { ...base, status: "ok", results: allPass, severity: null, evidence };
    expect(Judgment.safeParse(noQuote).success).toBe(false);
    expect(Judgment.safeParse(extraQuote).success).toBe(false);
  });

  it("an error judgment carries no votes and a reason", () => {
    const e = { ...base, status: "error", results: {}, severity: null, evidence: {}, errorReason: "no valid quote" };
    expect(Judgment.safeParse(e).success).toBe(true);
    expect(Judgment.safeParse({ ...e, results: allPass }).success).toBe(false);
    expect(Judgment.safeParse({ ...e, errorReason: undefined }).success).toBe(false);
  });

  it("runNumber is 1, 2 or 3", () => {
    const e = { ...base, status: "error", results: {}, severity: null, evidence: {}, errorReason: "x" };
    expect(Judgment.safeParse({ ...e, runNumber: 4 }).success).toBe(false);
  });
});

describe("Run", () => {
  it("accepts a per-call-set meta record", () => {
    const run = {
      runId: "r1",
      model: "placeholder",
      rubricVersion: "2.1",
      promptVersion: "v1",
      runNumber: 2,
      split: "dev",
      settings: { temperature: 1 },
      inputTokens: 1000,
      outputTokens: 200,
      costUsd: 0.01,
      createdAt: "2026-11-10T12:00:00Z",
    };
    expect(Run.safeParse(run).success).toBe(true);
    expect(Run.safeParse({ ...run, inputTokens: -1 }).success).toBe(false);
  });
});
