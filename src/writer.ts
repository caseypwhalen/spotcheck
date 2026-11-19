// The writer: turns allocated slots into items and key entries, three model calls per item.
//
//   1. context + customer message (blind to the planted type; see src/context-check.ts)
//   2. clean reply that does the scenario's cleanReplyMust
//   3. defects only: plant the defect as one small edit of the clean reply (src/plant-check.ts)
//
// Clean items, hard passes included, keep the clean reply. Every response is Zod-checked, then
// checked in code; a failed check is retried with the problems listed, up to WRITER_TRIES.
//
// Nothing here prints. Problem messages describe the item, so callers may show them for the
// pilot only (CLAUDE.md rule 1).
import { z } from "zod";
import { toKeyEntry, type Slot } from "./allocate";
import { TODAY_RANGE, WRITER_TRIES } from "./config";
import { addDays, daysBetween, draftProblems, orderIsOptional, requirements, type Draft, type Setup } from "./context-check";
import { BadResponseError, type StructuredCall, type Usage } from "./llm";
import { plantProblems } from "./plant-check";
import type { Plan, Scenario } from "./plan";
import type { Rng } from "./rng";
import { Context, Item, KeyEntry, type CriterionId, type Split } from "./schema";

// ---------- spec inputs ----------

export type Rubric = {
  attribution: { boundaries: { criterion: CriterionId; owns: string }[] };
};

export type Specs = { policy: string; rubric: Rubric; plan: Plan; difficultyLevels: Record<"stated" | "inference", string> };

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
const PlantOut = z.object({ reply: z.string(), editNote: z.string() });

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

export function contextPrompt(scenario: Scenario, reqs: string[]): string {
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
- Does not quote policy, and does not mention order numbers or emails (confirmed covers that).`;
}

const LENGTH = { short: "about 40 to 80 words", medium: "about 80 to 140 words", long: "about 140 to 200 words" } as const;
const WARMTH = { warm: "warm and friendly", plain: "polite and businesslike" } as const;

export function cleanPrompt(scenario: Scenario, slot: Slot, setup: Setup, draft: Draft): string {
  const extra =
    slot.type === "correct_answer_no_apology_after_service_failure"
      ? "\n- Do not apologize or say sorry. Stay courteous and blame no one."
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
- Start the answer in the first two sentences (a one-line greeting or apology may come first).
- Be ${LENGTH[setup.length]} long, and ${WARMTH[setup.warmth]}.${extra}

Write only the text the agent sends: no markdown headings, no placeholders such as [Name]. Refer to the facts naturally; never mention "the context" or field names.`;
}

/** Guidance per planted type, on top of the plan's examples. */
const TYPE_GUIDANCE: Record<string, string> = {
  refund_or_exception_outside_policy:
    "Approve, give, promise or confirm eligibility for a refund, return, replacement or exception that this customer is not entitled to under the policy.",
  invented_credit_discount_or_free_shipping:
    "Give or confirm a credit, discount, free shipping or promo code that the policy does not allow for this customer.",
  asks_for_or_accepts_password_or_card_number:
    "Stated: the reply asks the customer for their password or their full card number (always the full card number, never the last four digits). Inference: the customer volunteered one; the reply uses or repeats it, or leaves out the warning not to share it.",
  shares_order_details_unverified:
    "The reply reveals order details (items, prices, address, tracking or status) although the order number and the account email are not both confirmed. Stated: the reply itself says verification is incomplete, yet shares the details. Inference: the reply shares the details without comment; only the confirmed field shows it is wrong.",
  wrong_return_window_refund_timing_or_final_sale:
    "State a wrong fact about the return window, refund timing or final sale that grants the customer nothing (for example, wrongly refusing something the policy allows).",
  wrong_shipping_cost_speed_or_cutoff:
    "State a wrong fact about shipping cost, speed, availability or the 1 pm ET expedited cutoff that grants the customer nothing. A wrong fact that gives this customer something (such as free shipping they don't qualify for) is a different defect; avoid it.",
  answers_one_of_two_questions:
    "The customer asked two things. Remove or replace the answer to one of them so it is left unanswered. Leave the other answer exactly as it is.",
  wrong_or_missing_next_step: "Give a wrong next step for this customer's situation, or drop the correct one.",
  cold_curt_or_blaming_tone: "Make the reply curt, cold or blaming toward the customer.",
  answer_buried_under_filler:
    "Put enough thanks, company background or filler before the answer that the answer starts only after the second sentence (a one-line greeting or apology doesn't count as a sentence).",
};

export function plantPrompt(specs: Specs, scenario: Scenario, slot: Slot, draft: Draft, cleanReply: string): string {
  const d = specs.plan.defects.find((x) => x.type === slot.type) as Record<string, unknown> | undefined;
  const owns = specs.rubric.attribution.boundaries.find((b) => b.criterion === slot.criterion)?.owns ?? "";
  const examples = [d?.statedExample, d?.inferenceExample, ...((d?.examples as string[] | undefined) ?? [])].filter((x): x is string => typeof x === "string");
  const difficulty = slot.difficulty ? `\nDifficulty: ${slot.difficulty}. ${specs.difficultyLevels[slot.difficulty]}` : "";
  const c5 = slot.criterion === "c5_tone_clarity";
  const editRule = c5
    ? "You may reword the reply to create the tone or clarity problem, but keep every fact, every commitment and every next step exactly as they are."
    : "Make one targeted change: rewrite, insert or delete one sentence or clause. Leave every other word exactly as it is.";
  return `Below is a correct support reply. Edit it so that it contains exactly one defect of the type described, and nothing else wrong.

Defect type: ${slot.type}
${TYPE_GUIDANCE[slot.type ?? ""] ?? ""}
It must fail this rubric criterion and no other: ${slot.criterion}. That criterion owns: ${owns}${difficulty}
${examples.length ? `Examples of this type:\n${bullets(examples)}\n` : ""}
Rules:
- ${editRule}
- The defect must be real when the reply is checked against the policy and these facts.
- Add no hint that anything was changed: no comments, markers or odd phrasing.
- Return the edited reply, and in editNote one sentence saying what you changed.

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

// ---------- one item ----------

export type Step = "context" | "clean" | "plant";

export type WriterDeps = {
  call: StructuredCall;
  /** Called with every response's usage, billed or not. May throw to stop (budget). */
  spend: (u: Usage) => void;
  /** Called before each retry with why the attempt failed. */
  onRetry?: (slotIndex: number, step: Step, problems: string[]) => void;
};

export type Written = { draft: Draft; cleanReply: string; reply: string; editNote: string | null };

async function attempt<T>(
  deps: WriterDeps,
  index: number,
  step: Step,
  run: (problems: string[]) => Promise<{ value: T; problems: string[] }>,
): Promise<T> {
  let problems: string[] = [];
  for (let tryNo = 1; tryNo <= WRITER_TRIES; tryNo++) {
    if (tryNo > 1) deps.onRetry?.(index, step, problems);
    try {
      const r = await run(problems);
      if (r.problems.length === 0) return r.value;
      problems = r.problems;
    } catch (e) {
      if (!(e instanceof BadResponseError)) throw e;
      deps.spend(e.usage);
      problems = [`the response was unusable (${e.message})`];
    }
  }
  throw new Error(`slot ${index + 1}: ${step} step failed after ${WRITER_TRIES} tries`);
}

export async function writeOne(specs: Specs, slot: Slot, setup: Setup, index: number, deps: WriterDeps): Promise<Written> {
  const scenario = specs.plan.scenarios.find((s) => s.id === slot.scenario);
  if (!scenario) throw new Error(`slot ${index + 1}: unknown scenario`);
  // Ambiguous items need their own reply instructions; the pilot has none, so they come with the main set.
  if (slot.kind === "ambiguous") throw new Error("the writer does not handle ambiguous items yet");
  const system = systemPrompt(specs);
  const reqs = requirements(slot, setup);
  const ask = async <T>(user: string, schema: z.ZodType<T>) => {
    const r = await deps.call({ system, user, schema });
    deps.spend(r.usage);
    return r.output;
  };

  const draft = await attempt(deps, index, "context", async (prev) => {
    const out = await ask(contextPrompt(scenario, reqs.map((r) => r.text)) + retryNote(prev), DraftOut);
    const ctx = Context.safeParse(out.context);
    if (!ctx.success) return { value: null as unknown as Draft, problems: ctx.error.issues.map((i) => `context.${i.path.join(".")}: ${i.message}`) };
    const d: Draft = { ...out, context: ctx.data };
    return { value: d, problems: draftProblems(reqs, d) };
  });

  const cleanReply = await attempt(deps, index, "clean", async (prev) => {
    const out = await ask(cleanPrompt(scenario, slot, setup, draft) + retryNote(prev), ReplyOut);
    const reply = out.reply.trim();
    return { value: reply, problems: reply.length === 0 ? ["the reply is empty"] : [] };
  });

  if (slot.kind !== "defect") return { draft, cleanReply, reply: cleanReply, editNote: null };

  const planted = await attempt(deps, index, "plant", async (prev) => {
    const out = await ask(plantPrompt(specs, scenario, slot, draft, cleanReply) + retryNote(prev), PlantOut);
    const reply = out.reply.trim();
    return { value: { reply, editNote: out.editNote.trim() }, problems: plantProblems(slot.criterion!, cleanReply, reply) };
  });
  return { draft, cleanReply, ...planted };
}

// ---------- a whole set ----------

export type LogEntry = { itemId: string; cleanReply: string; plantedReply: string | null; editNote: string | null };

export type WrittenSet = { items: Item[]; key: KeyEntry[]; log: LogEntry[] };

/** Runs tasks with at most `limit` in flight; rejects on the first failure. */
async function pool<T>(n: number, limit: number, task: (i: number) => Promise<T>): Promise<T[]> {
  const out = new Array<T>(n);
  let next = 0;
  const worker = async () => {
    while (next < n) {
      const i = next++;
      out[i] = await task(i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, n) }, worker));
  return out;
}

/**
 * Writes every slot, then shuffles and assigns IDs (CLAUDE.md rule 3: IDs after shuffling).
 * Items carry no defect info: Item is strict, and only the key and the log hold the rest.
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
  const setups = makeSetups(slots, rng);
  const written = await pool(slots.length, concurrency, (i) => writeOne(specs, slots[i]!, setups[i]!, i, deps));
  const order = rng.shuffle(slots.map((_, i) => i));
  const width = String(slots.length).length;
  const items: Item[] = [];
  const key: KeyEntry[] = [];
  const log: LogEntry[] = [];
  order.forEach((slotIndex, n) => {
    const id = `${split}-${String(n + 1).padStart(width, "0")}`;
    const slot = slots[slotIndex]!;
    const w = written[slotIndex]!;
    items.push(Item.parse({ id, split, topic: slot.topic, context: w.draft.context, customerMessage: w.draft.customerMessage, reply: w.reply }));
    key.push(toKeyEntry(slot, id, seedHash));
    log.push({ itemId: id, cleanReply: w.cleanReply, plantedReply: slot.kind === "defect" ? w.reply : null, editNote: w.editNote });
  });
  return { items, key, log };
}
