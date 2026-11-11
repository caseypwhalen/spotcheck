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
