// A small, valid, invented defect plan for tests. Tests copy it and break one thing at a time.

export type Json = any; // fixtures are mutated freely before parsing

function scenario(id: string, topic: string, extra: Json = {}): Json {
  return {
    id,
    topic,
    situation: "s",
    cleanReplyMust: "c",
    canHost: { defects: [], ambiguous: [], hardPass: [] },
    ...extra,
  };
}

/** A small valid plan: 10 items per split, quotas 4/2/2/2, 1 critical + 1 major + 1 ambiguous + 7 clean (1 hard pass). */
export function fixturePlan(): Json {
  return {
    version: "test",
    split: { dev: 10, holdout: 10 },
    perSplit: { critical: 1, major: 1, minor: 0, ambiguous: 1, clean: 7 },
    topicMix: { returns_refunds: 0.4, shipping_lost_packages: 0.2, account_privacy: 0.2, damaged_price_adjustments: 0.2 },
    twoPartQuestionShare: 0.2,
    defects: [
      { type: "d_crit", criterion: "c2_no_unauthorized_commitments", severity: "critical", count: 2, difficulty: { stated: 2 } },
      { type: "d_major", criterion: "c3_resolves_question", severity: "major", count: 2, difficulty: null },
    ],
    ambiguous: [{ type: "amb", count: 2, probes: "c1_policy_accuracy", why: "Test ambiguity." }],
    cleanHardPasses: { types: [{ type: "hp", count: 2 }] },
    anyScenario: { defects: ["d_major"], ambiguous: [] },
    scenarios: [
      scenario("s_ret", "returns_refunds", {
        trapValues: ["t1", "t2"],
        trapNeeds: [{ type: "d_crit", difficulty: "stated", holdsAnyOf: ["t1"] }],
        canHost: { defects: [{ type: "d_crit", difficulty: "stated" }], ambiguous: ["amb"], hardPass: ["hp"] },
      }),
      scenario("s_ship", "shipping_lost_packages"),
      scenario("s_acct", "account_privacy"),
      scenario("s_dmg", "damaged_price_adjustments"),
    ],
  };
}
