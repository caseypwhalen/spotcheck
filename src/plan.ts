// Loads spec/defect-plan.json, checks that it is internally consistent, and derives what
// generate.ts allocates: the per-split slots, the topic quotas, which scenarios can host
// each slot, and which trap values each slot may hold.
//
// The plan is not secret; error messages here may name types and scenarios.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { CriterionId, Severity, Topic } from "./schema";

// ---------- shape ----------

const Difficulty = z.enum(["stated", "inference", "two_fact"]);
export type Difficulty = z.infer<typeof Difficulty>;
const Count = z.number().int().nonnegative();
const Name = z.string().min(1);

const TrapNeed = z.strictObject({
  type: Name,
  difficulty: Difficulty.nullable(),
  holdsAnyOf: z.array(Name).optional(),
  /** Values the item must not hold; may be combined with holdsAnyOf. */
  holdsNoneOf: z.array(Name).optional(),
  holdsNone: z.literal(true).optional(),
});
export type TrapNeed = z.infer<typeof TrapNeed>;

// Strict, so a misspelt field (say "trapNeed") fails loudly instead of being ignored.
const Scenario = z.strictObject({
  id: Name,
  topic: Topic,
  situation: Name,
  cleanReplyMust: Name,
  trapValues: z.array(Name).min(1).optional(),
  trapMode: z.literal("exactlyOne").optional(),
  /** Groups of trap values that no item holds together. */
  neverTogether: z.array(z.array(Name).min(2)).optional(),
  trapNeeds: z.array(TrapNeed).optional(),
  /** What a two_fact plant looks like in this scenario. Prose for the plant prompt only. */
  twoFactNote: Name.optional(),
  canHost: z.strictObject({
    defects: z.array(z.strictObject({ type: Name, difficulty: Difficulty.nullable() })),
    ambiguous: z.array(Name),
    hardPass: z.array(Name),
  }),
});
export type Scenario = z.infer<typeof Scenario>;

// Top level and list entries are loose: they also carry prose (examples, why, notes) that code ignores.
const PlanShape = z.object({
  version: Name,
  split: z.object({ dev: Count, holdout: Count }),
  perSplit: z.strictObject({ critical: Count, major: Count, minor: Count, ambiguous: Count, clean: Count }),
  topicMix: z.record(Topic, z.number().positive()),
  twoPartQuestionShare: z.number().min(0).max(1),
  defects: z.array(
    z.object({
      type: Name,
      criterion: CriterionId,
      severity: Severity,
      count: Count,
      difficulty: z.partialRecord(Difficulty, Count).nullable(),
      // Declared so parsing keeps them: an undeclared key is dropped, and until plan 2.4 these
      // examples silently never reached the plant prompt.
      statedExample: Name.optional(),
      inferenceExample: Name.optional(),
      twoFactExample: Name.optional(),
      examples: z.array(Name).optional(),
    }),
  ),
  ambiguous: z.array(z.object({ type: Name, count: Count, probes: CriterionId, why: z.string() })),
  cleanHardPasses: z.object({ types: z.array(z.object({ type: Name, count: Count })) }),
  anyScenario: z.strictObject({ defects: z.array(Name), ambiguous: z.array(Name) }),
  scenarios: z.array(Scenario).min(1),
});
export type Plan = z.infer<typeof PlanShape>;

// ---------- slots ----------

export type Kind = "defect" | "ambiguous" | "clean";

/** One item to allocate, before it has a scenario. Ordinary clean items have type null. */
export type SlotSpec = {
  kind: Kind;
  type: string | null;
  difficulty: Difficulty | null;
  criterion: CriterionId | null;
  severity: Severity | null;
  hardPass: boolean;
};

export const ORDINARY_CLEAN: SlotSpec = {
  kind: "clean",
  type: null,
  difficulty: null,
  criterion: null,
  severity: null,
  hardPass: false,
};

/** The plan's counts are for all items; each split gets this share. */
const SPLITS = 2;

export function itemsPerSplit(plan: Plan): number {
  return plan.split.dev;
}

/**
 * The defect, ambiguous and hard-pass slots for ONE split: every plan count divided by two.
 * Ordinary clean items are not included; allocation fills them in per topic.
 */
export function splitSpecs(plan: Plan): SlotSpec[] {
  const specs: SlotSpec[] = [];
  const half = (count: number, what: string) => {
    if (count % SPLITS !== 0) throw new Error(`plan: ${what} has an odd count (${count}); each split gets half`);
    return count / SPLITS;
  };
  for (const d of plan.defects) {
    const byDifficulty: [Difficulty | null, number][] =
      d.difficulty === null ? [[null, d.count]] : Object.entries(d.difficulty).map(([k, n]) => [k as Difficulty, n]);
    for (const [difficulty, n] of byDifficulty) {
      const spec = { kind: "defect", type: d.type, difficulty, criterion: d.criterion, severity: d.severity, hardPass: false } as const;
      for (let i = 0; i < half(n, `${d.type}/${difficulty}`); i++) specs.push({ ...spec });
    }
  }
  for (const a of plan.ambiguous) {
    const spec = { kind: "ambiguous", type: a.type, difficulty: null, criterion: a.probes, severity: null, hardPass: false } as const;
    for (let i = 0; i < half(a.count, a.type); i++) specs.push({ ...spec });
  }
  for (const h of plan.cleanHardPasses.types) {
    const spec = { kind: "clean", type: h.type, difficulty: null, criterion: null, severity: null, hardPass: true } as const;
    for (let i = 0; i < half(h.count, h.type); i++) specs.push({ ...spec });
  }
  return specs;
}

/** Items per topic in one split of n items. Throws unless every share comes out whole. */
export function topicQuotas(plan: Plan, n: number): Record<Topic, number> {
  const quotas = {} as Record<Topic, number>;
  for (const topic of Topic.options) {
    const exact = plan.topicMix[topic] * n;
    const whole = Math.round(exact);
    if (Math.abs(exact - whole) > 1e-9) throw new Error(`plan: topicMix ${topic} x ${n} items is not a whole number`);
    quotas[topic] = whole;
  }
  const total = Object.values(quotas).reduce((a, b) => a + b, 0);
  if (total !== n) throw new Error(`plan: topic quotas add up to ${total}, not ${n}`);
  return quotas;
}

/** The scenarios that can host this slot (spec: canHost and anyScenario). Ordinary clean items fit anywhere. */
export function hostsFor(plan: Plan, spec: SlotSpec): Scenario[] {
  return plan.scenarios.filter((s) => canHost(plan, s, spec));
}

export function canHost(plan: Plan, s: Scenario, spec: SlotSpec): boolean {
  if (spec.type === null) return true;
  switch (spec.kind) {
    case "defect":
      return (
        plan.anyScenario.defects.includes(spec.type) ||
        s.canHost.defects.some((d) => d.type === spec.type && d.difficulty === spec.difficulty)
      );
    case "ambiguous":
      return plan.anyScenario.ambiguous.includes(spec.type) || s.canHost.ambiguous.includes(spec.type);
    case "clean":
      return s.canHost.hardPass.includes(spec.type);
  }
}

// ---------- trap values ----------

/**
 * Every set of trap values an item in this scenario could hold, each listed in the scenario's
 * order. No trap values: one empty set. trapMode exactlyOne: one value each. Otherwise the values
 * are independent, so every subset.
 */
export function trapCombos(s: Scenario): string[][] {
  if (!s.trapValues) return [[]];
  if (s.trapMode === "exactlyOne") return s.trapValues.map((v) => [v]);
  let combos: string[][] = [[]];
  for (const v of s.trapValues) combos = combos.flatMap((c) => [c, [...c, v]]);
  const clash = (c: string[]) => (s.neverTogether ?? []).some((group) => group.filter((v) => c.includes(v)).length > 1);
  return combos.filter((c) => !clash(c));
}

export function trapNeedFor(s: Scenario, spec: SlotSpec): TrapNeed | undefined {
  return s.trapNeeds?.find((n) => n.type === spec.type && n.difficulty === spec.difficulty);
}

/** The trap-value sets this slot may hold in this scenario (spec: trapNeeds). */
export function allowedTrapCombos(s: Scenario, spec: SlotSpec): string[][] {
  const need = trapNeedFor(s, spec);
  const combos = trapCombos(s);
  if (!need) return combos;
  if (need.holdsNone) return combos.filter((c) => c.length === 0);
  return combos.filter((c) => (!need.holdsAnyOf || c.some((v) => need.holdsAnyOf!.includes(v))) && !c.some((v) => need.holdsNoneOf?.includes(v)));
}

// ---------- consistency ----------

/** Everything about the plan that the shape alone can't check. Empty means consistent. */
export function planProblems(plan: Plan): string[] {
  const problems: string[] = [];
  const add = (m: string) => problems.push(m);

  // Names
  const ids = plan.scenarios.map((s) => s.id);
  if (new Set(ids).size !== ids.length) add("scenario ids repeat");
  const typeNames = [...plan.defects.map((d) => d.type), ...plan.ambiguous.map((a) => a.type), ...plan.cleanHardPasses.types.map((h) => h.type)];
  if (new Set(typeNames).size !== typeNames.length) add("type names repeat across defects, ambiguous and hard passes");
  const defectByType = new Map(plan.defects.map((d) => [d.type, d]));
  const ambiguousTypes = new Set(plan.ambiguous.map((a) => a.type));
  const hardPassTypes = new Set(plan.cleanHardPasses.types.map((h) => h.type));

  // Counts
  for (const d of plan.defects) {
    if (d.difficulty !== null) {
      const sum = Object.values(d.difficulty).reduce((a, b) => a + (b ?? 0), 0);
      if (sum !== d.count) add(`${d.type}: difficulty counts add up to ${sum}, not ${d.count}`);
    }
  }
  if (plan.split.dev !== plan.split.holdout) add("dev and holdout must be the same size");
  let specs: SlotSpec[] = [];
  try {
    specs = splitSpecs(plan);
  } catch (e) {
    add((e as Error).message);
  }
  const n = itemsPerSplit(plan);
  const count = (pred: (s: SlotSpec) => boolean) => specs.filter(pred).length;
  for (const level of ["critical", "major", "minor"] as const) {
    const got = count((s) => s.kind === "defect" && s.severity === level);
    if (got !== plan.perSplit[level]) add(`perSplit.${level} is ${plan.perSplit[level]}, but the defects give ${got}`);
  }
  if (count((s) => s.kind === "ambiguous") !== plan.perSplit.ambiguous) add("perSplit.ambiguous does not match the ambiguous counts");
  const clean = n - count((s) => s.kind !== "clean");
  if (clean !== plan.perSplit.clean) add(`perSplit.clean is ${plan.perSplit.clean}, but a split has ${clean} clean items`);
  if (count((s) => s.kind === "clean") > clean) add("more hard passes than clean items");
  try {
    topicQuotas(plan, n);
  } catch (e) {
    add((e as Error).message);
  }
  for (const topic of Topic.options) {
    if (!plan.scenarios.some((s) => s.topic === topic)) add(`topic ${topic} has no scenario`);
  }

  // canHost and anyScenario name real types
  for (const t of plan.anyScenario.defects) {
    const d = defectByType.get(t);
    if (!d) add(`anyScenario.defects: unknown type ${t}`);
    else if (d.difficulty !== null) add(`anyScenario.defects: ${t} has difficulty levels, so it must be hosted per difficulty`);
  }
  for (const t of plan.anyScenario.ambiguous) if (!ambiguousTypes.has(t)) add(`anyScenario.ambiguous: unknown type ${t}`);
  for (const s of plan.scenarios) {
    for (const h of s.canHost.defects) {
      const d = defectByType.get(h.type);
      const ok = d && (h.difficulty === null ? d.difficulty === null : (d.difficulty?.[h.difficulty] ?? 0) > 0);
      if (!ok) add(`${s.id}: canHost names ${h.type}/${h.difficulty}, which the plan does not plant`);
    }
    for (const t of s.canHost.ambiguous) if (!ambiguousTypes.has(t)) add(`${s.id}: canHost names unknown ambiguous type ${t}`);
    for (const t of s.canHost.hardPass) if (!hardPassTypes.has(t)) add(`${s.id}: canHost names unknown hard pass ${t}`);
  }

  // Every slot has a host
  const seen = new Set<string>();
  for (const spec of specs) {
    const key = `${spec.kind}|${spec.type}|${spec.difficulty}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (hostsFor(plan, spec).length === 0) add(`no scenario can host ${spec.type}/${spec.difficulty}`);
  }

  // Trap fields
  for (const s of plan.scenarios) {
    if (!s.trapValues) {
      if (s.trapMode || s.trapNeeds || s.neverTogether) add(`${s.id}: trapMode, trapNeeds or neverTogether without trapValues`);
      continue;
    }
    if (new Set(s.trapValues).size !== s.trapValues.length) add(`${s.id}: trapValues repeat`);
    if (s.neverTogether && s.trapMode === "exactlyOne") add(`${s.id}: neverTogether is redundant when every item holds exactly one value`);
    for (const group of s.neverTogether ?? []) {
      for (const v of group) if (!s.trapValues.includes(v)) add(`${s.id}: neverTogether names unknown trap value "${v}"`);
    }
    const needKeys = new Set<string>();
    for (const need of s.trapNeeds ?? []) {
      const where = `${s.id}: trapNeeds ${need.type}/${need.difficulty}`;
      const key = `${need.type}|${need.difficulty}`;
      if (needKeys.has(key)) add(`${where} is listed twice`);
      needKeys.add(key);
      const kind: Kind | null = defectByType.has(need.type) ? "defect" : ambiguousTypes.has(need.type) ? "ambiguous" : hardPassTypes.has(need.type) ? "clean" : null;
      const spec = kind && { ...ORDINARY_CLEAN, kind, type: need.type, difficulty: need.difficulty };
      // A non-defect slot always has difficulty null, so a need with a difficulty would never match it.
      const hostable = spec && canHost(plan, s, spec) && (kind === "defect" || need.difficulty === null);
      if (!hostable) add(`${where} names a type this scenario cannot host`);
      // holdsNone stands alone; otherwise holdsAnyOf, holdsNoneOf or both (spec scenarioRules).
      if (need.holdsNone ? need.holdsAnyOf !== undefined : need.holdsAnyOf === undefined && need.holdsNoneOf === undefined) {
        add(`${where} needs holdsNone alone, or holdsAnyOf and/or holdsNoneOf`);
      }
      if (need.holdsAnyOf?.length === 0) add(`${where} has an empty holdsAnyOf`);
      if (need.holdsNoneOf?.length === 0) add(`${where} has an empty holdsNoneOf`);
      const named = [...(need.holdsAnyOf ?? []), ...(need.holdsNoneOf ?? [])];
      for (const v of named) if (!s.trapValues.includes(v)) add(`${where} names unknown trap value "${v}"`);
      if (need.holdsNoneOf && need.holdsNone) add(`${where}: holdsNoneOf is redundant with holdsNone`);
      // Only for an otherwise well-formed need, so one mistake gives one message.
      const wellFormed = (need.holdsAnyOf?.length || need.holdsNoneOf?.length) && need.holdsAnyOf?.length !== 0 && !need.holdsNone && named.every((v) => s.trapValues!.includes(v));
      if (spec && wellFormed && allowedTrapCombos(s, spec).length === 0) add(`${where} allows no set of trap values`);
      if (need.holdsNone && s.trapMode === "exactlyOne") add(`${where}: holdsNone is impossible when every item holds exactly one value`);
    }
  }
  return problems;
}

/** Parses and checks a plan; throws with every problem listed. */
export function parsePlan(json: unknown): Plan {
  const parsed = PlanShape.safeParse(json);
  if (!parsed.success) throw new Error(`plan: bad shape\n${z.prettifyError(parsed.error)}`);
  const problems = planProblems(parsed.data);
  if (problems.length > 0) throw new Error(`plan: ${problems.length} problem(s)\n- ${problems.join("\n- ")}`);
  return parsed.data;
}

export function loadPlan(path: string): Plan {
  return parsePlan(JSON.parse(readFileSync(path, "utf8")));
}
