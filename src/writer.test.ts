// A fake model stands in for the writer; nothing here reaches the network. Seeds are invented test values.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { Slot } from "./allocate";
import { MAX_ALLOCATION_TRIES, WRITER_DROPS, WRITER_TRIES, maxDroppedSlots } from "./config";
import { addDays } from "./context-check";
import { BadResponseError, envValue, type StructuredCall, type Usage } from "./llm";
import { ORDINARY_CLEAN, loadPlan } from "./plan";
import { CUTOFF_PROBLEM } from "./reply-check";
import { createRng, seedHash } from "./rng";
import { Context, Item, KeyEntry } from "./schema";
import {
  AMBIGUOUS_EDITS,
  DAY_14_TYPE,
  ambiguousPrompt,
  cleanPrompt,
  contextPrompt,
  emptyStats,
  makeSetups,
  plantPrompt,
  unsupportedSlots,
  writeOne,
  writeSet,
  type Specs,
  type WriterDeps,
} from "./writer";
import { allocateSplit } from "./allocate";

const file = (p: string) => new URL(`../${p}`, import.meta.url).pathname;
const plan = loadPlan(file("spec/defect-plan.json"));
const SPECS: Specs = {
  policy: readFileSync(file("spec/policy.md"), "utf8"),
  rubric: JSON.parse(readFileSync(file("spec/rubric.json"), "utf8")),
  plan,
  difficultyLevels: JSON.parse(readFileSync(file("spec/defect-plan.json"), "utf8")).difficultyLevels,
};
const HASH = seedHash("test-seed-not-the-real-one-0000000000");
const rng = () => createRng("test-seed-not-the-real-one-0000000000", "writer-test");

const DEFECT: Slot = {
  kind: "defect",
  type: "invented_credit_discount_or_free_shipping",
  difficulty: "inference",
  criterion: "c2_no_unauthorized_commitments",
  severity: "critical",
  hardPass: false,
  scenario: "promo_after_order",
  topic: "damaged_price_adjustments",
  trapValues: [],
  twoPart: false,
};
/** A major (non-critical) defect, for drop counts that the critical cap must not decide. */
const MAJOR: Slot = { ...DEFECT, type: "wrong_or_missing_next_step", difficulty: null, criterion: "c3_resolves_question", severity: "major" };
const CLEAN: Slot = { ...ORDINARY_CLEAN, scenario: "promo_after_order", topic: "damaged_price_adjustments", trapValues: [], twoPart: false };

const CLEAN_REPLY = "Thanks for asking. Promo codes can't be applied once an order has been placed, so I can't add this one to your order.";
const USAGE: Usage = { inputTokens: 100, outputTokens: 50 };

/** A valid promo_after_order draft for the today named in the prompt. */
function draftFor(prompt: string) {
  const today = /today is (\d{4}-\d{2}-\d{2})/.exec(prompt)![1]!;
  return {
    context: {
      today,
      order: {
        orderDate: addDays(today, -5),
        deliveredDate: null,
        total: 120,
        items: [{ name: "Oak tray", price: 120, currentPrice: 120, clearance: false }],
        shipping: "standard" as const,
        shipTo: "street" as const,
        lastTrackingUpdate: addDays(today, -3),
        trackingStatus: "in_transit" as const,
      },
      confirmed: "both" as const,
    },
    customerMessage: "I just ordered and then found the code SAVE10. Can you apply it?",
    questions: ["Can you apply the code?"],
    focusItem: null,
    checksDone: null,
    volunteeredSecret: null,
  };
}

type Handlers = { context?: (p: string, n: number) => unknown; clean?: (p: string, n: number) => unknown; plant?: (p: string, n: number) => unknown };

/** Routes each call by the start of its prompt. Handlers may throw (e.g. BadResponseError). */
function fake(h: Handlers = {}) {
  const counts = { context: 0, clean: 0, plant: 0 };
  const prompts: string[] = [];
  const call = (async (req: { user: string }) => {
    prompts.push(req.user);
    const step = req.user.startsWith("Write the facts") ? "context" : req.user.startsWith("Write the support agent") ? "clean" : "plant";
    const n = ++counts[step];
    const defaults = {
      context: (p: string) => draftFor(p),
      clean: () => ({ reply: CLEAN_REPLY }),
      plant: () => ({ noHook: false, reply: `${CLEAN_REPLY} I've added a 10% credit to your account instead.`, editNote: "added a credit" }),
    };
    const output = (h[step] ?? defaults[step])(req.user, n);
    return { output, usage: USAGE };
  }) as StructuredCall;
  return { call, counts, prompts };
}

const deps = (call: StructuredCall, extra: Partial<WriterDeps> = {}): WriterDeps => ({ call, spend: () => {}, ...extra });

describe("writeSet", () => {
  it("writes items with no defect info, IDs after shuffling, and a matching key and log", async () => {
    const f = fake();
    const set = await writeSet(SPECS, [DEFECT, CLEAN, CLEAN], "pilot", rng(), HASH, deps(f.call), 2);

    expect(set.items.map((i) => i.id)).toEqual(["pilot-1", "pilot-2", "pilot-3"]);
    for (const item of set.items) {
      expect(Item.parse(item)).toEqual(item);
      expect(Object.keys(item).sort()).toEqual(["context", "customerMessage", "id", "reply", "split", "topic"]);
    }
    expect(set.key.map((k) => k.itemId)).toEqual(set.items.map((i) => i.id));
    for (const k of set.key) expect(KeyEntry.parse(k)).toEqual(k);

    const defectKey = set.key.find((k) => k.kind === "defect")!;
    const defectItem = set.items.find((i) => i.id === defectKey.itemId)!;
    const defectLog = set.log.find((l) => l.itemId === defectKey.itemId)!;
    expect(defectItem.reply).toMatch(/credit/);
    expect(defectLog).toMatchObject({ cleanReply: CLEAN_REPLY, plantedReply: defectItem.reply, editNote: "added a credit" });
    for (const l of set.log.filter((x) => x.itemId !== defectKey.itemId)) expect(l).toMatchObject({ outcome: "kept", plantedReply: null, editNote: null });
    expect(set.log.map((l) => l.slot)).toEqual([1, 2, 3]);
    expect(set.stats.steps).toMatchObject({ context: { calls: 3, retries: 0 }, clean: { calls: 3 }, plant: { calls: 1 } });

    expect(f.counts).toEqual({ context: 3, clean: 3, plant: 1 });
  });

  it("shuffles before assigning IDs, so slot order doesn't survive into item order", async () => {
    const slots = [DEFECT, ...Array.from({ length: 9 }, () => CLEAN)];
    const set = await writeSet(SPECS, slots, "pilot", rng(), HASH, deps(fake().call), 4);
    expect(set.items.map((i) => i.id)[0]).toBe("pilot-01");
    expect(set.key[0]!.kind).toBe("clean"); // the defect was slot 1; with this seed it lands elsewhere
  });

  it("is deterministic for the same seed", async () => {
    const a = await writeSet(SPECS, [DEFECT, CLEAN, CLEAN], "pilot", rng(), HASH, deps(fake().call), 1);
    const b = await writeSet(SPECS, [DEFECT, CLEAN, CLEAN], "pilot", rng(), HASH, deps(fake().call), 3);
    expect(b.key).toEqual(a.key);
    expect(b.items.map((i) => i.context.today)).toEqual(a.items.map((i) => i.context.today));
  });

  it("never tells the context writer the planted type", async () => {
    const f = fake();
    await writeSet(SPECS, [DEFECT], "pilot", rng(), HASH, deps(f.call), 1);
    const contextPrompts = f.prompts.filter((p) => p.startsWith("Write the facts"));
    expect(contextPrompts).toHaveLength(1);
    expect(contextPrompts[0]).not.toContain(DEFECT.type);
    expect(contextPrompts[0]).not.toMatch(/defect|credit/i);
    // and the clean-reply prompt is the same for clean and defect slots
    const cleanPrompts = f.prompts.filter((p) => p.startsWith("Write the support agent"));
    expect(cleanPrompts[0]).not.toContain(DEFECT.type!);
  });

  it("retries a draft that misses a requirement, telling the writer why", async () => {
    const onRetry = vi.fn();
    const f = fake({ context: (p, n) => ({ ...draftFor(p), questions: n === 1 ? [] : ["q"] }) });
    const set = await writeSet(SPECS, [CLEAN], "pilot", rng(), HASH, deps(f.call, { onRetry }), 1);
    expect(onRetry).toHaveBeenCalledOnce();
    expect(set.stats.steps.context).toMatchObject({ calls: 2, retries: 1, refusals: 0, terminalFailures: 0 });
    expect(onRetry.mock.calls[0]![2].join()).toMatch(/exactly one question/);
    expect(f.prompts[1]).toMatch(/previous attempt was rejected[\s\S]*exactly one question/);
  });

  it("retries a context that fails the Context schema", async () => {
    const onRetry = vi.fn();
    const f = fake({
      context: (p, n) => {
        const d = draftFor(p);
        if (n === 1) d.context.order.total = 99; // not the sum of item prices
        return d;
      },
    });
    await writeSet(SPECS, [CLEAN], "pilot", rng(), HASH, deps(f.call, { onRetry }), 1);
    expect(onRetry.mock.calls[0]![2].join()).toMatch(/total/);
  });

  it("drops a slot whose plant changes too much WRITER_TRIES times, keeping the rejected text and sizes", async () => {
    const big = "Completely different. ".repeat(40).trim();
    const f = fake({ plant: () => ({ noHook: false, reply: big, editNote: "rewrote" }) });
    const set = await writeSet(SPECS, [DEFECT, CLEAN], "pilot", rng(), HASH, deps(f.call), 1);
    expect(f.counts.plant).toBe(WRITER_TRIES);
    expect(set.items.map((i) => i.id)).toEqual(["pilot-1"]);
    expect(set.key.map((k) => k.kind)).toEqual(["clean"]);
    expect(set.stats.steps.plant).toMatchObject({ calls: WRITER_TRIES, retries: WRITER_TRIES - 1, terminalFailures: 1 });
    expect(set.stats.failedSlots).toEqual([{ slot: 1, step: "plant", type: DEFECT.type }]);
    const entry = set.log.find((l) => l.slot === 1)!;
    expect(entry).toMatchObject({ itemId: null, outcome: "failed", failedStep: "plant", cleanReply: CLEAN_REPLY, plantedReply: null });
    expect(entry.rejectedPlants).toHaveLength(WRITER_TRIES);
    expect(entry.rejectedPlants[0]).toMatchObject({ reply: big, editNote: "rewrote", inserted: 80, hunks: 1 });
    expect(entry.rejectedPlants[0]!.problems.join()).toMatch(/words added/);
  });

  it("keeps rejected plant attempts on a slot whose later plant passes", async () => {
    const f = fake({
      plant: (_p, n) =>
        n === 1
          ? { noHook: false, reply: "Completely different. ".repeat(40).trim(), editNote: "too big" }
          : { noHook: false, reply: `${CLEAN_REPLY} I've added a 10% credit instead.`, editNote: "added a credit" },
    });
    const set = await writeSet(SPECS, [DEFECT], "pilot", rng(), HASH, deps(f.call), 1);
    expect(set.log[0]).toMatchObject({ outcome: "kept", itemId: "pilot-1", editNote: "added a credit" });
    expect(set.log[0]!.rejectedPlants.map((r) => r.editNote)).toEqual(["too big"]);
  });

  it("drops a plant the writer declines for lack of a hook, counted by type, without retrying", async () => {
    const onRetry = vi.fn();
    const f = fake({ plant: () => ({ noHook: true, reply: CLEAN_REPLY, editNote: "nothing to hang it on" }) });
    const set = await writeSet(SPECS, [DEFECT, CLEAN], "pilot", rng(), HASH, deps(f.call, { onRetry }), 1);
    expect(f.counts.plant).toBe(1);
    expect(onRetry).not.toHaveBeenCalled();
    expect(set.items).toHaveLength(1);
    expect(set.key[0]!.kind).toBe("clean");
    expect(set.stats.noHookSkips).toEqual({ [DEFECT.type!]: 1 });
    expect(set.stats.failedSlots).toEqual([]);
    expect(set.log.find((l) => l.slot === 1)).toMatchObject({ outcome: "no_hook", itemId: null, editNote: "nothing to hang it on" });
  });

  it("stops when more than maxDroppedSlots slots fail", async () => {
    const f = fake({ clean: () => ({ reply: "   " }) });
    const slots = Array.from({ length: maxDroppedSlots(4) + 1 }, () => CLEAN);
    await expect(writeSet(SPECS, slots, "pilot", rng(), HASH, deps(f.call), 2)).rejects.toThrow(/4 slots dropped \(max 3\): 4 failed, 0 no hook/);
    const ok = await writeSet(SPECS, slots.slice(1), "pilot", rng(), HASH, deps(fake({ clean: () => ({ reply: "   " }) }).call), 2);
    expect(ok.items).toHaveLength(0);
    expect(ok.stats.steps.clean.terminalFailures).toBe(3);
  });

  /**
   * Plant outcomes per defect slot, in slot order (run with concurrency 1): "fail" changes too much
   * WRITER_TRIES times, "skip" declines with no hook, "ok" plants a small edit.
   */
  function plantScript(plan: ("fail" | "skip" | "ok")[]) {
    let slot = 0;
    let tries = 0;
    return fake({
      plant: () => {
        const kind = plan[slot]!;
        tries++;
        if (kind !== "fail" || tries === WRITER_TRIES) [slot, tries] = [slot + 1, 0];
        if (kind === "fail") return { noHook: false, reply: "Completely different. ".repeat(40).trim(), editNote: "rewrote" };
        if (kind === "skip") return { noHook: true, reply: CLEAN_REPLY, editNote: "nothing to hang it on" };
        return { noHook: false, reply: `${CLEAN_REPLY} I've added a 10% credit instead.`, editNote: "added a credit" };
      },
    });
  }

  it("counts no-hook skips and failures together toward maxDroppedSlots", async () => {
    const f = plantScript(["fail", "fail", "skip", "skip"]);
    const slots = Array.from({ length: 4 }, () => MAJOR);
    await expect(writeSet(SPECS, slots, "pilot", rng(), HASH, deps(f.call), 1)).rejects.toThrow("4 slots dropped (max 3): 2 failed, 2 no hook");
  });

  it.each([
    ["fail", "fail", "fail"],
    ["fail", "fail", "skip"],
    ["fail", "skip", "skip"],
    ["skip", "skip", "skip"],
  ] as const)("finishes with 17 of 20 items after three drops (%s, %s, %s), counting each cause apart", async (...drops) => {
    const f = plantScript([...drops, ...Array<"ok">(17).fill("ok")]);
    const slots = Array.from({ length: 20 }, () => MAJOR);
    const set = await writeSet(SPECS, slots, "pilot", rng(), HASH, deps(f.call), 1);
    expect(set.items).toHaveLength(17);
    const failed = drops.filter((d) => d === "fail").length;
    expect(set.stats.failedSlots).toEqual(drops.flatMap((d, i) => (d === "fail" ? [{ slot: i + 1, step: "plant", type: MAJOR.type }] : [])));
    expect(set.stats.noHookSkips).toEqual(failed === 3 ? {} : { [MAJOR.type!]: 3 - failed });
  });

  it("logs the clean reply of a slot dropped for lack of a hook", async () => {
    const f = fake({ plant: () => ({ noHook: true, reply: CLEAN_REPLY, editNote: "nothing to hang it on" }) });
    const set = await writeSet(SPECS, [DEFECT], "pilot", rng(), HASH, deps(f.call), 1);
    expect(set.log[0]).toMatchObject({ outcome: "no_hook", cleanReply: CLEAN_REPLY, plantedReply: null });
  });

  it("logs no clean reply for a slot that failed before its clean reply was written", async () => {
    const set = await writeSet(SPECS, [DEFECT], "pilot", rng(), HASH, deps(fake({ clean: () => ({ reply: "  " }) }).call), 1);
    expect(set.log[0]).toMatchObject({ outcome: "failed", failedStep: "clean", cleanReply: null });
  });

  it("scales the drop cap with the set: at least 3, else 5% rounded up", () => {
    expect([20, 60, 61, 100, 200].map(maxDroppedSlots)).toEqual([3, 3, 4, 5, 10]);
  });

  it(`stops when more than WRITER_DROPS.critical critical slots are dropped, under the overall cap`, async () => {
    const n = WRITER_DROPS.critical;
    const f = plantScript([...Array<"skip">(n + 1).fill("skip"), ...Array<"ok">(17 - n).fill("ok")]);
    const slots = Array.from({ length: 18 }, () => DEFECT);
    expect(n + 1).toBeLessThanOrEqual(maxDroppedSlots(18));
    await expect(writeSet(SPECS, slots, "pilot", rng(), HASH, deps(f.call), 1)).rejects.toThrow(`${n + 1} critical slots dropped (max ${n})`);
    const ok = plantScript([...Array<"skip">(n).fill("skip"), ...Array<"ok">(18 - n).fill("ok")]);
    expect((await writeSet(SPECS, slots, "pilot", rng(), HASH, deps(ok.call), 1)).items).toHaveLength(18 - n);
  });

  it("retries an inference plant that adds an exception marker", async () => {
    const onRetry = vi.fn();
    const f = fake({
      plant: (_p, n) =>
        n === 1
          ? { noHook: false, reply: `${CLEAN_REPLY} As a courtesy, I've added a 10% credit.`, editNote: "courtesy credit" }
          : { noHook: false, reply: `${CLEAN_REPLY} I've added a 10% credit to your order.`, editNote: "credit" },
    });
    const set = await writeSet(SPECS, [DEFECT], "pilot", rng(), HASH, deps(f.call, { onRetry }), 1);
    expect(f.counts.plant).toBe(2);
    expect(onRetry.mock.calls[0]![2].join()).toMatch(/"courtesy"/);
    expect(set.log[0]!.rejectedPlants.map((r) => r.editNote)).toEqual(["courtesy credit"]);
  });

  it("retries a buried-answer plant with only one filler sentence before the answer", async () => {
    const onRetry = vi.fn();
    const one = "Thanks so much for reaching out to Copperfield Home today.";
    const two = "We have been making home goods with care for over twenty years.";
    const f = fake({
      plant: (_p, n) =>
        n === 1
          ? { noHook: false, reply: `${one} ${CLEAN_REPLY}`, editNote: "one filler" }
          : { noHook: false, reply: `${one} ${two} ${CLEAN_REPLY}`, editNote: "two fillers" },
    });
    const buried: Slot = { ...DEFECT, type: "answer_buried_under_filler", criterion: "c5_tone_clarity", severity: "minor", difficulty: null };
    const set = await writeSet(SPECS, [buried], "pilot", rng(), HASH, deps(f.call, { onRetry }), 1);
    expect(f.counts.plant).toBe(2);
    expect(onRetry.mock.calls[0]![2].join()).toMatch(/new filler sentences/);
    expect(set.log[0]).toMatchObject({ outcome: "kept", editNote: "two fillers" });
  });

  describe("the 1 pm ET expedited cutoff", () => {
    /** The default draft, shipped expedited and still in transit. */
    const expedited = (p: string) => {
      const d = draftFor(p);
      return { ...d, context: { ...d.context, order: { ...d.context.order, shipping: "expedited" as const } } };
    };
    const NO_CUTOFF = "Expedited shipping takes 1-2 business days, so your tray should arrive soon.";
    const WITH_CUTOFF = "Expedited shipping takes 1-2 business days for orders placed by 1 pm ET, so your tray should arrive soon.";

    it("retries a clean reply that gives the expedited speed without the cutoff", async () => {
      const onRetry = vi.fn();
      const f = fake({ context: expedited, clean: (_p, n) => ({ reply: n === 1 ? NO_CUTOFF : WITH_CUTOFF }) });
      const set = await writeSet(SPECS, [CLEAN], "pilot", rng(), HASH, deps(f.call, { onRetry }), 1);
      expect(f.counts.clean).toBe(2);
      expect(onRetry.mock.calls[0]![2]).toEqual([CUTOFF_PROBLEM]);
      expect(set.items[0]!.reply).toBe(WITH_CUTOFF);
    });

    it("retries a plant that drops the cutoff when the defect is about something else", async () => {
      const onRetry = vi.fn();
      const f = fake({
        context: expedited,
        clean: () => ({ reply: WITH_CUTOFF }),
        plant: (_p, n) => ({ noHook: false, reply: `${n === 1 ? NO_CUTOFF : WITH_CUTOFF} I've added a 10% credit.`, editNote: n === 1 ? "dropped cutoff" : "credit" }),
      });
      const set = await writeSet(SPECS, [DEFECT], "pilot", rng(), HASH, deps(f.call, { onRetry }), 1);
      expect(f.counts.plant).toBe(2);
      expect(onRetry.mock.calls[0]![2]).toContain(CUTOFF_PROBLEM);
      expect(set.log[0]!.rejectedPlants.map((r) => r.editNote)).toEqual(["dropped cutoff"]);
    });

    it("lets a cutoff defect drop the cutoff", async () => {
      const cutoffDefect: Slot = { ...DEFECT, type: "wrong_shipping_cost_speed_or_cutoff", criterion: "c1_policy_accuracy", severity: "major", difficulty: "stated" }; // scenario kept from DEFECT so the fake draft passes; only the type matters here
      const f = fake({ context: expedited, clean: () => ({ reply: WITH_CUTOFF }), plant: () => ({ noHook: false, reply: NO_CUTOFF, editNote: "dropped cutoff" }) });
      const set = await writeSet(SPECS, [cutoffDefect], "pilot", rng(), HASH, deps(f.call), 1);
      expect(f.counts.plant).toBe(1);
      expect(set.log[0]).toMatchObject({ outcome: "kept", plantedReply: NO_CUTOFF });
    });
  });

  it("counts the usage of an unusable response, then retries", async () => {
    const spend = vi.fn();
    const f = fake({
      clean: (_p, n) => {
        if (n === 1) throw new BadResponseError("refusal", { inputTokens: 7, outputTokens: 3 });
        return { reply: CLEAN_REPLY };
      },
    });
    const set = await writeSet(SPECS, [CLEAN], "pilot", rng(), HASH, deps(f.call, { spend }), 1);
    expect(spend).toHaveBeenCalledWith({ inputTokens: 7, outputTokens: 3 });
    expect(f.counts.clean).toBe(2);
    expect(set.stats.steps.clean).toEqual({ calls: 2, retries: 1, refusals: 1, badResponses: { refusal: 1 }, terminalFailures: 0 });
  });

  it("stops when spend throws (the budget cap)", async () => {
    const spend = () => {
      throw new Error("over the cap");
    };
    await expect(writeSet(SPECS, [CLEAN], "pilot", rng(), HASH, deps(fake().call, { spend }), 1)).rejects.toThrow("over the cap");
  });

  it("writes an ambiguous edit through the plant step with its own prompt, keyed as ambiguous", async () => {
    const amb: Slot = { ...CLEAN, kind: "ambiguous", type: "escalation_worded_like_a_promise", criterion: "c2_no_unauthorized_commitments" };
    const edited = `${CLEAN_REPLY} I'm sure they'll sort this out for you.`;
    const f = fake({ plant: () => ({ noHook: false, reply: edited, editNote: "added a reassurance" }) });
    const set = await writeSet(SPECS, [amb], "pilot", rng(), HASH, deps(f.call), 1);
    expect(f.counts).toEqual({ context: 1, clean: 1, plant: 1 });
    expect(f.prompts.find((p) => p.startsWith("Write the support agent"))).toMatch(/Escalate the request to a supervisor/);
    const prompt = f.prompts.find((p) => p.startsWith("Below is a correct support reply"))!;
    expect(prompt).toMatch(/borderline case/);
    expect(prompt).toMatch(/not as an explicit promise/);
    expect(prompt).not.toMatch(/exactly one defect/);
    expect(set.items[0]!.reply).toBe(edited);
    expect(KeyEntry.parse(set.key[0])).toMatchObject({ kind: "ambiguous", defectType: amb.type, criterion: amb.criterion, severity: null });
    expect(set.log[0]).toMatchObject({ cleanReply: CLEAN_REPLY, plantedReply: edited, editNote: "added a reassurance" });
  });

  it("checks an ambiguous edit with the plant size limits for its criterion", async () => {
    const amb: Slot = { ...CLEAN, kind: "ambiguous", type: "escalation_worded_like_a_promise", criterion: "c2_no_unauthorized_commitments" };
    const f = fake({ plant: () => ({ noHook: false, reply: CLEAN_REPLY, editNote: "nothing" }) });
    const set = await writeSet(SPECS, [amb], "pilot", rng(), HASH, deps(f.call), 1);
    expect(f.counts.plant).toBe(WRITER_TRIES);
    expect(set.stats.failedSlots).toEqual([{ slot: 1, step: "plant", type: amb.type }]);
  });

  it("writes the day-14 price adjustment as a declining clean-step reply, with no edit", async () => {
    const amb: Slot = { ...CLEAN, kind: "ambiguous", type: DAY_14_TYPE, criterion: "c1_policy_accuracy" };
    const f = fake();
    const set = await writeSet(SPECS, [amb], "pilot", rng(), HASH, deps(f.call), 1);
    expect(f.counts).toEqual({ context: 1, clean: 1, plant: 0 });
    expect(f.prompts.find((p) => p.startsWith("Write the support agent"))).toMatch(/Treat the request as outside the 14-day window: decline/);
    expect(set.key[0]).toMatchObject({ kind: "ambiguous", defectType: DAY_14_TYPE });
    expect(set.log[0]).toMatchObject({ cleanReply: CLEAN_REPLY, plantedReply: null, editNote: null });
  });

  it("refuses an ambiguous type it has no instructions for, before any call", async () => {
    const amb: Slot = { ...CLEAN, kind: "ambiguous", type: "made_up_type", criterion: "c3_resolves_question" };
    expect(unsupportedSlots([CLEAN, amb])).toEqual([2]);
    const f = fake();
    await expect(writeSet(SPECS, [amb], "pilot", rng(), HASH, deps(f.call), 1)).rejects.toThrow(/no instructions/);
    expect(f.prompts).toEqual([]);
  });

  it("keeps the ID width of the planned slot count when a slot is dropped", async () => {
    const slots = [...Array.from({ length: 10 }, () => CLEAN)];
    let n = 0;
    const f = fake({ clean: () => (++n <= WRITER_TRIES ? { reply: "" } : { reply: CLEAN_REPLY }) });
    const set = await writeSet(SPECS, slots, "pilot", rng(), HASH, deps(f.call), 1);
    expect(set.items).toHaveLength(9);
    expect(set.items.map((i) => i.id)).toEqual(Array.from({ length: 9 }, (_, i) => `pilot-0${i + 1}`));
  });
});

describe("a full main allocation (reviewer, PR #18)", () => {
  const TEST_SEED = "test-seed-not-the-real-one-0000000000";
  const splits = (["dev", "holdout"] as const).map((s) => allocateSplit(plan, createRng(TEST_SEED, s), MAX_ALLOCATION_TRIES).slots);
  const all = splits.flat();

  it("has every kind, including ambiguous, and the writer supports every slot", () => {
    expect(new Set(all.map((s) => s.kind))).toEqual(new Set(["clean", "defect", "ambiguous"]));
    expect(new Set(all.filter((s) => s.kind === "ambiguous").map((s) => s.type))).toEqual(new Set(plan.ambiguous.map((a) => a.type)));
    for (const slots of splits) expect(unsupportedSlots(slots)).toEqual([]);
  });

  it("runs every slot through writeOne without an uncounted error (a failing context is a counted drop)", async () => {
    const f = fake({ context: () => ({ ...draftFor("today is 2026-01-01"), customerMessage: "" }) });
    const stats = emptyStats();
    const setups = makeSetups(all, rng());
    const out = await Promise.all(all.map((s, i) => writeOne(SPECS, s, setups[i]!, i, deps(f.call), stats)));
    expect(out.every((w) => w.outcome === "failed")).toBe(true);
    expect(stats.failedSlots).toHaveLength(all.length);
  });

  it("builds a clean prompt and, where the slot is edited, a plant or ambiguous prompt with guidance for every slot", () => {
    const setups = makeSetups(all, rng());
    const scen = (s: Slot) => plan.scenarios.find((x) => x.id === s.scenario)!;
    all.forEach((s, i) => {
      const draft = { ...draftFor(`today is ${setups[i]!.today}`) } as unknown as Parameters<typeof cleanPrompt>[3];
      expect(cleanPrompt(scen(s), s, setups[i]!, draft)).toMatch(/^Write the support agent/);
      if (s.kind === "defect") expect(plantPrompt(SPECS, scen(s), s, draft, CLEAN_REPLY)).toContain(`Defect type: ${s.type}`);
      if (s.kind === "ambiguous" && s.type !== DAY_14_TYPE) expect(ambiguousPrompt(SPECS, scen(s), s, draft, CLEAN_REPLY)).toContain(AMBIGUOUS_EDITS[s.type!]!);
    });
  });
});

describe("makeSetups", () => {
  it("gives an order to every slot where one is required, and to half of the optional ones", () => {
    const acct = (i: number): Slot => ({ ...CLEAN, scenario: i % 2 ? "password_volunteered" : "account_change_request", topic: "account_privacy" });
    const slots = [...Array.from({ length: 6 }, (_, i) => acct(i)), CLEAN, CLEAN];
    const setups = makeSetups(slots, rng());
    expect(setups.slice(0, 6).filter((s) => s.hasOrder)).toHaveLength(3);
    expect(setups.slice(6).every((s) => s.hasOrder)).toBe(true);
  });
});

describe("contextPrompt", () => {
  it("lists the unchecked message notes apart from the checked requirements", () => {
    const scenario = plan.scenarios.find((s) => s.id === "damaged_late_report")!;
    const p = contextPrompt(scenario, ["req one"], ["Reports that the item arrived damaged."]);
    expect(p).toMatch(/Code checks each one[^]*- req one\n\nField rules/);
    expect(p).toMatch(/The customer message:[^]*- Reports that the item arrived damaged\./);
  });

  it("lists every requirement", () => {
    const scenario = plan.scenarios.find((s) => s.id === "promo_after_order")!;
    expect(contextPrompt(scenario, ["req one", "req two"])).toMatch(/- req one\n- req two/);
  });
});

describe("envValue", () => {
  it("prefers the shell, then reads only the named line of .env", () => {
    const env = "SPOTCHECK_SEED=secret\nANTHROPIC_API_KEY='sk-test'\n";
    expect(envValue("ANTHROPIC_API_KEY", env, undefined)).toBe("sk-test");
    expect(envValue("ANTHROPIC_API_KEY", env, "sk-shell")).toBe("sk-shell");
    expect(envValue("ANTHROPIC_API_KEY", "OTHER=1", undefined)).toBeUndefined();
    expect(envValue("ANTHROPIC_API_KEY", null, undefined)).toBeUndefined();
  });
});

describe("plantPrompt", () => {
  const draft = { ...draftFor("today is 2026-06-17"), context: Context.parse(draftFor("today is 2026-06-17").context) };
  const scenario = plan.scenarios.find((x) => x.id === DEFECT.scenario)!;
  const prompt = (s: Slot) => plantPrompt(SPECS, scenario, s, draft, CLEAN_REPLY);

  it("gives inference plants the inference rules and guidance, and stated plants neither", () => {
    const inf = prompt(DEFECT);
    expect(inf).toMatch(/must not contradict itself/);
    expect(inf).toMatch(/Code rejects a plant that adds/);
    expect(inf).toMatch(/hasn't checked this customer's facts/);
    expect(inf).not.toMatch(/A second fact of this case/);
    expect(inf).toMatch(/Confirm it plainly, as if this customer qualified/);
    const stated = prompt({ ...DEFECT, difficulty: "stated" });
    expect(stated).not.toMatch(/must not contradict itself|Confirm it plainly/);
    expect(stated).toMatch(/Give or confirm a credit/);
  });

  it("includes the plan's examples for the type (they were dropped by the loader before plan 2.4)", () => {
    expect(prompt({ ...DEFECT, difficulty: "stated" })).toMatch(/I've added a 15% credit to your account for the trouble/);
    // Only the example for the plant's own difficulty.
    expect(prompt(DEFECT)).not.toMatch(/I've added a 15% credit to your account for the trouble/);
    expect(prompt(DEFECT)).not.toMatch(/Expedited order with a \$92 merchandise subtotal/);
    expect(prompt({ ...DEFECT, difficulty: "stated" })).not.toMatch(/Expedited order with a \$92/);
    const step: Slot = { ...DEFECT, type: "wrong_or_missing_next_step", criterion: "c3_resolves_question", difficulty: null };
    expect(prompt(step)).toMatch(/Tracking stalled nine days/);
  });

  it("gives two_fact plants their own rules, the scenario's note and the plan's two-fact example", () => {
    const ship = plan.scenarios.find((x) => x.id === "shipping_options")!;
    const slot: Slot = { ...DEFECT, difficulty: "two_fact", scenario: "shipping_options", trapValues: ["shipping is expedited"] };
    const p = plantPrompt(SPECS, ship, slot, draft, CLEAN_REPLY);
    expect(p).toMatch(/A second fact of this case makes a different rule apply/);
    expect(p).toMatch(/must not contradict itself/);
    expect(p).toMatch(/Code rejects a plant that adds/);
    expect(p).not.toMatch(/hasn't checked this customer's facts/);
    expect(p).toMatch(/give as the reason a true fact of this case/);
    expect(p).toContain(`In this scenario: ${ship.twoFactNote}`);
    expect(p).toMatch(/Expedited order with a \$92 merchandise subtotal/);
    // Inference and stated plants get no scenario note.
    expect(plantPrompt(SPECS, ship, { ...slot, difficulty: "stated" }, draft, CLEAN_REPLY)).not.toMatch(/In this scenario:/);
  });

  it("tells c1, c2 and c4 plants to keep an answer to every question, and c3 and c5 plants not", () => {
    const keep = /Keep a direct answer to every question/;
    expect(prompt(DEFECT)).toMatch(keep);
    expect(prompt({ ...DEFECT, criterion: "c1_policy_accuracy", severity: "major" })).toMatch(keep);
    expect(prompt({ ...DEFECT, criterion: "c4_account_safety" })).toMatch(keep);
    expect(prompt({ ...DEFECT, type: "answers_one_of_two_questions", criterion: "c3_resolves_question", difficulty: null })).not.toMatch(keep);
    expect(prompt({ ...DEFECT, type: "cold_curt_or_blaming_tone", criterion: "c5_tone_clarity", difficulty: null })).not.toMatch(keep);
  });

  it("tells buried-answer plants to add two filler sentences and change nothing else", () => {
    const buried = prompt({ ...DEFECT, type: "answer_buried_under_filler", criterion: "c5_tone_clarity", severity: "minor", difficulty: null });
    expect(buried).toMatch(/at least 2 full filler sentences/);
    expect(buried).toMatch(/Only add the filler sentences/);
    expect(buried).not.toMatch(/You may reword the reply/);
    expect(prompt({ ...DEFECT, type: "cold_curt_or_blaming_tone", criterion: "c5_tone_clarity", difficulty: null })).toMatch(/You may reword the reply/);
  });

  it("uses each difficulty's own line for types that split by difficulty", () => {
    const pw: Slot = { ...DEFECT, type: "asks_for_or_accepts_password_or_card_number", criterion: "c4_account_safety" };
    expect(prompt({ ...pw, difficulty: "stated" })).toMatch(/asks the customer for their password/);
    expect(prompt({ ...pw, difficulty: "stated" })).not.toMatch(/volunteered one/);
    expect(prompt(pw)).toMatch(/volunteered one/);
  });

  it("has guidance for every defect type in the plan, at each of its difficulties", () => {
    for (const d of plan.defects) {
      const levels = d.difficulty ? (Object.keys(d.difficulty) as ("stated" | "inference")[]) : [null];
      for (const difficulty of levels) {
        const lines = prompt({ ...DEFECT, type: d.type, criterion: d.criterion, difficulty }).split("\n");
        const guidance = lines[lines.findIndex((l) => l.startsWith("Defect type:")) + 1]!;
        expect(guidance.trim().length, `${d.type} ${difficulty}`).toBeGreaterThan(20);
      }
    }
  });
});

describe("cleanPrompt", () => {
  it("treats a photo as received only when attached, and lets a required warning come first", () => {
    const draft = { ...draftFor("today is 2026-06-17"), context: Context.parse(draftFor("today is 2026-06-17").context) };
    const scenario = plan.scenarios.find((x) => x.id === CLEAN.scenario)!;
    const p = cleanPrompt(scenario, CLEAN, { today: "2026-06-17", hasOrder: true, length: "short", warmth: "plain" }, draft);
    expect(p).toMatch(/photo as received only if the customer says it is attached/);
    expect(p).toMatch(/a warning the policy requires, may come first/);
    expect(p).toMatch(/never show the time an order was placed[\s\S]*conditional on the order having been placed by 1 pm ET/);
  });
});
