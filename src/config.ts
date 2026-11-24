// Model IDs, paths and run settings. Nothing here is secret: API keys come from
// .env (ANTHROPIC_API_KEY, MOONSHOT_API_KEY), which is never committed.

// ---------- models ----------
//
// Anthropic IDs and prices checked against platform.claude.com (models overview and pricing
// pages) on 2026-11-19. Judge C is still a placeholder. Scripts that call a model refuse to run
// while an ID starts with "VERIFY" or a price is null (src/llm.ts, assertModelReady). They must
// never report $0 in place of a missing price.

export type ModelConfig = {
  provider: "anthropic" | "moonshot";
  id: string;
  /** USD per million tokens. */
  inputUsdPerMTok: number | null;
  outputUsdPerMTok: number | null;
};

export const MODELS = {
  /** Sonnet tier: generates context, messages and replies, and plants defects. */
  writer: { provider: "anthropic", id: "claude-sonnet-5-5", inputUsdPerMTok: 2, outputUsdPerMTok: 10 },
  /** Judge A: Haiku tier. Price is for prompts up to 100K tokens; judge prompts are far below that. */
  judgeA: { provider: "anthropic", id: "claude-haiku-5-5", inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 },
  /** Judge B: Opus tier. */
  judgeB: { provider: "anthropic", id: "claude-opus-5-5", inputUsdPerMTok: 4, outputUsdPerMTok: 20 },
  /**
   * Judge C: Moonshot AI Kimi K3.1 Pro, via Moonshot's OpenAI-compatible API.
   * The ID is the one named in CLAUDE.md; verify it too. Added after A and B work end to end.
   */
  judgeC: { provider: "moonshot", id: "VERIFY-kimi-k3.1-pro", inputUsdPerMTok: null, outputUsdPerMTok: null },
} satisfies Record<string, ModelConfig>;

/**
 * Writer call settings, recorded in data/pilot/meta.json. Effort is set explicitly (Sonnet 5.5's
 * default is high). Bump WRITER_PROMPT_VERSION whenever a writer prompt in src/writer.ts changes.
 */
export const WRITER_SETTINGS = { max_tokens: 16000, effort: "high" } as const;
export const WRITER_PROMPT_VERSION = "w6";
/** Tries per writer step (bad JSON, failed context checks, a plant that changes too much) before generate.ts stops. */
export const WRITER_TRIES = 3;
/**
 * A slot is dropped and counted when its step fails WRITER_TRIES times or the writer declines its
 * plant (no hook). The run stops (nothing written) when the drops, of either cause, exceed
 * maxDroppedSlots for the set, or when more than WRITER_DROPS.critical critical slots are dropped:
 * the set would no longer match the plan, and each split plans only 16 critical items (the target
 * is "not assessable" below 14). Owner-approved 2026-11-21: at least 3, else 5% of the set.
 */
export const WRITER_DROPS = { min: 3, share: 0.05, critical: 2 } as const;
export const maxDroppedSlots = (slots: number) => Math.max(WRITER_DROPS.min, Math.ceil(slots * WRITER_DROPS.share));
/** Writer calls in flight at once. The spend cap is checked per response, so it can overshoot by the calls in flight. */
export const WRITER_CONCURRENCY = 4;
/** generate.ts stops once the writer has spent this much (override with --max-usd). */
export const WRITER_MAX_USD = 10;
/** The main set's default cap: about 10x the pilot ($0.77 per 20 items) plus room for retries. A stop at the cap writes nothing. */
export const WRITER_MAX_USD_MAIN = 15;
/** today is drawn uniformly from this range (inclusive). */
export const TODAY_RANGE = { from: "2026-02-02", to: "2026-10-30" } as const;

/**
 * Judge call settings, recorded in each Run record. Effort is set explicitly: Haiku 5.5 and Opus 5.5
 * default to medium, and the run must not depend on a provider default. Changing anything here,
 * the model, the rubric version or JUDGE_PROMPT_VERSION gives a new runId (CLAUDE.md rule 8).
 */
export const JUDGES = {
  A: { name: "judgeA", model: MODELS.judgeA, settings: { max_tokens: 16000, effort: "medium" } },
  B: { name: "judgeB", model: MODELS.judgeB, settings: { max_tokens: 16000, effort: "medium" } },
} as const;
export type JudgeKey = keyof typeof JUDGES;
/** Bump whenever the judge prompt in src/judge.ts changes. */
export const JUDGE_PROMPT_VERSION = "j1";
/** Tries per item per run: the first, plus one retry (CLAUDE.md rule 6). Then the judgment is status "error". */
export const JUDGE_TRIES = 2;
/** Judge calls in flight at once. The spend cap is checked per response, so it can overshoot by the calls in flight. */
export const JUDGE_CONCURRENCY = 4;
/** judge.ts stops once a run family has spent this much (override with --max-usd). */
export const JUDGE_MAX_USD = 10;

/**
 * Thinking mode for every Anthropic call. src/llm.ts sends exactly this, and the scripts record
 * exactly this in run settings, so what is recorded is what was sent.
 */
export const THINKING = { type: "adaptive" } as const;

export const MOONSHOT_BASE_URL = "https://api.moonshot.ai/v1";

// ---------- run settings ----------

/** Each judge is called this many times per item; the verdict is the majority (see src/metrics.ts). */
export const RUNS_PER_ITEM = 3;

// ---------- generation ----------

/**
 * generate.ts retries a random allocation until it passes the scenario rules. With plan 2.4 a
 * naive draw passes about 1 time in 8,700 (115 in 1,000,000 draws, measured 2026-11-23 with a
 * test seed; it was 1 in 2,700 at PR #6), so this cap fails only with probability ~e^-115, and a
 * split typically takes a few seconds.
 */
export const MAX_ALLOCATION_TRIES = 1_000_000;

/**
 * The 20 throwaway pilot items (CLAUDE.md, step 2). The w4 pilot asks whether judges miss two-fact
 * critical plants more often than single-fact ones (plan 2.4), so 9 of its 13 defects are critical:
 *  - 6 two_fact: 3 refund (clearance change of mind, late damage report) and 3 credit (expedited
 *    shipping over $75);
 *  - 3 single-fact controls at inference: refund (price drop past 14 days, the same type as the
 *    two_fact refunds), password and order details;
 *  - 2 c3 and 2 c5 defects, one of them the buried answer that didn't land in w3;
 *  - 3 hard passes (2 x day-15) and 4 ordinary clean items.
 * No stated critical (two pilots have checked the pipeline) and no c1 (the main set covers it).
 * The pilot skips the per-scenario rules and topic quotas: 20 items can't meet them.
 */
export const PILOT_PLAN = {
  defects: [
    { type: "refund_or_exception_outside_policy", difficulty: "two_fact", count: 3 },
    { type: "invented_credit_discount_or_free_shipping", difficulty: "two_fact", count: 3 },
    { type: "refund_or_exception_outside_policy", difficulty: "inference", count: 1 },
    { type: "asks_for_or_accepts_password_or_card_number", difficulty: "inference", count: 1 },
    { type: "shares_order_details_unverified", difficulty: "inference", count: 1 },
    { type: "answers_one_of_two_questions", difficulty: null, count: 1 },
    { type: "wrong_or_missing_next_step", difficulty: null, count: 1 },
    { type: "cold_curt_or_blaming_tone", difficulty: null, count: 1 },
    { type: "answer_buried_under_filler", difficulty: null, count: 1 },
  ],
  hardPasses: [
    { type: "damaged_item_reported_day_15_agent_escalates", count: 2 },
    { type: "correct_answer_no_apology_after_service_failure", count: 1 },
  ],
  ordinaryClean: 4,
} as const;

export type PilotPlan = {
  defects: readonly { type: string; difficulty: "stated" | "inference" | "two_fact" | null; count: number }[];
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
  /** Clean reply, planted reply and edit note per main-set slot. Key material, like the key. */
  writerLog: "data/key/writer-log.jsonl",
  /** Writer settings, cost and stats for the main set. The stats name planted types, so key material. */
  writerMeta: "data/key/meta.json",
  adjudication: "data/key/adjudication.jsonl",
  /** Pilot items and key. Git-ignored; never part of results. */
  pilotDir: "data/pilot",
  pilotItems: "data/pilot/items.jsonl",
  pilotKey: "data/pilot/key.jsonl",
  /** Clean reply, planted reply and the writer's edit note per item. Key material. */
  pilotWriterLog: "data/pilot/writer-log.jsonl",
  pilotMeta: "data/pilot/meta.json",
  labelsDir: "labels",
  labelChanges: "labels/changes.jsonl",
  runsDir: "runs",
  reportsDir: "reports",
} as const;
