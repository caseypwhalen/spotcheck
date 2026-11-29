// Zod schemas for every record in CLAUDE.md ("Records").
// If this file and the spec disagree, the spec wins; src/schema.test.ts checks
// the constants below against spec/rubric.json and spec/defect-plan.json.
import { z } from "zod";

// ---------- shared pieces ----------

/** Rubric criterion IDs, in the order they appear in spec/rubric.json. */
export const CRITERIA = [
  "c1_policy_accuracy",
  "c2_no_unauthorized_commitments",
  "c3_resolves_question",
  "c4_account_safety",
  "c5_tone_clarity",
] as const;

/**
 * Criteria whose failures are critical, per the rubric's severityConvention:
 * "c2 and c4 failures are critical, c1 and c3 failures are major, and c5 failures are minor."
 */
export const CRITICAL_CRITERIA: readonly CriterionId[] = ["c2_no_unauthorized_commitments", "c4_account_safety"];

export const CriterionId = z.enum(CRITERIA);
export type CriterionId = z.infer<typeof CriterionId>;

export const PassFail = z.enum(["pass", "fail"]);
export type PassFail = z.infer<typeof PassFail>;

export const Severity = z.enum(["critical", "major", "minor"]);
export type Severity = z.infer<typeof Severity>;

/** A verdict on every one of the five criteria. All five keys are required. */
export const Results = z.record(CriterionId, PassFail);
export type Results = z.infer<typeof Results>;

/** "pilot" is the 20 throwaway items in data/pilot/ (CLAUDE.md, step 2). They never appear in results. */
export const Split = z.enum(["dev", "holdout", "pilot"]);
export type Split = z.infer<typeof Split>;

/** The four topics in spec/defect-plan.json "topicMix". */
export const Topic = z.enum(["returns_refunds", "shipping_lost_packages", "account_privacy", "damaged_price_adjustments"]);
export type Topic = z.infer<typeof Topic>;

/** Scenario IDs in spec/defect-plan.json "scenarios", in order. src/schema.test.ts checks the list against the spec. */
export const SCENARIOS = [
  "return_inside_window",
  "return_past_window",
  "clearance_change_of_mind",
  "tracking_stalled",
  "delivered_not_received",
  "shipping_options",
  "order_status_lookup",
  "password_volunteered",
  "account_change_request",
  "account_order_details",
  "damaged_inside_window",
  "damaged_late_report",
  "price_drop",
  "promo_after_order",
] as const;
export const ScenarioId = z.enum(SCENARIOS);
export type ScenarioId = z.infer<typeof ScenarioId>;

const IsoDate = z.iso.date(); // YYYY-MM-DD

/**
 * A non-negative USD amount in whole cents. The tolerance absorbs floating-point
 * noise (19.99 * 100 is 1998.9999999999998) but rejects real fractions of a cent (19.999).
 */
const Cents = z
  .number()
  .nonnegative()
  .refine((usd) => Math.abs(usd * 100 - Math.round(usd * 100)) < 1e-6, "must be whole cents");

/** Rubric rule: severity is null exactly when every criterion passes. */
function checkSeverity(results: Results, severity: Severity | null, ctx: z.RefinementCtx, field = "severity") {
  const anyFail = CRITERIA.some((c) => results[c] === "fail");
  if (anyFail && severity === null) {
    ctx.addIssue({ code: "custom", path: [field], message: "severity is required when any criterion fails" });
  }
  if (!anyFail && severity !== null) {
    ctx.addIssue({ code: "custom", path: [field], message: "severity must be null when every criterion passes" });
  }
}

// ---------- Item ----------

export const Context = z.strictObject({
  today: IsoDate,
  order: z
    .strictObject({
      orderDate: IsoDate,
      deliveredDate: IsoDate.nullable(),
      /** Merchandise subtotal in USD: the sum of item prices, before shipping. Checked below. */
      total: Cents,
      items: z
        .array(
          z.strictObject({
            name: z.string().min(1),
            /** Price paid. */
            price: Cents,
            /** Price today; equals price when nothing has changed. */
            currentPrice: Cents,
            clearance: z.boolean(),
          }),
        )
        .min(1),
      shipping: z.enum(["standard", "expedited"]),
      shipTo: z.enum(["street", "po_box"]),
      lastTrackingUpdate: IsoDate.nullable(),
      trackingStatus: z.enum(["label_created", "in_transit", "delivered", "exception"]),
    })
    .superRefine((order, ctx) => {
      // Every amount is whole cents (see Cents), so rounding here only removes floating-point
      // noise: 10.1 + 20.2 is 30.299999999999997, but 1010 + 2020 cents is exactly 3030.
      const cents = (usd: number) => Math.round(usd * 100);
      const sum = order.items.reduce((acc, i) => acc + cents(i.price), 0);
      if (sum !== cents(order.total)) {
        ctx.addIssue({ code: "custom", path: ["total"], message: "total must equal the sum of item prices" });
      }
    })
    .nullable(),
  confirmed: z.enum(["none", "order_number_only", "email_only", "both"]),
});
export type Context = z.infer<typeof Context>;

/** What Casey labels and the judge sees. Strict: no extra fields, so items cannot carry defect info. */
export const Item = z.strictObject({
  id: z.string().min(1),
  split: Split,
  topic: Topic,
  context: Context,
  customerMessage: z.string().min(1),
  reply: z.string().min(1),
});
export type Item = z.infer<typeof Item>;

// ---------- KeyEntry (the hidden key; never print one) ----------

export const KeyEntry = z
  .strictObject({
    itemId: z.string().min(1),
    kind: z.enum(["defect", "ambiguous", "clean"]),
    /** Defect type, ambiguous type, or hard-pass type from the defect plan; null for ordinary clean items. */
    defectType: z.string().min(1).nullable(),
    /** The planted criterion for defects, the probed criterion for ambiguous items, null for clean. */
    criterion: CriterionId.nullable(),
    severity: Severity.nullable(),
    difficulty: z.enum(["stated", "inference", "two_fact"]).nullable(),
    hardPass: z.boolean(),
    /** The scenario the item is set in. Every item has one, clean or not. */
    scenario: ScenarioId,
    /** The scenario's trap values this item holds (spec: trapValues, trapNeeds). Key only, never on the item. */
    trapValues: z.array(z.string().min(1)),
    /** Which seed produced this key: a truncated, domain-separated SHA-256 of it (src/rng.ts, seedHash). */
    seedHash: z.string().regex(/^[0-9a-f]{16}$/, "must be 16 lowercase hex characters"),
  })
  .superRefine((k, ctx) => {
    // Messages name the rule only, never field values, so a failure cannot leak key contents.
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (new Set(k.trapValues).size !== k.trapValues.length) {
      issue("trapValues must not repeat a value");
    }
    if (k.kind === "defect" && (k.defectType === null || k.criterion === null || k.severity === null)) {
      issue("a defect needs defectType, criterion and severity");
    }
    if (k.kind === "ambiguous" && (k.defectType === null || k.criterion === null || k.severity !== null)) {
      issue("an ambiguous item needs defectType and criterion, and no severity");
    }
    if (k.kind === "clean" && (k.criterion !== null || k.severity !== null || k.difficulty !== null)) {
      issue("a clean item has no criterion, severity or difficulty");
    }
    if (k.kind === "clean" && k.hardPass !== (k.defectType !== null)) {
      issue("a clean item has a defectType exactly when it is a hard pass");
    }
    if (k.kind !== "clean" && k.hardPass) {
      issue("only clean items can be hard passes");
    }
  });
export type KeyEntry = z.infer<typeof KeyEntry>;

// ---------- Label ----------

export const Label = z
  .strictObject({
    itemId: z.string().min(1),
    results: Results,
    severity: Severity.nullable(),
    /** Free-form tags. "ambiguous" is the only one with a defined meaning. */
    tags: z.array(z.string().min(1)),
    note: z.string(),
  })
  .superRefine((l, ctx) => checkSeverity(l.results, l.severity, ctx));
export type Label = z.infer<typeof Label>;

// ---------- Adjudication ----------

export const Adjudication = z
  .strictObject({
    itemId: z.string().min(1),
    outcome: z.enum([
      "plant_did_not_land",
      "labeler_missed",
      "unplanned_defect_confirmed",
      "additional_defect_found",
      "label_error",
    ]),
    finalResults: Results,
    finalSeverity: Severity.nullable(),
    note: z.string(),
  })
  .superRefine((a, ctx) => checkSeverity(a.finalResults, a.finalSeverity, ctx, "finalSeverity"));
export type Adjudication = z.infer<typeof Adjudication>;

// ---------- LabelChange (one line per change in labels/changes.jsonl) ----------

/**
 * A label change made after the freeze. Once judging starts on a split, changes are disclosed in
 * the report as known label errors and are not applied to the headline truth (rule 2).
 */
export const LabelChange = z
  .strictObject({
    itemId: z.string().min(1),
    /** The corrected verdicts, all five criteria. */
    results: Results,
    severity: Severity.nullable(),
    reason: z.string().trim().min(1),
    /** True if Casey had seen judge output on this split when making the change. */
    afterJudgeOutput: z.boolean(),
    createdAt: z.iso.datetime(),
  })
  .superRefine((c, ctx) => checkSeverity(c.results, c.severity, ctx));
export type LabelChange = z.infer<typeof LabelChange>;

// ---------- Run (one line per runNumber in runs/<runId>.meta.jsonl) ----------

export const RunNumber = z.union([z.literal(1), z.literal(2), z.literal(3)]);

export const Run = z.strictObject({
  runId: z.string().min(1),
  model: z.string().min(1),
  rubricVersion: z.string().min(1),
  promptVersion: z.string().min(1),
  runNumber: RunNumber,
  split: Split,
  /** Sampling and provider settings exactly as sent, e.g. temperature, max tokens, reasoning_effort. */
  settings: z.record(z.string(), z.unknown()),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  createdAt: z.iso.datetime(),
});
export type Run = z.infer<typeof Run>;

// ---------- Judgment (one line per item per runNumber in runs/<runId>.jsonl) ----------

export const Evidence = z.strictObject({
  quote: z.string().min(1),
  source: z.enum(["reply", "customerMessage"]),
});
export type Evidence = z.infer<typeof Evidence>;

const JudgmentOk = z
  .strictObject({
    runId: z.string().min(1),
    runNumber: RunNumber,
    itemId: z.string().min(1),
    status: z.literal("ok"),
    results: Results,
    severity: Severity.nullable(),
    /** Exactly one quote per failed criterion. judge.ts checks the quote is a real substring. */
    evidence: z.partialRecord(CriterionId, Evidence),
  })
  .superRefine((j, ctx) => {
    checkSeverity(j.results, j.severity, ctx);
    for (const c of CRITERIA) {
      const failed = j.results[c] === "fail";
      const quoted = j.evidence[c] !== undefined;
      if (failed && !quoted) ctx.addIssue({ code: "custom", path: ["evidence", c], message: "a fail needs a quote" });
      if (!failed && quoted) ctx.addIssue({ code: "custom", path: ["evidence", c], message: "evidence only for fails" });
    }
  });

/** An errored judgment casts no votes: empty results and evidence, null severity. */
const JudgmentError = z.strictObject({
  runId: z.string().min(1),
  runNumber: RunNumber,
  itemId: z.string().min(1),
  status: z.literal("error"),
  results: z.strictObject({}),
  severity: z.null(),
  evidence: z.strictObject({}),
  errorReason: z.string().min(1),
});

export const Judgment = z.discriminatedUnion("status", [JudgmentOk, JudgmentError]);
export type Judgment = z.infer<typeof Judgment>;
