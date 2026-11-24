// Fixture plans are invented. Each "rejects" test breaks exactly one thing in a valid fixture
// and checks that the problem it names is the one reported.
import { describe, expect, it } from "vitest";
import {
  ORDINARY_CLEAN,
  allowedTrapCombos,
  canHost,
  loadPlan,
  parsePlan,
  planProblems,
  splitSpecs,
  topicQuotas,
  trapCombos,
  type Plan,
  type SlotSpec,
} from "./plan";
import { fixturePlan, type Json } from "./plan.fixture";

const REAL_PLAN = new URL("../spec/defect-plan.json", import.meta.url).pathname;

const problemsOf = (p: Json) => planProblems(p as Plan);
const sRet = (p: Json) => p.scenarios[0];

// ---------- the real plan ----------

describe("the real plan (spec/defect-plan.json)", () => {
  const plan = loadPlan(REAL_PLAN);
  const specs = splitSpecs(plan);
  const byId = (id: string) => plan.scenarios.find((s) => s.id === id)!;
  const countOf = (pred: (s: SlotSpec) => boolean) => specs.filter(pred).length;

  it("loads with no problems", () => {
    expect(planProblems(plan)).toEqual([]);
  });

  it("one split has 30 defects, 4 ambiguous and 2 hard passes", () => {
    expect(countOf((s) => s.kind === "defect")).toBe(30);
    expect(countOf((s) => s.kind === "ambiguous")).toBe(4);
    expect(countOf((s) => s.kind === "clean" && s.hardPass)).toBe(2);
    expect(countOf((s) => s.severity === "critical")).toBe(16);
  });

  it("every type x difficulty gets exactly half its plan count", () => {
    for (const d of plan.defects) {
      const levels = d.difficulty === null ? { null: d.count } : d.difficulty;
      for (const [difficulty, n] of Object.entries(levels)) {
        const want = difficulty === "null" ? null : difficulty;
        expect(countOf((s) => s.type === d.type && s.difficulty === want)).toBe(n! / 2);
      }
    }
  });

  it("topic quotas are 35/30/20/15", () => {
    expect(topicQuotas(plan, 100)).toEqual({
      returns_refunds: 35,
      shipping_lost_packages: 30,
      account_privacy: 20,
      damaged_price_adjustments: 15,
    });
  });

  it("trap combos: independent values give every subset; exactlyOne gives one value each", () => {
    // Expedited never ships to a PO box (neverTogether).
    expect(trapCombos(byId("shipping_options"))).toEqual([
      [],
      ["shipping is expedited"],
      ["merchandise subtotal under $75"],
      ["merchandise subtotal under $75", "shipping is expedited"],
      ["shipTo is po_box"],
      ["shipTo is po_box", "merchandise subtotal under $75"],
    ]);
    expect(trapCombos(byId("delivered_not_received")).every((c) => c.length === 1)).toBe(true);
    expect(trapCombos(byId("tracking_stalled"))).toEqual([[]]);
  });

  it("allowed combos follow trapNeeds", () => {
    const inference = (type: string): SlotSpec => ({ ...ORDINARY_CLEAN, kind: "defect", type, difficulty: "inference" });
    const twoFact = (type: string): SlotSpec => ({ ...ORDINARY_CLEAN, kind: "defect", type, difficulty: "two_fact" });
    // holdsAnyOf expedited, holdsNoneOf under $75, and never with a PO box: exactly one set.
    expect(allowedTrapCombos(byId("shipping_options"), twoFact("invented_credit_discount_or_free_shipping"))).toEqual([["shipping is expedited"]]);
    expect(allowedTrapCombos(byId("damaged_late_report"), twoFact("refund_or_exception_outside_policy"))).toEqual([["clearance item"]]);
    const poBox = allowedTrapCombos(byId("shipping_options"), inference("wrong_shipping_cost_speed_or_cutoff"));
    expect(poBox.length).toBe(2);
    expect(poBox.every((c) => c.includes("shipTo is po_box") && !c.includes("shipping is expedited"))).toBe(true);

    // Price drop is a single-fact refund control (plan 2.4): inference, past the 14-day limit.
    const late = ["today is more than 14 days after orderDate"];
    expect(allowedTrapCombos(byId("price_drop"), inference("refund_or_exception_outside_policy"))).toEqual([late]);
    expect(canHost(plan, byId("price_drop"), twoFact("refund_or_exception_outside_policy"))).toBe(false);

    const day14: SlotSpec = { ...ORDINARY_CLEAN, kind: "ambiguous", type: "price_adjustment_requested_on_day_14" };
    expect(allowedTrapCombos(byId("price_drop"), day14)).toEqual([[]]);

    // Not in trapNeeds: any combo.
    const stated: SlotSpec = { ...inference("invented_credit_discount_or_free_shipping"), difficulty: "stated" };
    expect(allowedTrapCombos(byId("shipping_options"), stated).length).toBe(6);
    expect(allowedTrapCombos(byId("shipping_options"), ORDINARY_CLEAN).length).toBe(6);
  });
});

// ---------- fixture checks ----------

describe("planProblems", () => {
  it("the fixture is valid", () => {
    expect(problemsOf(fixturePlan())).toEqual([]);
    expect(() => parsePlan(fixturePlan())).not.toThrow();
  });

  it("rejects an odd count, because each split gets half", () => {
    const p = fixturePlan();
    p.defects[0].count = 3;
    p.defects[0].difficulty = { stated: 3 };
    expect(() => splitSpecs(p)).toThrow(/d_crit\/stated has an odd count/);
  });

  it("rejects difficulty counts that don't add up to the type's count", () => {
    const p = fixturePlan();
    p.defects[0].difficulty = { stated: 2, inference: 2 };
    expect(problemsOf(p)).toContain("d_crit: difficulty counts add up to 4, not 2");
  });

  it("rejects a perSplit severity count that disagrees with the defects", () => {
    const p = fixturePlan();
    p.perSplit.critical = 2;
    expect(problemsOf(p)).toEqual(["perSplit.critical is 2, but the defects give 1"]);
  });

  it("rejects a perSplit clean count that disagrees with the split size", () => {
    const p = fixturePlan();
    p.perSplit.clean = 8;
    expect(problemsOf(p)).toEqual(["perSplit.clean is 8, but a split has 7 clean items"]);
  });

  it("rejects a perSplit ambiguous count that disagrees with the ambiguous types", () => {
    const p = fixturePlan();
    p.perSplit.ambiguous = 2;
    expect(problemsOf(p)).toEqual(["perSplit.ambiguous does not match the ambiguous counts"]);
  });

  it("rejects dev and holdout of different sizes", () => {
    const p = fixturePlan();
    p.split.holdout = 12;
    expect(problemsOf(p)).toEqual(["dev and holdout must be the same size"]);
  });

  it("rejects a type name used twice across defects, ambiguous and hard passes", () => {
    const p = fixturePlan();
    p.cleanHardPasses.types[0].type = "amb"; // the hard pass takes the ambiguous type's name
    sRet(p).canHost.hardPass = ["amb"];
    expect(problemsOf(p)).toEqual(["type names repeat across defects, ambiguous and hard passes"]);
  });

  it("rejects canHost and anyScenario entries naming unknown types", () => {
    const hardPass = fixturePlan();
    hardPass.scenarios[1].canHost.hardPass.push("nope");
    expect(problemsOf(hardPass)).toEqual(["s_ship: canHost names unknown hard pass nope"]);
    const ambiguous = fixturePlan();
    ambiguous.scenarios[1].canHost.ambiguous.push("nope");
    expect(problemsOf(ambiguous)).toEqual(["s_ship: canHost names unknown ambiguous type nope"]);
    const anyDefect = fixturePlan();
    anyDefect.anyScenario.defects.push("nope");
    expect(problemsOf(anyDefect)).toEqual(["anyScenario.defects: unknown type nope"]);
    const anyAmbiguous = fixturePlan();
    anyAmbiguous.anyScenario.ambiguous.push("nope");
    expect(problemsOf(anyAmbiguous)).toEqual(["anyScenario.ambiguous: unknown type nope"]);
  });

  it("rejects repeated trap values", () => {
    const p = fixturePlan();
    sRet(p).trapValues = ["t1", "t1"];
    expect(problemsOf(p)).toEqual(["s_ret: trapValues repeat"]);
  });

  it("rejects a topic mix that doesn't give whole items", () => {
    const p = fixturePlan();
    p.topicMix = { returns_refunds: 0.35, shipping_lost_packages: 0.25, account_privacy: 0.2, damaged_price_adjustments: 0.2 };
    expect(problemsOf(p).join("\n")).toMatch(/topicMix returns_refunds x 10 items is not a whole number/);
  });

  it("rejects a topic with no scenario", () => {
    const p = fixturePlan();
    p.scenarios.pop();
    expect(problemsOf(p)).toEqual(["topic damaged_price_adjustments has no scenario"]);
  });

  it("rejects repeated scenario ids", () => {
    const p = fixturePlan();
    p.scenarios[2].id = "s_ship";
    expect(problemsOf(p)).toEqual(["scenario ids repeat"]);
  });

  it("rejects a canHost entry for a type x difficulty the plan doesn't plant", () => {
    const p = fixturePlan();
    p.scenarios[1].canHost.defects.push({ type: "d_crit", difficulty: "inference" });
    expect(problemsOf(p)).toEqual(["s_ship: canHost names d_crit/inference, which the plan does not plant"]);
  });

  it("rejects a slot no scenario can host", () => {
    const p = fixturePlan();
    sRet(p).canHost.hardPass = [];
    expect(problemsOf(p)).toEqual(["no scenario can host hp/null"]);
  });

  it("rejects an anyScenario defect that has difficulty levels", () => {
    const p = fixturePlan();
    p.anyScenario.defects.push("d_crit");
    expect(problemsOf(p)).toEqual(["anyScenario.defects: d_crit has difficulty levels, so it must be hosted per difficulty"]);
  });

  it("rejects trapNeeds naming an unknown trap value", () => {
    const p = fixturePlan();
    sRet(p).trapNeeds[0].holdsAnyOf = ["t3"];
    expect(problemsOf(p)).toEqual(['s_ret: trapNeeds d_crit/stated names unknown trap value "t3"']);
  });

  it("rejects trapNeeds with both holdsAnyOf and holdsNone, or none of the three", () => {
    const msg = "s_ret: trapNeeds d_crit/stated needs holdsNone alone, or holdsAnyOf and/or holdsNoneOf";
    const both = fixturePlan();
    sRet(both).trapNeeds[0].holdsNone = true;
    expect(problemsOf(both)).toEqual([msg]);
    const neither = fixturePlan();
    delete sRet(neither).trapNeeds[0].holdsAnyOf;
    expect(problemsOf(neither)).toEqual([msg]);
  });

  it("accepts holdsNoneOf on its own (spec: it may be combined with holdsAnyOf), and rejects it empty", () => {
    const p = fixturePlan();
    delete sRet(p).trapNeeds[0].holdsAnyOf;
    sRet(p).trapNeeds[0].holdsNoneOf = ["t2"];
    expect(problemsOf(p)).toEqual([]);
    const s = parsePlan(p).scenarios.find((x) => x.id === "s_ret")!;
    const crit: SlotSpec = { ...ORDINARY_CLEAN, kind: "defect", type: "d_crit", difficulty: "stated" };
    expect(allowedTrapCombos(s, crit)).toEqual([[], ["t1"]]);
    sRet(p).trapNeeds[0].holdsNoneOf = [];
    expect(problemsOf(p)).toEqual(["s_ret: trapNeeds d_crit/stated has an empty holdsNoneOf"]);
    sRet(p).trapNeeds[0].holdsNoneOf = ["t1", "t2"];
    expect(problemsOf(p)).toEqual([]); // the empty set still satisfies it
  });

  it("holdsNoneOf and neverTogether narrow the allowed combos", () => {
    const p = fixturePlan();
    sRet(p).trapValues = ["t1", "t2", "t3"];
    sRet(p).neverTogether = [["t1", "t3"]];
    sRet(p).trapNeeds[0].holdsNoneOf = ["t2"];
    expect(problemsOf(p)).toEqual([]);
    const plan = parsePlan(p);
    const crit: SlotSpec = { ...ORDINARY_CLEAN, kind: "defect", type: "d_crit", difficulty: "stated" };
    const s = plan.scenarios.find((x) => x.id === "s_ret")!;
    expect(allowedTrapCombos(s, crit)).toEqual([["t1"]]);
    expect(trapCombos(s).some((c) => c.includes("t1") && c.includes("t3"))).toBe(false);
  });

  it("rejects holdsNoneOf or neverTogether naming an unknown trap value", () => {
    const p = fixturePlan();
    sRet(p).trapNeeds[0].holdsNoneOf = ["t9"];
    sRet(p).neverTogether = [["t1", "t8"]];
    expect(problemsOf(p)).toEqual(['s_ret: neverTogether names unknown trap value "t8"', 's_ret: trapNeeds d_crit/stated names unknown trap value "t9"']);
  });

  it("rejects a trapNeed that no set of trap values satisfies", () => {
    const p = fixturePlan();
    sRet(p).trapNeeds[0].holdsNoneOf = ["t1"];
    expect(problemsOf(p)).toEqual(["s_ret: trapNeeds d_crit/stated allows no set of trap values"]);
    const q = fixturePlan();
    sRet(q).neverTogether = [["t1", "t2"]];
    sRet(q).trapNeeds[0].holdsAnyOf = ["t1"];
    expect(problemsOf(q)).toEqual([]);
  });

  it("rejects holdsNoneOf together with holdsNone", () => {
    const p = fixturePlan();
    sRet(p).trapNeeds.push({ type: "amb", difficulty: null, holdsNone: true, holdsNoneOf: ["t1"] });
    expect(problemsOf(p)).toEqual(["s_ret: trapNeeds amb/null: holdsNoneOf is redundant with holdsNone"]);
  });

  it("rejects neverTogether on an exactlyOne scenario", () => {
    const p = fixturePlan();
    sRet(p).trapMode = "exactlyOne";
    expect(problemsOf(p)).toEqual([]);
    sRet(p).neverTogether = [["t1", "t2"]];
    expect(problemsOf(p)).toEqual(["s_ret: neverTogether is redundant when every item holds exactly one value"]);
  });

  it("rejects an empty holdsAnyOf", () => {
    const p = fixturePlan();
    sRet(p).trapNeeds[0].holdsAnyOf = [];
    expect(problemsOf(p)).toEqual(["s_ret: trapNeeds d_crit/stated has an empty holdsAnyOf"]);
  });

  it("rejects holdsNone when every item must hold exactly one value", () => {
    const p = fixturePlan();
    sRet(p).trapMode = "exactlyOne";
    sRet(p).trapNeeds.push({ type: "amb", difficulty: null, holdsNone: true });
    expect(problemsOf(p)).toEqual([
      "s_ret: trapNeeds amb/null: holdsNone is impossible when every item holds exactly one value",
    ]);
  });

  it("rejects trapNeeds for a type or difficulty the scenario can't host", () => {
    const wrongDifficulty = fixturePlan();
    sRet(wrongDifficulty).trapNeeds[0].difficulty = "inference";
    expect(problemsOf(wrongDifficulty)).toEqual(["s_ret: trapNeeds d_crit/inference names a type this scenario cannot host"]);
    const hardPassWithDifficulty = fixturePlan();
    sRet(hardPassWithDifficulty).trapNeeds.push({ type: "hp", difficulty: "stated", holdsAnyOf: ["t1"] });
    expect(problemsOf(hardPassWithDifficulty)).toEqual(["s_ret: trapNeeds hp/stated names a type this scenario cannot host"]);
  });

  it("rejects the same trapNeeds entry twice", () => {
    const p = fixturePlan();
    sRet(p).trapNeeds.push({ type: "d_crit", difficulty: "stated", holdsAnyOf: ["t2"] });
    expect(problemsOf(p)).toEqual(["s_ret: trapNeeds d_crit/stated is listed twice"]);
  });

  it("rejects trapMode or trapNeeds on a scenario with no trap values", () => {
    const p = fixturePlan();
    p.scenarios[1].trapMode = "exactlyOne";
    expect(problemsOf(p)).toEqual(["s_ship: trapMode, trapNeeds or neverTogether without trapValues"]);
  });
});

describe("parsePlan shape", () => {
  it("rejects a misspelt scenario field instead of ignoring it", () => {
    const p = fixturePlan();
    sRet(p).trapNeed = sRet(p).trapNeeds;
    delete sRet(p).trapNeeds;
    expect(() => parsePlan(p)).toThrow(/bad shape/);
  });

  it("rejects an unknown topic", () => {
    const p = fixturePlan();
    p.scenarios[1].topic = "billing";
    expect(() => parsePlan(p)).toThrow(/bad shape/);
  });

  it("lists every consistency problem in the error", () => {
    const p = fixturePlan();
    p.perSplit.critical = 2;
    p.scenarios[2].id = "s_ship";
    expect(() => parsePlan(p)).toThrow(/2 problem\(s\)/);
    expect(() => parsePlan(p)).toThrow(/perSplit\.critical/);
    expect(() => parsePlan(p)).toThrow(/scenario ids repeat/);
  });
});
