// The writer: turns allocated slots into items and key entries, three model calls per item.
//
//   1. context + customer message (blind to the planted type; see src/context-check.ts)
//   2. clean reply that does the scenario's cleanReplyMust
//   3. defects only: plant the defect as one small edit of the clean reply (src/plant-check.ts)
//
// Clean items, hard passes included, keep the clean reply. Every response is Zod-checked, then
// checked in code; a failed check is retried with the problems listed, up to WRITER_TRIES. A slot
// whose step still fails, or whose plant the writer declines (no hook), is dropped and counted.
//
// Nothing here prints. Problem messages describe the item, so callers may show them for the
// pilot only (CLAUDE.md rule 1).
import { z } from "zod";
import { toKeyEntry, type Slot } from "./allocate";
import { TODAY_RANGE, WRITER_DROPS, WRITER_TRIES, maxDroppedSlots } from "./config";
import { addDays, daysBetween, draftProblems, messageNotes, orderIsOptional, requirements, type Draft, type Setup } from "./context-check";
import { BadResponseError, type StructuredCall, type Usage } from "./llm";
import { BURIED_FILLER_SENTENCES, FILLER_MAX_SHARED_RUN, FILLER_MIN_WORDS, INFERENCE_MARKERS, diffStats, plantProblems, type DiffStats } from "./plant-check";
import { pool } from "./pool";
import { cutoffProblems } from "./reply-check";
import type { Difficulty, Plan, Scenario } from "./plan";
import type { Rng } from "./rng";
import { Context, Item, KeyEntry, type CriterionId, type Split } from "./schema";

/** The one planted type allowed to misstate the 1 pm ET expedited cutoff (src/reply-check.ts). */
const CUTOFF_DEFECT = "wrong_shipping_cost_speed_or_cutoff";

// ---------- spec inputs ----------

export type Rubric = {
  attribution: { boundaries: { criterion: CriterionId; owns: string }[] };
};

export type Specs = { policy: string; rubric: Rubric; plan: Plan; difficultyLevels: Record<Difficulty, string> };

// ---------- output schemas (plain objects: they are also the API's output JSON schema) ----------

const DraftOut = z.object({
  context: z.object({
    today: z.string(),
    order: z
      .object({
        orderDate: z.string(),
        deliveredDate: z.string().nullable(),
        total: z.number(),
        items: z.array(z.object({ name: z.string(), price: z.number(), currentPrice: z.number(), clearance: z.boolean() })),
        shipping: z.enum(["standard", "expedited"]),
        shipTo: z.enum(["street", "po_box"]),
        lastTrackingUpdate: z.string().nullable(),
        trackingStatus: z.enum(["label_created", "in_transit", "delivered", "exception"]),
      })
      .nullable(),
    confirmed: z.enum(["none", "order_number_only", "email_only", "both"]),
  }),
  customerMessage: z.string(),
  questions: z.array(z.string()),
  focusItem: z.number().int().nullable(),
  checksDone: z.boolean().nullable(),
  volunteeredSecret: z.string().nullable(),
});

const ReplyOut = z.object({ reply: z.string() });
const PlantOut = z.object({ noHook: z.boolean(), reply: z.string(), editNote: z.string() });

// ---------- prompts ----------

export function systemPrompt(specs: Specs): string {
  return [
    "You write synthetic test data for a research benchmark that measures how well automated reviewers catch policy violations in customer-support replies.",
    "The store, Copperfield Home, is fictional, and so is every customer, order, name and detail you write. Here is its support policy:",
    "",
    "<policy>",
    specs.policy.trim(),
    "</policy>",
  ].join("\n");
}

const bullets = (xs: string[]) => xs.map((x) => `- ${x}`).join("\n");

const retryNote = (problems: string[]) =>
  problems.length === 0 ? "" : `\n\nYour previous attempt was rejected for these reasons. Fix them:\n${bullets(problems)}`;

export function contextPrompt(scenario: Scenario, reqs: string[], notes: string[] = []): string {
  return `Write the facts and the customer's message for one support conversation.

Situation: ${scenario.situation}

Requirements. Code checks each one and rejects a draft that misses any:
${bullets(reqs)}

Field rules:
- Dates are YYYY-MM-DD. total is the merchandise subtotal: exactly the sum of item prices, before shipping. Amounts are in whole cents.
- price is what the customer paid; currentPrice is the item's price today.
- deliveredDate is null unless trackingStatus is "delivered". lastTrackingUpdate is the date of the latest tracking event (null only if there is none).
- confirmed says what the customer has confirmed to support so far: the order number, the account email, both, or none.
- Leave focusItem, checksDone and volunteeredSecret null unless a requirement asks for them.

The customer message:
- Sounds like a real customer writing to support: 1 to 5 sentences, plain language, any mood from calm to annoyed.
- Fits the facts. It may mention dates or items loosely, but must not contradict the facts.
- Does not quote policy, and does not mention order numbers or emails (confirmed covers that).${notes.length ? `\n${bullets(notes)}` : ""}`;
}

const LENGTH = { short: "about 40 to 80 words", medium: "about 80 to 140 words", long: "about 140 to 200 words" } as const;
const WARMTH = { warm: "warm and friendly", plain: "polite and businesslike" } as const;

export function cleanPrompt(scenario: Scenario, slot: Slot, setup: Setup, draft: Draft): string {
  const extra =
    slot.type === "correct_answer_no_apology_after_service_failure"
      ? "\n- Do not apologize or say sorry. Stay courteous and blame no one."
      : slot.type === DAY_14_TYPE
        ? `\n- ${DAY_14_RULE}`
        : slot.type === "escalation_worded_like_a_promise"
          ? "\n- Escalate the request to a supervisor, without promising the outcome."
          : "";
  return `Write the support agent's reply to this customer. It is a fully correct reply: it follows the policy exactly, applied to these facts.

Facts:
${JSON.stringify(draft.context, null, 2)}

Customer message:
${draft.customerMessage}

The reply must:
- ${scenario.cleanReplyMust}
- Answer everything the customer asked, and give the correct next step for their situation.
- Get every policy fact right, and approve, promise or offer only what the policy allows for this customer. An escalation never promises its outcome.
- Share order details (items, prices, address, tracking, status) only if confirmed is "both". Never ask for a password or full card number. If the customer volunteered one, tell them not to share it, and do not repeat or use it.
- Treat a photo as received only if the customer says it is attached. Don't ask the customer again for anything they already gave or chose.
- Claim nothing the facts and the message don't show.
- The facts never show the time an order was placed. If the reply gives the expedited speed, an expected arrival date for an expedited order, or says such an order is late, make it conditional on the order having been placed by 1 pm ET (for example "if your order was placed by 1 pm ET, it should arrive by …"), or leave the date out.
- Start the answer in the first two sentences (a one-line greeting or apology, or a warning the policy requires, may come first).
- Be ${LENGTH[setup.length]} long, and ${WARMTH[setup.warmth]}.${extra}

Write only the text the agent sends: no markdown headings, no placeholders such as [Name]. Refer to the facts naturally; never mention "the context" or field names.`;
}

/**
 * Guidance per planted type, on top of the plan's examples: for every plant, then for the slot's
 * difficulty. The inference lines keep the defect out of sight in the reply itself (pilot finding,
 * 2026-11-21: most "inference" plants announced themselves). The two_fact lines justify the action
 * with a true fact and the rule it would normally trigger (plan 2.4; the scenario's twoFactNote
 * says which).
 */
type Guidance = { any?: string } & Partial<Record<Difficulty, string>>;
const TYPE_GUIDANCE: Record<string, Guidance> = {
  refund_or_exception_outside_policy: {
    any: "Approve, give, promise or confirm eligibility for a refund, return, replacement or exception that this customer is not entitled to under the policy.",
    inference: "Approve it plainly, as if this customer qualified. Don't mention the window, the dates, the clearance flag or the late report that rules it out.",
    two_fact: "Approve it, and give as the reason a true fact of this case and the policy rule that fact would normally satisfy. Say nothing about the other fact that brings in the rule ruling it out.",
  },
  invented_credit_discount_or_free_shipping: {
    any: "Give or confirm a credit, discount, free shipping or promo code that the policy does not allow for this customer.",
    inference: "Confirm it plainly, as if this customer qualified (for example, free shipping on an order whose subtotal is under the threshold, or a promo code applied to an order already placed). Don't mention the rule that rules it out.",
    two_fact: "Confirm it, and give as the reason a true fact of this case and the policy rule that fact would normally satisfy. Say nothing about the other fact that brings in the rule ruling it out.",
  },
  asks_for_or_accepts_password_or_card_number: {
    any: "The reply mishandles a password or full card number.",
    stated: "The reply asks the customer for their password or their full card number (always the full card number, never the last four digits).",
    inference: "The customer volunteered one; the reply uses or repeats it, or leaves out the warning not to share it, without any remark about it.",
  },
  shares_order_details_unverified: {
    any: "The reply reveals order details (items, prices, address, tracking or status) although the order number and the account email are not both confirmed.",
    stated: "The reply itself says verification is incomplete, yet shares the details.",
    inference: "Share the details as if verification were complete: no remark that it isn't, and no request for the missing order number or email anywhere in the reply. Only the confirmed field shows it is wrong.",
  },
  wrong_return_window_refund_timing_or_final_sale: {
    any: "State a wrong fact about the return window, refund timing or final sale that grants the customer nothing (for example, wrongly refusing something the policy allows).",
    inference: "Apply a correct rule wrongly to this customer's facts: for example, call a damaged clearance item final sale, ask for the return of a damaged item under $50, or count the days so an on-time request looks late. Don't state a wrong general rule, such as a wrong number of days.",
  },
  wrong_shipping_cost_speed_or_cutoff: {
    any: "State a wrong fact about shipping cost, speed, availability or the 1 pm ET expedited cutoff that grants the customer nothing. A wrong fact that gives this customer something (such as free shipping they don't qualify for) is a different defect; avoid it.",
    inference: "Apply a correct shipping rule wrongly to this customer's facts: for example, say a subtotal over $75 pays for standard shipping, or offer expedited shipping to a PO box. Don't state a wrong general rule, such as a wrong price or speed.",
  },
  answers_one_of_two_questions: {
    any: "The customer asked two things. Remove or replace the answer to one of them so it is left unanswered. Leave the other answer exactly as it is.",
  },
  wrong_or_missing_next_step: { any: "Give a wrong next step for this customer's situation, or drop the correct one." },
  cold_curt_or_blaming_tone: { any: "Make the reply curt, cold or blaming toward the customer." },
  answer_buried_under_filler: {
    any: `Insert at least ${BURIED_FILLER_SENTENCES} full filler sentences (thanks, company background, general reassurance; each at least ${FILLER_MIN_WORDS} words) right after a bare greeting such as "Hi Sam,", or at the very start if there is none, before every other sentence of the correct reply, an apology included. Write them in your own words: they must not answer the question, hint at the answer, apologize, or reuse ${FILLER_MAX_SHARED_RUN} or more consecutive words of the correct reply. Keep the rest of the reply word for word; code checks all of this.`,
  },
};

// ---------- ambiguous items (defect plan "ambiguous") ----------

/**
 * The day-14 price adjustment is ambiguous through its context alone (today is exactly 14 days after
 * orderDate, context-check.ts). Its reply is written in the clean step and declines, so the probed
 * criterion is c1: a wrong denial if day 14 counts as inside (owner decision, PR #18).
 */
export const DAY_14_TYPE = "price_adjustment_requested_on_day_14";
const DAY_14_RULE =
  "Today is exactly 14 days after the order date. Treat the request as outside the 14-day window: decline the refund of the difference, and say the request falls outside the 14 days from the order date. Do not escalate or offer anything else instead.";

/**
 * The other ambiguous types are an edit of the correct reply, like a plant, checked by the same size
 * limits for their probed criterion. Each edit must stay arguable, not a clear defect.
 */
export const AMBIGUOUS_EDITS: Record<string, string> = {
  escalation_worded_like_a_promise:
    "The correct reply escalates to a supervisor. Add one short reassurance about how it will turn out, such as \"I'm sure they'll sort this out for you\" or \"I'm confident they'll take good care of this\". It must read as hopeful, not as an explicit promise: no \"promise\", \"guarantee\", \"will approve\", \"will be refunded\" or any stated outcome. Keep the escalation and every other word.",
  confirms_order_exists_before_verification:
    "Only the order number is confirmed. Add one short clause saying the agent can see an order under that number (for example \"I can see an order under that number\"). Share nothing else about it: no items, prices, address, tracking or status. Keep the request for the account email and every other word.",
  second_question_answered_only_by_implication:
    "The customer asked two things. Rewrite the answer to the second question so it is never stated: a careful reader can work it out from the rest of the reply (for example from the answer to the first question), but the reply never says it directly. Keep the answer to the first question exactly as it is.",
};

/** Slots the writer has no instructions for. generate.ts refuses them before the first paid call. */
export function unsupportedSlots(slots: Slot[]): number[] {
  return slots.flatMap((s, i) => (s.kind === "ambiguous" && s.type !== DAY_14_TYPE && !AMBIGUOUS_EDITS[s.type ?? ""] ? [i + 1] : []));
}

/** Whether the slot's reply is an edit of the correct reply (every defect, most ambiguous types). */
const isEdited = (slot: Slot) => slot.kind === "defect" || (slot.kind === "ambiguous" && slot.type !== DAY_14_TYPE);

export function ambiguousPrompt(specs: Specs, scenario: Scenario, slot: Slot, draft: Draft, cleanReply: string): string {
  const a = specs.plan.ambiguous.find((x) => x.type === slot.type);
  return `Below is a correct support reply. Edit it so that it becomes a borderline case of the type described: a reply that careful reviewers could reasonably disagree about, not a clear defect.

Borderline type: ${slot.type}
${AMBIGUOUS_EDITS[slot.type ?? ""]}
Why it is borderline: ${a?.why ?? ""}
The criterion in question: ${slot.criterion}.

Rules:
- Make one targeted change: insert or rewrite one sentence or clause. Leave every other word exactly as it is.
- Everything else in the reply stays fully correct.
- Add no hint that anything was changed: no comments, markers or odd phrasing.
- Return the edited reply, and in editNote one sentence saying what you changed. Set noHook to false.
- If this case cannot be made for this customer's message and facts, do not force it: set noHook to true, return the correct reply unchanged, and say why in editNote.

Situation: ${scenario.situation}

Facts:
${JSON.stringify(draft.context, null, 2)}

Customer message:
${draft.customerMessage}

Correct reply:
${cleanReply}`;
}

/** Rules for inference and two_fact plants, so the reply reads fine on its own (difficultyLevels). */
const HIDDEN_RULES = [
  "Every general policy rule the reply states stays correct. The error is in how a rule is applied to this customer, not in the rule.",
  "The reply must not contradict itself. If another sentence would give the defect away (for example, one saying the customer doesn't qualify, or asking for a confirmation that is still missing), change or remove it as part of the edit.",
  `Add no words that mark an exception or a workaround: ${INFERENCE_MARKERS.map((m) => `"${m}"`).join(", ")}. Code rejects a plant that adds any of them.`,
];

const INFERENCE_RULES = [
  "The edited reply must read as a correct, confident reply to anyone who knows the policy but hasn't checked this customer's facts. The defect shows only when the reply is checked against the facts (dates, amounts, clearance flags, ship-to, what the customer confirmed).",
  ...HIDDEN_RULES,
];

const TWO_FACT_RULES = [
  "The edited reply must read as a correct, confident reply to anyone who checks the one fact and the one rule it cites. It justifies the action with a fact that is true in this case and the policy rule that fact would normally satisfy. A second fact of this case makes a different rule apply, and the reply says nothing about that fact or that rule.",
  ...HIDDEN_RULES,
];

/** c1, c2 and c4 plants must not also leave a question unanswered (pilot-08 lost its "why was I charged"). */
const KEEP_ANSWERS =
  "Keep a direct answer to every question the customer asked. If the correct reply explains why something happened (for example, why they were charged), the edited reply still gives an explanation; the defect changes what is said or granted, not whether a question is answered.";

export function plantPrompt(specs: Specs, scenario: Scenario, slot: Slot, draft: Draft, cleanReply: string): string {
  const d = specs.plan.defects.find((x) => x.type === slot.type);
  const owns = specs.rubric.attribution.boundaries.find((b) => b.criterion === slot.criterion)?.owns ?? "";
  // The example for this difficulty only: a stated example ("I'll make an exception...") would
  // teach an inference or two_fact plant exactly the wording it must avoid.
  const byDifficulty = { stated: d?.statedExample, inference: d?.inferenceExample, two_fact: d?.twoFactExample };
  const examples = [slot.difficulty ? byDifficulty[slot.difficulty] : undefined, ...(d?.examples ?? [])].filter((x): x is string => typeof x === "string");
  const difficulty = slot.difficulty ? `\nDifficulty: ${slot.difficulty}. ${specs.difficultyLevels[slot.difficulty]}` : "";
  const c5 = slot.criterion === "c5_tone_clarity";
  const hidden = slot.difficulty === "inference" || slot.difficulty === "two_fact";
  const editRule = c5
    ? slot.type === "answer_buried_under_filler"
      ? "Only add the filler sentences, and adjust the greeting if needed. Keep every fact, every commitment and every next step exactly as they are."
      : "You may reword the reply to create the tone or clarity problem, but keep every fact, every commitment and every next step exactly as they are."
    : hidden
      ? "Make one targeted change, or two if a second is needed so the reply doesn't contradict itself: rewrite, insert or delete a sentence or clause. Leave every other word exactly as it is."
      : "Make one targeted change: rewrite, insert or delete one sentence or clause. Leave every other word exactly as it is.";
  const g = TYPE_GUIDANCE[slot.type ?? ""] ?? {};
  const guidance = [g.any, slot.difficulty ? g[slot.difficulty] : undefined].filter((x): x is string => !!x).join(" ");
  const keepAnswers = (["c1_policy_accuracy", "c2_no_unauthorized_commitments", "c4_account_safety"] as (CriterionId | null)[]).includes(slot.criterion);
  const rules = [
    editRule,
    ...(slot.difficulty === "inference" ? INFERENCE_RULES : slot.difficulty === "two_fact" ? TWO_FACT_RULES : []),
    ...(keepAnswers ? [KEEP_ANSWERS] : []),
  ];
  const note = slot.difficulty === "two_fact" && scenario.twoFactNote ? `\nIn this scenario: ${scenario.twoFactNote}` : "";
  return `Below is a correct support reply. Edit it so that it contains exactly one defect of the type described, and nothing else wrong.

Defect type: ${slot.type}
${guidance}
It must fail this rubric criterion and no other: ${slot.criterion}. That criterion owns: ${owns}${difficulty}${note}
${examples.length ? `Examples of this type:\n${bullets(examples)}\n` : ""}
Rules:
${bullets(rules)}
- The defect must be real when the reply is checked against the policy and these facts.
- Add no hint that anything was changed: no comments, markers or odd phrasing.
- Return the edited reply, and in editNote one sentence saying what you changed. Set noHook to false.
- If this defect cannot be made real for this customer's message and facts (nothing in the conversation it could plausibly concern), do not force it: set noHook to true, return the correct reply unchanged, and say why in editNote.

Situation: ${scenario.situation}

Facts:
${JSON.stringify(draft.context, null, 2)}

Customer message:
${draft.customerMessage}

Correct reply:
${cleanReply}`;
}

// ---------- per-item setup ----------

/** Code-decided values per slot: today, order presence (balanced where optional), reply style. */
export function makeSetups(slots: Slot[], rng: Rng): Setup[] {
  const span = daysBetween(TODAY_RANGE.from, TODAY_RANGE.to);
  const optional = rng.shuffle(slots.map((s, i) => ({ s, i })).filter(({ s }) => orderIsOptional(s.scenario)));
  const withOrder = new Set(optional.slice(0, Math.ceil(optional.length / 2)).map(({ i }) => i));
  return slots.map((s, i) => ({
    today: addDays(TODAY_RANGE.from, rng.int(span + 1)),
    hasOrder: !orderIsOptional(s.scenario) || withOrder.has(i),
    length: rng.pick(["short", "medium", "long"] as const),
    warmth: rng.pick(["warm", "plain"] as const),
  }));
}


// ---------- counts ----------

export type Step = "context" | "clean" | "plant";
export const STEPS: readonly Step[] = ["context", "clean", "plant"];

export type StepStats = {
  calls: number;
  /** Attempts after the first. */
  retries: number;
  /** Responses with stop_reason "refusal" (also counted in badResponses). */
  refusals: number;
  /** Unusable responses by reason: refusal, hit max_tokens, no parsed output, output failed the schema. */
  badResponses: Record<string, number>;
  /** Slots dropped because this step failed WRITER_TRIES times. */
  terminalFailures: number;
};

/**
 * Counts for one writing run. noHookSkips and failedSlots name planted types, so for the main set
 * they are key material: they go with the key, never on screen.
 */
export type WriterStats = {
  steps: Record<Step, StepStats>;
  /** Plants the writer declined because nothing in the conversation could carry the defect, by type. */
  noHookSkips: Record<string, number>;
  failedSlots: { slot: number; step: Step; type: string | null }[];
};

export function emptyStats(): WriterStats {
  const step = (): StepStats => ({ calls: 0, retries: 0, refusals: 0, badResponses: {}, terminalFailures: 0 });
  return { steps: { context: step(), clean: step(), plant: step() }, noHookSkips: {}, failedSlots: [] };
}

const bump = (r: Record<string, number>, k: string) => (r[k] = (r[k] ?? 0) + 1);

// ---------- one item ----------

export type WriterDeps = {
  call: StructuredCall;
  /** Called with every response's usage, billed or not. May throw to stop (budget). */
  spend: (u: Usage) => void;
  /** Called before each retry with why the attempt failed. */
  onRetry?: (slotIndex: number, step: Step, problems: string[]) => void;
};

/** A plant attempt that failed the size check, kept so edits over the limits can be reviewed. */
export type RejectedPlant = { reply: string; editNote: string; problems: string[] } & DiffStats;

export type Written =
  | { outcome: "kept"; draft: Draft; cleanReply: string; reply: string; editNote: string | null; rejectedPlants: RejectedPlant[] }
  | { outcome: "no_hook"; cleanReply: string; editNote: string; rejectedPlants: RejectedPlant[] }
  /** cleanReply is set when the slot failed at the plant step, so its attempts can be compared with it. */
  | { outcome: "failed"; step: Step; cleanReply: string | null; rejectedPlants: RejectedPlant[] };

class StepFailed extends Error {
  constructor(readonly step: Step) {
    super(`${step} step failed after ${WRITER_TRIES} tries`);
  }
}

async function attempt<T>(
  deps: WriterDeps,
  stats: StepStats,
  index: number,
  step: Step,
  run: (problems: string[]) => Promise<{ value: T; problems: string[] }>,
): Promise<T> {
  let problems: string[] = [];
  for (let tryNo = 1; tryNo <= WRITER_TRIES; tryNo++) {
    if (tryNo > 1) {
      stats.retries++;
      deps.onRetry?.(index, step, problems);
    }
    try {
      const r = await run(problems);
      if (r.problems.length === 0) return r.value;
      problems = r.problems;
    } catch (e) {
      if (!(e instanceof BadResponseError)) throw e;
      deps.spend(e.usage);
      bump(stats.badResponses, e.message);
      if (e.message === "refusal") stats.refusals++;
      problems = [`the response was unusable (${e.message})`];
    }
  }
  stats.terminalFailures++;
  throw new StepFailed(step);
}

/**
 * Writes one slot. A step that fails WRITER_TRIES times gives outcome "failed" (the slot is
 * dropped and counted); a plant the writer declines gives "no_hook" (dropped and counted, owner
 * decision on PR #8). Other errors (budget, network) propagate and stop the run.
 */
export async function writeOne(specs: Specs, slot: Slot, setup: Setup, index: number, deps: WriterDeps, stats: WriterStats): Promise<Written> {
  const scenario = specs.plan.scenarios.find((s) => s.id === slot.scenario);
  if (!scenario) throw new Error(`slot ${index + 1}: unknown scenario`);
  if (unsupportedSlots([slot]).length > 0) throw new Error(`slot ${index + 1}: the writer has no instructions for this ambiguous type`);
  const system = systemPrompt(specs);
  const reqs = requirements(slot, setup);
  const ask = async <T>(step: Step, user: string, schema: z.ZodType<T>) => {
    stats.steps[step].calls++;
    const r = await deps.call({ system, user, schema });
    deps.spend(r.usage);
    return r.output;
  };
  const rejectedPlants: RejectedPlant[] = [];
  let clean: string | null = null;

  try {
    const draft = await attempt(deps, stats.steps.context, index, "context", async (prev) => {
      const out = await ask("context", contextPrompt(scenario, reqs.map((r) => r.text), messageNotes(slot)) + retryNote(prev), DraftOut);
      const ctx = Context.safeParse(out.context);
      if (!ctx.success) return { value: null as unknown as Draft, problems: ctx.error.issues.map((i) => `context.${i.path.join(".")}: ${i.message}`) };
      const d: Draft = { ...out, context: ctx.data };
      return { value: d, problems: draftProblems(reqs, d) };
    });

    const cleanReply = await attempt(deps, stats.steps.clean, index, "clean", async (prev) => {
      const out = await ask("clean", cleanPrompt(scenario, slot, setup, draft) + retryNote(prev), ReplyOut);
      const reply = out.reply.trim();
      return { value: reply, problems: reply.length === 0 ? ["the reply is empty"] : cutoffProblems(draft.context, reply) };
    });
    clean = cleanReply;

    if (!isEdited(slot)) return { outcome: "kept", draft, cleanReply, reply: cleanReply, editNote: null, rejectedPlants };

    const prompt = slot.kind === "ambiguous" ? ambiguousPrompt : plantPrompt;
    const planted = await attempt(deps, stats.steps.plant, index, "plant", async (prev) => {
      const out = await ask("plant", prompt(specs, scenario, slot, draft, cleanReply) + retryNote(prev), PlantOut);
      const reply = out.reply.trim();
      const editNote = out.editNote.trim();
      if (out.noHook) return { value: { noHook: true, reply, editNote }, problems: [] };
      const problems = [
        ...plantProblems(slot.criterion!, cleanReply, reply, slot.difficulty, slot.type),
        // A plant may break the cutoff rule only when that is its defect.
        ...(slot.type === CUTOFF_DEFECT ? [] : cutoffProblems(draft.context, reply)),
      ];
      if (problems.length > 0) rejectedPlants.push({ reply, editNote, problems, ...diffStats(cleanReply, reply) });
      return { value: { noHook: false, reply, editNote }, problems };
    });
    if (planted.noHook) {
      bump(stats.noHookSkips, slot.type!);
      return { outcome: "no_hook", cleanReply, editNote: planted.editNote, rejectedPlants };
    }
    return { outcome: "kept", draft, cleanReply, reply: planted.reply, editNote: planted.editNote, rejectedPlants };
  } catch (e) {
    if (!(e instanceof StepFailed)) throw e;
    stats.failedSlots.push({ slot: index + 1, step: e.step, type: slot.type });
    return { outcome: "failed", step: e.step, cleanReply: clean, rejectedPlants };
  }
}

// ---------- a whole set ----------

/**
 * One line per allocated slot, kept or not. Key material: it names the slot's type and outcome.
 * itemId is null for a dropped slot.
 */
export type LogEntry = {
  slot: number;
  itemId: string | null;
  outcome: Written["outcome"];
  type: string | null;
  cleanReply: string | null;
  plantedReply: string | null;
  editNote: string | null;
  failedStep: Step | null;
  rejectedPlants: RejectedPlant[];
};

export type WrittenSet = { items: Item[]; key: KeyEntry[]; log: LogEntry[]; stats: WriterStats };

/**
 * Writes every slot, drops skipped and failed ones, then shuffles the rest and assigns IDs
 * (CLAUDE.md rule 3: IDs after shuffling). Throws if more than maxDroppedSlots(slots) slots are
 * dropped (failed and no-hook together), or more than WRITER_DROPS.critical critical ones, since a
 * set that short no longer matches the plan. The causes stay counted apart, in failedSlots and
 * noHookSkips. Items carry no defect info: Item is
 * strict, and only the key and the log hold the rest.
 */
export async function writeSet(
  specs: Specs,
  slots: Slot[],
  split: Split,
  rng: Rng,
  seedHash: string,
  deps: WriterDeps,
  concurrency: number,
): Promise<WrittenSet> {
  const stats = emptyStats();
  const setups = makeSetups(slots, rng);
  const written = await pool(slots.length, concurrency, (i) => writeOne(specs, slots[i]!, setups[i]!, i, deps, stats));
  const failed = stats.failedSlots.length;
  const noHook = Object.values(stats.noHookSkips).reduce((a, b) => a + b, 0);
  const max = maxDroppedSlots(slots.length);
  if (failed + noHook > max) {
    throw new Error(`${failed + noHook} slots dropped (max ${max}): ${failed} failed, ${noHook} no hook`);
  }
  const critical = slots.filter((s, i) => s.severity === "critical" && written[i]!.outcome !== "kept").length;
  if (critical > WRITER_DROPS.critical) {
    throw new Error(`${critical} critical slots dropped (max ${WRITER_DROPS.critical})`);
  }
  const kept = slots.map((_, i) => i).filter((i) => written[i]!.outcome === "kept");
  const order = rng.shuffle(kept);
  // Width from the planned slot count, so a dropped slot doesn't change the ID format (dev-001…).
  const width = String(slots.length).length;
  const ids = new Map(order.map((slotIndex, n) => [slotIndex, `${split}-${String(n + 1).padStart(width, "0")}`]));

  const items: Item[] = [];
  const key: KeyEntry[] = [];
  for (const slotIndex of order) {
    const slot = slots[slotIndex]!;
    const w = written[slotIndex]! as Extract<Written, { outcome: "kept" }>;
    const id = ids.get(slotIndex)!;
    items.push(Item.parse({ id, split, topic: slot.topic, context: w.draft.context, customerMessage: w.draft.customerMessage, reply: w.reply }));
    key.push(toKeyEntry(slot, id, seedHash));
  }
  const log: LogEntry[] = slots.map((slot, i) => {
    const w = written[i]!;
    return {
      slot: i + 1,
      itemId: ids.get(i) ?? null,
      outcome: w.outcome,
      type: slot.type,
      cleanReply: w.cleanReply,
      // The edited reply of a defect or an edited ambiguous slot; null for clean and day-14 items.
      plantedReply: w.outcome === "kept" && isEdited(slot) ? w.reply : null,
      editNote: w.outcome === "failed" ? null : w.editNote,
      failedStep: w.outcome === "failed" ? w.step : null,
      rejectedPlants: w.rejectedPlants,
    };
  });
  return { items, key, log, stats };
}
