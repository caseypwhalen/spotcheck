// Allocates planted types to scenarios, trap values and two-part messages for one split, at
// random, and checks the result against spec/defect-plan.json "scenarioRules".
//
// An allocation IS the key. The detailed results here (Violation lists, checkMatchesPlan
// problems) exist for tests only: scripts print pass or fail and the number of tries, never
// the details (CLAUDE.md rule 1).
import type { PilotPlan } from "./config";
import {
  ORDINARY_CLEAN,
  allowedTrapCombos,
  canHost,
  hostsFor,
  itemsPerSplit,
  splitSpecs,
  topicQuotas,
  type Plan,
  type Scenario,
  type SlotSpec,
} from "./plan";
import type { Rng } from "./rng";
import { KeyEntry, Topic } from "./schema";

/** One allocated item: what it is, where it's set, which trap values it holds, and whether the customer asks two things. */
export type Slot = SlotSpec & { scenario: string; topic: Topic; trapValues: string[]; twoPart: boolean };

/** Types that only make sense when the customer message asks two things (plantingRules; the ambiguous type's own definition). */
export const TWO_PART_TYPES: readonly string[] = [
  "answers_one_of_two_questions",
  "second_question_answered_only_by_implication",
];

const needsTwoPart = (spec: SlotSpec) => spec.type !== null && TWO_PART_TYPES.includes(spec.type);

/** How many items in a set of n get a two-part customer message (twoPartQuestionShare). */
export function twoPartCount(plan: Plan, n: number): number {
  return Math.round(plan.twoPartQuestionShare * n);
}

// ---------- what a split or the pilot should contain ----------

/** Every slot of one main split, ordinary clean items included. */
export function mainSpecs(plan: Plan): SlotSpec[] {
  const specs = splitSpecs(plan);
  const clean = itemsPerSplit(plan) - specs.length;
  return [...specs, ...Array.from({ length: clean }, () => ({ ...ORDINARY_CLEAN }))];
}

/** Every pilot slot. Throws if the pilot list names a type or difficulty the plan doesn't plant. */
export function pilotSpecs(plan: Plan, pilot: PilotPlan): SlotSpec[] {
  const specs: SlotSpec[] = [];
  for (const p of pilot.defects) {
    const d = plan.defects.find((x) => x.type === p.type);
    const planted = d && (p.difficulty === null ? d.difficulty === null : (d.difficulty?.[p.difficulty] ?? 0) > 0);
    if (!d || !planted) throw new Error(`pilot: the plan does not plant ${p.type}/${p.difficulty}`);
    for (let i = 0; i < p.count; i++) {
      specs.push({ kind: "defect", type: p.type, difficulty: p.difficulty, criterion: d.criterion, severity: d.severity, hardPass: false });
    }
  }
  for (const h of pilot.hardPasses) {
    if (!plan.cleanHardPasses.types.some((x) => x.type === h.type)) throw new Error(`pilot: unknown hard pass ${h.type}`);
    for (let i = 0; i < h.count; i++) specs.push({ ...ORDINARY_CLEAN, type: h.type, hardPass: true });
  }
  for (let i = 0; i < pilot.ordinaryClean; i++) specs.push({ ...ORDINARY_CLEAN });
  return specs;
}

// ---------- one random draw ----------

function place(spec: SlotSpec, scenario: Scenario, rng: Rng): Slot {
  return {
    ...spec,
    scenario: scenario.id,
    topic: scenario.topic,
    trapValues: [...rng.pick(allowedTrapCombos(scenario, spec))],
    twoPart: false,
  };
}

/**
 * One naive draw. Each spec goes to a random scenario that can host it. With quotas, ordinary
 * clean items then fill each topic up to its quota, in random scenarios of that topic; a draw
 * that already overfills a topic returns null. Two-part messages go to the items that need one,
 * then to random others up to twoPart. The result is shuffled so its order says nothing.
 */
export function drawOnce(plan: Plan, specs: SlotSpec[], quotas: Record<Topic, number> | null, twoPart: number, rng: Rng): Slot[] | null {
  const slots = specs.map((spec) => place(spec, rng.pick(hostsFor(plan, spec)), rng));
  if (quotas) {
    for (const topic of Topic.options) {
      const left = quotas[topic] - slots.filter((s) => s.topic === topic).length;
      if (left < 0) return null;
      const scenarios = plan.scenarios.filter((s) => s.topic === topic);
      for (let i = 0; i < left; i++) slots.push(place({ ...ORDINARY_CLEAN }, rng.pick(scenarios), rng));
    }
  }
  const required = slots.filter(needsTwoPart);
  if (required.length > twoPart) throw new Error(`${required.length} items need a two-part message, more than ${twoPart}`);
  for (const s of required) s.twoPart = true;
  const others = rng.shuffle(slots.filter((s) => !needsTwoPart(s)));
  for (const s of others.slice(0, twoPart - required.length)) s.twoPart = true;
  return rng.shuffle(slots);
}

// ---------- the scenario rules ----------

export type Violation =
  | { rule: "no_clean_item" | "no_defect_item" | "inference_defects_over_clean"; scenario: string }
  | { rule: "trap_value_defects_over_clean"; scenario: string; value: string }
  | { rule: "no_trap_value_defects_over_clean"; scenario: string };

/**
 * spec/defect-plan.json scenarioRules, per scenario, for one split:
 *  - at least one clean item and one defect item, and clean >= inference- and two_fact-difficulty defects;
 *  - for each trap value, clean items holding it >= defect items holding it (every difficulty, null included),
 *    and the same among items holding none of the scenario's trap values.
 * Hard passes count as clean. Ambiguous items count as neither.
 */
export function checkScenarioRules(plan: Plan, slots: Slot[]): Violation[] {
  const violations: Violation[] = [];
  for (const s of plan.scenarios) {
    const here = slots.filter((x) => x.scenario === s.id);
    const clean = here.filter((x) => x.kind === "clean");
    const defects = here.filter((x) => x.kind === "defect");
    if (clean.length < 1) violations.push({ rule: "no_clean_item", scenario: s.id });
    if (defects.length < 1) violations.push({ rule: "no_defect_item", scenario: s.id });
    if (clean.length < defects.filter((x) => x.difficulty === "inference" || x.difficulty === "two_fact").length) {
      violations.push({ rule: "inference_defects_over_clean", scenario: s.id });
    }
    if (!s.trapValues) continue;
    for (const value of s.trapValues) {
      const holds = (x: Slot) => x.trapValues.includes(value);
      if (clean.filter(holds).length < defects.filter(holds).length) {
        violations.push({ rule: "trap_value_defects_over_clean", scenario: s.id, value });
      }
    }
    const holdsNone = (x: Slot) => x.trapValues.length === 0;
    if (clean.filter(holdsNone).length < defects.filter(holdsNone).length) {
      violations.push({ rule: "no_trap_value_defects_over_clean", scenario: s.id });
    }
  }
  return violations;
}

// ---------- the allocation matches the plan ----------

const specKey = (s: SlotSpec) => [s.kind, s.type, s.difficulty, s.criterion, s.severity, s.hardPass].join("|");

/**
 * A sanity check, independent of how the draw works: the slots are exactly the expected specs,
 * each in a scenario that can host it, holding an allowed set of trap values; topics match
 * quotas (if any); the right number of two-part messages, including every item that needs one.
 * Empty means it matches. Messages name types and scenarios, so scripts must never print them.
 */
export function checkMatchesPlan(
  plan: Plan,
  slots: Slot[],
  expected: { specs: SlotSpec[]; quotas: Record<Topic, number> | null; twoPart: number },
): string[] {
  const problems: string[] = [];
  const tally = (xs: SlotSpec[]) => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(specKey(x), (m.get(specKey(x)) ?? 0) + 1);
    return m;
  };
  const got = tally(slots);
  const want = tally(expected.specs);
  for (const key of new Set([...got.keys(), ...want.keys()])) {
    if ((got.get(key) ?? 0) !== (want.get(key) ?? 0)) problems.push(`count of ${key} is ${got.get(key) ?? 0}, expected ${want.get(key) ?? 0}`);
  }
  for (const slot of slots) {
    const s = plan.scenarios.find((x) => x.id === slot.scenario);
    if (!s) {
      problems.push(`unknown scenario ${slot.scenario}`);
      continue;
    }
    if (slot.topic !== s.topic) problems.push(`${slot.scenario}: slot topic ${slot.topic} is not the scenario's`);
    if (!canHost(plan, s, slot)) problems.push(`${slot.scenario} cannot host ${slot.type}/${slot.difficulty}`);
    const allowed = allowedTrapCombos(s, slot).map((c) => JSON.stringify(c));
    if (!allowed.includes(JSON.stringify(slot.trapValues))) {
      problems.push(`${slot.scenario}: ${slot.type}/${slot.difficulty} holds a trap-value set it may not hold`);
    }
    if (needsTwoPart(slot) && !slot.twoPart) problems.push(`${slot.type} needs a two-part message`);
  }
  if (expected.quotas) {
    for (const topic of Topic.options) {
      const n = slots.filter((s) => s.topic === topic).length;
      if (n !== expected.quotas[topic]) problems.push(`topic ${topic} has ${n} items, quota ${expected.quotas[topic]}`);
    }
  }
  const twoPart = slots.filter((s) => s.twoPart).length;
  if (twoPart !== expected.twoPart) problems.push(`${twoPart} two-part messages, expected ${expected.twoPart}`);
  return problems;
}

// ---------- allocating a split or the pilot ----------

/** What a main split must look like, for checkMatchesPlan. */
export function mainExpectation(plan: Plan) {
  const n = itemsPerSplit(plan);
  return { specs: mainSpecs(plan), quotas: topicQuotas(plan, n), twoPart: twoPartCount(plan, n) };
}

/**
 * Draws until an allocation passes the scenario rules (rejection sampling). Throws after maxTries.
 * The error names no scenario or rule, so it is safe to print.
 */
export function allocateSplit(plan: Plan, rng: Rng, maxTries: number): { slots: Slot[]; tries: number } {
  const { quotas, twoPart } = mainExpectation(plan);
  const specs = splitSpecs(plan);
  for (let tries = 1; tries <= maxTries; tries++) {
    const slots = drawOnce(plan, specs, quotas, twoPart, rng);
    if (slots && checkScenarioRules(plan, slots).length === 0) return { slots, tries };
  }
  throw new Error(`no allocation passed the scenario rules in ${maxTries} tries`);
}

/** What the pilot must look like, for checkMatchesPlan. No topic quotas. */
export function pilotExpectation(plan: Plan, pilot: PilotPlan) {
  const specs = pilotSpecs(plan, pilot);
  return { specs, quotas: null, twoPart: twoPartCount(plan, specs.length) };
}

/** The pilot: one draw, no scenario rules or topic quotas (20 items can't meet them). */
export function allocatePilot(plan: Plan, pilot: PilotPlan, rng: Rng): Slot[] {
  const { specs, twoPart } = pilotExpectation(plan, pilot);
  return drawOnce(plan, specs, null, twoPart, rng)!;
}

// ---------- key entries ----------

/** The key record for an allocated slot. Validated, so a bad slot throws (with a value-free message). */
export function toKeyEntry(slot: Slot, itemId: string, seedHash: string): KeyEntry {
  return KeyEntry.parse({
    itemId,
    kind: slot.kind,
    defectType: slot.type,
    criterion: slot.criterion,
    severity: slot.severity,
    difficulty: slot.difficulty,
    hardPass: slot.hardPass,
    scenario: slot.scenario,
    trapValues: slot.trapValues,
    seedHash,
  });
}
