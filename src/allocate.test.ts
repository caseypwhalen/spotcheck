// Seeds are invented test values; none is the real seed. Allocations made here are thrown away.
import { describe, expect, it } from "vitest";
import {
  allocatePilot,
  allocateSplit,
  checkMatchesPlan,
  checkScenarioRules,
  drawOnce,
  mainExpectation,
  pilotExpectation,
  pilotSpecs,
  toKeyEntry,
  type Slot,
} from "./allocate";
import { MAX_ALLOCATION_TRIES, PILOT_PLAN } from "./config";
import { ORDINARY_CLEAN, loadPlan, parsePlan, splitSpecs, topicQuotas } from "./plan";
import { fixturePlan } from "./plan.fixture";
import { createRng, seedHash } from "./rng";
import { KeyEntry } from "./schema";

const REAL = loadPlan(new URL("../spec/defect-plan.json", import.meta.url).pathname);
const TEST_SEED = "test-seed-not-the-real-one-0000000000";
const HASH = seedHash(TEST_SEED);

// ---------- checkScenarioRules, on hand-built slots in the fixture plan ----------

describe("checkScenarioRules", () => {
  const plan = parsePlan(fixturePlan()); // s_ret has trap values t1, t2; s_ship, s_acct, s_dmg have none

  const make = (scenario: string, kind: Slot["kind"], trapValues: string[] = [], extra: Partial<Slot> = {}): Slot => ({
    ...ORDINARY_CLEAN,
    kind,
    type: kind === "clean" ? null : "x",
    difficulty: kind === "defect" ? "stated" : null,
    scenario,
    topic: "returns_refunds", // not read by the rules
    trapValues,
    twoPart: false,
    ...extra,
  });
  const clean = (sc: string, traps: string[] = []) => make(sc, "clean", traps);
  const defect = (sc: string, traps: string[] = [], difficulty: Slot["difficulty"] = "stated") =>
    make(sc, "defect", traps, { difficulty });

  /** Passes every rule, with no slack in s_ret: t1 has 1 clean vs 1 defect. */
  const base = (): Slot[] => [
    clean("s_ret"),
    clean("s_ret", ["t1"]),
    defect("s_ret", ["t1"]),
    ...["s_ship", "s_acct", "s_dmg"].flatMap((sc) => [clean(sc), defect(sc, [], null)]),
  ];
  /** Drops the first slot of this kind in this scenario. */
  const without = (slots: Slot[], scenario: string, kind: Slot["kind"]) => {
    const i = slots.findIndex((s) => s.scenario === scenario && s.kind === kind);
    return slots.filter((_, j) => j !== i);
  };

  it("the base allocation passes", () => {
    expect(checkScenarioRules(plan, base())).toEqual([]);
  });

  it("a scenario with no clean item fails", () => {
    expect(checkScenarioRules(plan, without(base(), "s_ship", "clean"))).toEqual([{ rule: "no_clean_item", scenario: "s_ship" }]);
  });

  it("a scenario with no defect item fails", () => {
    expect(checkScenarioRules(plan, without(base(), "s_ship", "defect"))).toEqual([{ rule: "no_defect_item", scenario: "s_ship" }]);
  });

  it("an ambiguous item counts as neither clean nor defect", () => {
    const noDefect = [...without(base(), "s_ship", "defect"), make("s_ship", "ambiguous")];
    expect(checkScenarioRules(plan, noDefect)).toEqual([{ rule: "no_defect_item", scenario: "s_ship" }]);
    const noClean = [...without(base(), "s_ship", "clean"), make("s_ship", "ambiguous")];
    expect(checkScenarioRules(plan, noClean)).toEqual([{ rule: "no_clean_item", scenario: "s_ship" }]);
  });

  it("a hard pass counts as clean", () => {
    const slots = [...without(base(), "s_ship", "clean"), make("s_ship", "clean", [], { type: "hp", hardPass: true })];
    expect(checkScenarioRules(plan, slots)).toEqual([]);
  });

  it("inference defects may equal clean items, not exceed them", () => {
    const equal = [...base(), defect("s_dmg", [], "inference")]; // s_dmg: 1 clean, 1 inference (+1 null)
    expect(checkScenarioRules(plan, equal)).toEqual([]);
    const over = [...equal, defect("s_dmg", [], "inference")];
    expect(checkScenarioRules(plan, over)).toEqual([{ rule: "inference_defects_over_clean", scenario: "s_dmg" }]);
  });

  it("two_fact defects count toward the inference rule too", () => {
    const equal = [...base(), defect("s_dmg", [], "two_fact")];
    expect(checkScenarioRules(plan, equal)).toEqual([]);
    const over = [...equal, defect("s_dmg", [], "two_fact")];
    expect(checkScenarioRules(plan, over)).toEqual([{ rule: "inference_defects_over_clean", scenario: "s_dmg" }]);
  });

  it("stated defects don't count toward the inference rule", () => {
    const slots = [...base(), defect("s_dmg"), defect("s_dmg"), defect("s_dmg")];
    expect(checkScenarioRules(plan, slots)).toEqual([]);
  });

  it("a trap value on more defect items than clean items fails, whatever the difficulty", () => {
    const lostClean = base().filter((s) => !(s.kind === "clean" && s.trapValues.includes("t1"))); // stated defect
    expect(checkScenarioRules(plan, lostClean)).toEqual([
      { rule: "trap_value_defects_over_clean", scenario: "s_ret", value: "t1" },
    ]);
    const nullDifficulty = [...base(), defect("s_ret", ["t2"], null)];
    expect(checkScenarioRules(plan, nullDifficulty)).toEqual([
      { rule: "trap_value_defects_over_clean", scenario: "s_ret", value: "t2" },
    ]);
  });

  it("an item with two trap values counts under both", () => {
    const defectBoth = [...base(), defect("s_ret", ["t1", "t2"])];
    expect(checkScenarioRules(plan, defectBoth)).toEqual([
      { rule: "trap_value_defects_over_clean", scenario: "s_ret", value: "t1" },
      { rule: "trap_value_defects_over_clean", scenario: "s_ret", value: "t2" },
    ]);
    expect(checkScenarioRules(plan, [...defectBoth, clean("s_ret", ["t1", "t2"])])).toEqual([]);
  });

  it("items holding none of the trap values get the same count", () => {
    const noPlainClean = base().filter((s) => !(s.scenario === "s_ret" && s.kind === "clean" && s.trapValues.length === 0));
    const slots = [...noPlainClean, defect("s_ret")]; // s_ret: clean [t1], defect [t1], defect []
    expect(checkScenarioRules(plan, slots)).toEqual([{ rule: "no_trap_value_defects_over_clean", scenario: "s_ret" }]);
  });

  it("scenarios without trap values get no trap-value check", () => {
    // s_ship lists no trap values, so 2 stated defects vs 1 clean item is fine there.
    // The "holds none of the trap values" count would fail it if it applied.
    const slots = [...base(), defect("s_ship")];
    expect(checkScenarioRules(plan, slots)).toEqual([]);
  });
});

// ---------- allocating a main split from the real plan ----------

describe("allocateSplit (real plan)", () => {
  const dev = allocateSplit(REAL, createRng(TEST_SEED, "dev"), MAX_ALLOCATION_TRIES);

  it("passes the scenario rules and matches the plan", () => {
    expect(dev.tries).toBeGreaterThanOrEqual(1);
    expect(checkScenarioRules(REAL, dev.slots)).toEqual([]);
    expect(checkMatchesPlan(REAL, dev.slots, mainExpectation(REAL))).toEqual([]);
  });

  it("is reproducible: same seed and stream, same allocation and tries", () => {
    const again = allocateSplit(REAL, createRng(TEST_SEED, "dev"), MAX_ALLOCATION_TRIES);
    expect(again).toEqual(dev);
  });

  it("another stream gives another allocation that also passes", () => {
    const holdout = allocateSplit(REAL, createRng(TEST_SEED, "holdout"), MAX_ALLOCATION_TRIES);
    expect(holdout.slots).not.toEqual(dev.slots);
    expect(checkScenarioRules(REAL, holdout.slots)).toEqual([]);
    expect(checkMatchesPlan(REAL, holdout.slots, mainExpectation(REAL))).toEqual([]);
  });

  it("is shuffled: the planted slots don't all come first", () => {
    const planted = splitSpecs(REAL).length;
    expect(dev.slots.slice(0, planted).every((s) => s.type !== null)).toBe(false);
  });

  it("gives up after maxTries with a message that names no scenario or rule", () => {
    // In the fixture only 2 defects per split must cover 4 scenarios, so no draw can pass.
    const impossible = parsePlan(fixturePlan());
    let message = "";
    try {
      allocateSplit(impossible, createRng(TEST_SEED, "dev"), 50);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe("no allocation passed the scenario rules in 50 tries");
  });
});

describe("drawOnce", () => {
  it("returns null when the planted slots alone overfill a topic", () => {
    const p = fixturePlan();
    // returns_refunds gets 1 item, but d_crit, amb and hp can only go in s_ret (returns_refunds).
    p.topicMix = { returns_refunds: 0.1, shipping_lost_packages: 0.3, account_privacy: 0.3, damaged_price_adjustments: 0.3 };
    const plan = parsePlan(p);
    expect(drawOnce(plan, splitSpecs(plan), topicQuotas(plan, 10), 2, createRng(TEST_SEED, "dev"))).toBeNull();
  });

  it("throws when more items need a two-part message than the share allows", () => {
    const p = fixturePlan();
    p.defects[1].type = "answers_one_of_two_questions"; // 1 per split must be two-part
    p.anyScenario.defects = ["answers_one_of_two_questions"];
    const plan = parsePlan(p);
    expect(() => drawOnce(plan, splitSpecs(plan), null, 0, createRng(TEST_SEED, "dev"))).toThrow(
      /1 items need a two-part message, more than 0/,
    );
  });
});

// ---------- checkMatchesPlan catches a bad allocation ----------

describe("checkMatchesPlan", () => {
  const { slots } = allocateSplit(REAL, createRng(TEST_SEED, "dev"), MAX_ALLOCATION_TRIES);
  const expected = mainExpectation(REAL);
  const copy = () => slots.map((s) => ({ ...s, trapValues: [...s.trapValues] }));
  const NO_TRAPS = REAL.scenarios.filter((s) => !s.trapValues).map((s) => s.id);
  const ordinaryCleanIn = (xs: Slot[], topic: string) =>
    xs.find((s) => s.kind === "clean" && !s.hardPass && s.topic === topic && NO_TRAPS.includes(s.scenario))!;

  it("a slot in a scenario that can't host it", () => {
    const xs = copy();
    const shares = xs.find((s) => s.type === "shares_order_details_unverified")!;
    // Stay inside the slot's own topic, so only the host check can fail, whichever host the draw picked.
    const elsewhere = shares.topic === "account_privacy" ? "password_volunteered" : "tracking_stalled";
    Object.assign(shares, { scenario: elsewhere, trapValues: [] });
    expect(checkMatchesPlan(REAL, xs, expected)).toEqual([
      `${elsewhere} cannot host shares_order_details_unverified/${shares.difficulty}`,
    ]);
  });

  it("a slot in a scenario the plan doesn't have", () => {
    const xs = copy();
    xs.find((s) => s.type === null)!.scenario = "nope";
    expect(checkMatchesPlan(REAL, xs, expected)).toEqual(["unknown scenario nope"]);
  });

  it("a slot whose topic is not its scenario's", () => {
    const xs = copy();
    // Swap the topics of two ordinary clean slots, so the topic counts stay on quota.
    const a = ordinaryCleanIn(xs, "returns_refunds");
    const b = ordinaryCleanIn(xs, "account_privacy");
    [a.topic, b.topic] = [b.topic, a.topic];
    expect(checkMatchesPlan(REAL, xs, expected).sort()).toEqual(
      [
        `${a.scenario}: slot topic account_privacy is not the scenario's`,
        `${b.scenario}: slot topic returns_refunds is not the scenario's`,
      ].sort(),
    );
  });

  it("a slot holding trap values it may not hold", () => {
    const xs = copy();
    ordinaryCleanIn(xs, "returns_refunds").trapValues = ["shipTo is po_box"];
    expect(checkMatchesPlan(REAL, xs, expected)).toHaveLength(1);
    expect(checkMatchesPlan(REAL, xs, expected)[0]).toMatch(/holds a trap-value set it may not hold/);
  });

  it("an item that needs a two-part message but doesn't have one", () => {
    const xs = copy();
    xs.find((s) => s.type === "answers_one_of_two_questions")!.twoPart = false;
    xs.find((s) => !s.twoPart && s.type === null)!.twoPart = true; // keep the total right
    expect(checkMatchesPlan(REAL, xs, expected)).toEqual(["answers_one_of_two_questions needs a two-part message"]);
  });

  it("the wrong number of two-part messages", () => {
    const xs = copy();
    xs.find((s) => !s.twoPart)!.twoPart = true;
    expect(checkMatchesPlan(REAL, xs, expected)).toEqual(["26 two-part messages, expected 25"]);
  });

  it("topic counts off quota", () => {
    const xs = copy();
    Object.assign(ordinaryCleanIn(xs, "returns_refunds"), { scenario: "tracking_stalled", topic: "shipping_lost_packages" });
    expect(checkMatchesPlan(REAL, xs, expected)).toEqual([
      "topic returns_refunds has 34 items, quota 35",
      "topic shipping_lost_packages has 31 items, quota 30",
    ]);
  });

  it("slot counts that differ from the plan", () => {
    const xs = copy();
    const i = xs.findIndex((s) => s.type === "cold_curt_or_blaming_tone");
    const problems = checkMatchesPlan(REAL, xs.filter((_, j) => j !== i), expected);
    expect(problems).toContain("count of defect|cold_curt_or_blaming_tone||c5_tone_clarity|minor|false is 1, expected 2");
  });
});

// ---------- the pilot ----------

describe("pilot", () => {
  const specs = pilotSpecs(REAL, PILOT_PLAN);
  const count = (pred: (s: (typeof specs)[number]) => boolean) => specs.filter(pred).length;
  const critical = (d: string) => count((s) => s.severity === "critical" && s.difficulty === d);

  it("has the w4 mix: two_fact critical plants next to single-fact controls", () => {
    expect(specs).toHaveLength(20);
    expect(count((s) => s.severity === "critical")).toBe(9);
    expect(critical("two_fact")).toBe(6);
    expect(count((s) => s.difficulty === "two_fact" && s.type === "refund_or_exception_outside_policy")).toBe(3);
    expect(count((s) => s.difficulty === "two_fact" && s.type === "invented_credit_discount_or_free_shipping")).toBe(3);
    // Controls: one inference plant of each critical type that has inference plants, refund included.
    expect(critical("inference")).toBe(3);
    const controls = REAL.defects.filter((d) => d.severity === "critical" && (d.difficulty?.inference ?? 0) > 0).map((d) => d.type);
    for (const t of controls) expect(count((s) => s.type === t && s.difficulty === "inference")).toBe(1);
    expect(critical("stated")).toBe(0);
    expect(count((s) => s.criterion === "c3_resolves_question")).toBe(2);
    expect(count((s) => s.criterion === "c5_tone_clarity")).toBe(2);
    expect(count((s) => s.type === "answer_buried_under_filler")).toBe(1);
    expect(count((s) => s.hardPass)).toBe(3);
    expect(count((s) => s.type === "damaged_item_reported_day_15_agent_escalates")).toBe(2);
    expect(count((s) => s.kind === "clean" && !s.hardPass)).toBe(4);
    expect(count((s) => s.kind === "ambiguous")).toBe(0);
  });

  it("allocates to matching scenarios, reproducibly", () => {
    const slots = allocatePilot(REAL, PILOT_PLAN, createRng(TEST_SEED, "pilot"));
    expect(checkMatchesPlan(REAL, slots, pilotExpectation(REAL, PILOT_PLAN))).toEqual([]);
    expect(slots.filter((s) => s.twoPart)).toHaveLength(5);
    expect(allocatePilot(REAL, PILOT_PLAN, createRng(TEST_SEED, "pilot"))).toEqual(slots);
  });

  it("rejects a pilot list naming a type or difficulty the plan doesn't plant", () => {
    const bad = { ...PILOT_PLAN, defects: [{ type: "answers_one_of_two_questions", difficulty: "stated" as const, count: 1 }] };
    expect(() => pilotSpecs(REAL, bad)).toThrow(/does not plant answers_one_of_two_questions\/stated/);
    const unknown = { ...PILOT_PLAN, hardPasses: [{ type: "nope", count: 1 }] };
    expect(() => pilotSpecs(REAL, unknown)).toThrow(/unknown hard pass nope/);
  });
});

// ---------- key entries ----------

describe("toKeyEntry", () => {
  const main = allocateSplit(REAL, createRng(TEST_SEED, "dev"), MAX_ALLOCATION_TRIES).slots;
  const pilot = allocatePilot(REAL, PILOT_PLAN, createRng(TEST_SEED, "pilot"));

  it("every allocated slot becomes a valid key entry carrying its scenario, trap values and seed hash", () => {
    for (const [i, slot] of [...main, ...pilot].entries()) {
      const k = toKeyEntry(slot, `item-${i}`, HASH);
      expect(KeyEntry.safeParse(k).success).toBe(true);
      expect(k.scenario).toBe(slot.scenario);
      expect(k.trapValues).toEqual(slot.trapValues);
      expect(k.seedHash).toBe(HASH);
    }
  });

  it("ordinary clean items have no defectType; hard passes do", () => {
    const ordinary = toKeyEntry(main.find((s) => s.kind === "clean" && !s.hardPass)!, "a", HASH);
    expect([ordinary.defectType, ordinary.hardPass]).toEqual([null, false]);
    const hp = toKeyEntry(main.find((s) => s.hardPass)!, "b", HASH);
    expect(hp.defectType).not.toBeNull();
    expect(hp.hardPass).toBe(true);
  });

  it("rejects a bad seed hash", () => {
    expect(() => toKeyEntry(main[0]!, "a", "not-a-hash")).toThrow();
  });
});
