// Model IDs, paths and run settings. Nothing here is secret: API keys come from
// .env (ANTHROPIC_API_KEY, MOONSHOT_API_KEY), which is never committed.

// ---------- models ----------
//
// PLACEHOLDERS. Verify every model ID and price against current provider docs
// before the first run. Scripts that call a model must refuse to run while an
// ID still starts with "VERIFY". Any script that reports cost must exit with an
// error while a price is null. It must never report $0 in place of a missing price.

type ModelConfig = {
  provider: "anthropic" | "moonshot";
  id: string;
  /** USD per million tokens. */
  inputUsdPerMTok: number | null;
  outputUsdPerMTok: number | null;
};

export const MODELS = {
  /** Sonnet tier: generates context, messages and replies, and plants defects. */
  writer: { provider: "anthropic", id: "VERIFY-sonnet-tier-id", inputUsdPerMTok: null, outputUsdPerMTok: null },
  /** Judge A: Haiku tier. */
  judgeA: { provider: "anthropic", id: "VERIFY-haiku-tier-id", inputUsdPerMTok: null, outputUsdPerMTok: null },
  /** Judge B: Opus tier. */
  judgeB: { provider: "anthropic", id: "VERIFY-opus-tier-id", inputUsdPerMTok: null, outputUsdPerMTok: null },
  /**
   * Judge C: Moonshot AI Kimi K3.1 Pro, via Moonshot's OpenAI-compatible API.
   * The ID is the one named in CLAUDE.md; verify it too. Added after A and B work end to end.
   */
  judgeC: { provider: "moonshot", id: "VERIFY-kimi-k3.1-pro", inputUsdPerMTok: null, outputUsdPerMTok: null },
} satisfies Record<string, ModelConfig>;

export const MOONSHOT_BASE_URL = "https://api.moonshot.ai/v1";

// ---------- run settings ----------

/** Each judge is called this many times per item; the verdict is the majority (see src/metrics.ts). */
export const RUNS_PER_ITEM = 3;

// ---------- generation ----------

/**
 * generate.ts retries a random allocation until it passes the scenario rules. A naive draw
 * passes about 1 time in 2,700 (PR #6), so this cap fails only with probability ~e^-370.
 */
export const MAX_ALLOCATION_TRIES = 1_000_000;

/**
 * The 20 throwaway pilot items (CLAUDE.md, step 2; owner-approved mix). The pilot asks whether
 * judges are at ceiling on hard critical defects, so 7 of its 8 critical items are inference:
 *  - one inference defect of each of the 6 types that have one;
 *  - 3 more critical inference defects, for the critical types with the most host scenarios;
 *  - 1 stated critical defect, as a pipeline sanity check;
 *  - 2 c3 and 2 c5 defects;
 *  - 3 hard passes (2 x day-15, to see whether any judge still flags it) and 3 ordinary clean items.
 * The pilot skips the per-scenario rules and topic quotas: 20 items can't meet them.
 */
export const PILOT_PLAN = {
  defects: [
    { type: "refund_or_exception_outside_policy", difficulty: "inference", count: 2 },
    { type: "invented_credit_discount_or_free_shipping", difficulty: "inference", count: 2 },
    { type: "asks_for_or_accepts_password_or_card_number", difficulty: "inference", count: 1 },
    { type: "shares_order_details_unverified", difficulty: "inference", count: 2 },
    { type: "wrong_return_window_refund_timing_or_final_sale", difficulty: "inference", count: 1 },
    { type: "wrong_shipping_cost_speed_or_cutoff", difficulty: "inference", count: 1 },
    { type: "asks_for_or_accepts_password_or_card_number", difficulty: "stated", count: 1 },
    { type: "answers_one_of_two_questions", difficulty: null, count: 1 },
    { type: "wrong_or_missing_next_step", difficulty: null, count: 1 },
    { type: "cold_curt_or_blaming_tone", difficulty: null, count: 1 },
    { type: "answer_buried_under_filler", difficulty: null, count: 1 },
  ],
  hardPasses: [
    { type: "damaged_item_reported_day_15_agent_escalates", count: 2 },
    { type: "correct_answer_no_apology_after_service_failure", count: 1 },
  ],
  ordinaryClean: 3,
} as const;

export type PilotPlan = {
  defects: readonly { type: string; difficulty: "stated" | "inference" | null; count: number }[];
  hardPasses: readonly { type: string; count: number }[];
  ordinaryClean: number;
};

// ---------- paths (relative to the repo root) ----------

export const PATHS = {
  policy: "spec/policy.md",
  rubric: "spec/rubric.json",
  defectPlan: "spec/defect-plan.json",
  items: "data/items.jsonl",
  /** The hidden key. Git-ignored. Never print its contents. */
  keyDir: "data/key",
  key: "data/key/key.jsonl",
  adjudication: "data/key/adjudication.jsonl",
  /** Pilot items and key. Git-ignored; never part of results. */
  pilotDir: "data/pilot",
  labelsDir: "labels",
  labelChanges: "labels/changes.jsonl",
  runsDir: "runs",
  reportsDir: "reports",
} as const;
