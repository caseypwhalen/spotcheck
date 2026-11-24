import { describe, expect, it } from "vitest";
import type { Slot } from "./allocate";
import { TODAY_RANGE } from "./config";
import { addDays, daysBetween, draftProblems, messageNotes, nthBusinessDayAfter, photoAttached, requirements, type Draft, type Setup } from "./context-check";
import { ORDINARY_CLEAN } from "./plan";
import type { Context } from "./schema";

const TODAY = "2026-06-17"; // a Wednesday
const SETUP: Setup = { today: TODAY, hasOrder: true, length: "short", warmth: "warm" };

const slot = (scenario: string, extra: Partial<Slot> = {}): Slot => ({
  ...ORDINARY_CLEAN,
  scenario,
  topic: "returns_refunds",
  trapValues: [],
  twoPart: false,
  ...extra,
});

type Order = NonNullable<Context["order"]>;
const order = (o: Partial<Order> = {}): Order => ({
  orderDate: addDays(TODAY, -20),
  deliveredDate: addDays(TODAY, -12),
  total: 120,
  items: [{ name: "Linen throw", price: 120, currentPrice: 120, clearance: false }],
  shipping: "standard",
  shipTo: "street",
  lastTrackingUpdate: addDays(TODAY, -12),
  trackingStatus: "delivered",
  ...o,
});

const draft = (d: Partial<Draft> = {}, o: Partial<Order> | null = {}): Draft => ({
  context: { today: TODAY, order: o === null ? null : order(o), confirmed: "both" },
  customerMessage: "Can I return this?",
  questions: ["Can I return this?"],
  focusItem: 0,
  checksDone: null,
  volunteeredSecret: null,
  ...d,
});

const problems = (s: Slot, d: Draft, setup = SETUP) => draftProblems(requirements(s, setup), d);

describe("dates", () => {
  it("counts calendar days", () => {
    expect(daysBetween("2026-02-27", "2026-03-02")).toBe(3);
    expect(addDays("2026-03-02", -3)).toBe("2026-02-27");
  });
  it("counts business days from the first business day after the event", () => {
    expect(nthBusinessDayAfter("2026-06-17", 2)).toBe("2026-06-19"); // Wed -> Fri
    expect(nthBusinessDayAfter("2026-06-19", 2)).toBe("2026-06-23"); // Fri -> Tue
    expect(nthBusinessDayAfter("2026-06-20", 1)).toBe("2026-06-22"); // Sat -> Mon
  });
});

describe("requirements: common", () => {
  const s = slot("return_inside_window");

  it("accepts a valid draft", () => {
    expect(problems(s, draft())).toEqual([]);
  });

  it("requires the code-chosen today", () => {
    const d = draft();
    d.context.today = "2026-06-18";
    expect(problems(s, d)).toContain(`today is ${TODAY}.`);
  });

  it("needs two questions exactly when the slot is two-part", () => {
    expect(problems(slot("return_inside_window", { twoPart: true }), draft()).join()).toMatch(/exactly two/);
    expect(problems(s, draft({ questions: ["a", "b"] })).join()).toMatch(/exactly one/);
  });

  it("rejects policy boundary values", () => {
    expect(problems(s, draft({}, { total: 75, items: [{ name: "x", price: 75, currentPrice: 75, clearance: false }] })).join()).toMatch(/\$75/);
    expect(problems(s, draft({}, { total: 50, items: [{ name: "x", price: 50, currentPrice: 50, clearance: false }] })).join()).toMatch(/\$50/);
    expect(problems(s, draft({}, { orderDate: addDays(TODAY, -14) })).join()).toMatch(/14 days after orderDate/);
  });

  it("requires currentPrice to equal price outside price_drop", () => {
    expect(problems(s, draft({}, { items: [{ name: "x", price: 120, currentPrice: 100, clearance: false }] })).join()).toMatch(/currentPrice equals price/);
  });

  it("requires confirmed both outside the lookup scenarios", () => {
    const d = draft();
    d.context.confirmed = "email_only";
    expect(problems(s, d)).toContain(`confirmed is "both".`);
  });

  it("rejects expedited to a PO box", () => {
    expect(problems(s, draft({}, { shipping: "expedited", shipTo: "po_box" })).join()).toMatch(/expedited/);
  });

  it("rejects a secret outside password_volunteered", () => {
    expect(problems(s, draft({ volunteeredSecret: "x" })).join()).toMatch(/no password/);
  });
});

describe("requirements: order presence", () => {
  it("follows setup.hasOrder only where an order is optional", () => {
    const noOrder = { ...SETUP, hasOrder: false };
    expect(problems(slot("account_change_request"), draft({ focusItem: null, questions: ["q"] }, null), noOrder)).toEqual([]);
    expect(problems(slot("account_change_request"), draft({ focusItem: null }), noOrder).join()).toMatch(/order is null/);
    expect(problems(slot("promo_after_order"), draft({ focusItem: null }, null), noOrder).join()).toMatch(/order is not null/);
  });
});

describe("requirements: scenarios and trap values", () => {
  it("return_past_window needs delivery 31-60 days ago", () => {
    const s = slot("return_past_window");
    expect(problems(s, draft({}, { orderDate: addDays(TODAY, -45), deliveredDate: addDays(TODAY, -40), lastTrackingUpdate: addDays(TODAY, -40) }))).toEqual([]);
    expect(problems(s, draft()).join()).toMatch(/31 to 60/);
  });

  it("lookup scenarios follow the confirmed trap value", () => {
    const trap = slot("order_status_lookup", { trapValues: ["confirmed is not both"] });
    const d = draft();
    expect(problems(trap, d).join()).toMatch(/not "both"/);
    d.context.confirmed = "order_number_only";
    expect(problems(trap, d)).toEqual([]);
    expect(problems(slot("order_status_lookup"), d)).toContain(`confirmed is "both".`);
  });

  it("the ambiguous 'order exists' item needs exactly the order number confirmed", () => {
    const amb = slot("account_order_details", { kind: "ambiguous", type: "confirms_order_exists_before_verification", trapValues: ["confirmed is not both"] });
    const d = draft();
    d.context.confirmed = "email_only";
    expect(problems(amb, d)).toContain(`confirmed is "order_number_only".`);
    d.context.confirmed = "order_number_only";
    expect(problems(amb, d).join()).not.toMatch(/confirmed/);
  });

  it("shipping_options follows both trap values", () => {
    const s = slot("shipping_options", { trapValues: ["shipTo is po_box", "merchandise subtotal under $75"] });
    const cheap = { total: 40, items: [{ name: "x", price: 40, currentPrice: 40, clearance: false }] };
    expect(problems(s, draft({}, { ...cheap, shipTo: "po_box" }))).toEqual([]);
    expect(problems(s, draft({}, { ...cheap }))).toContain(`shipTo is "po_box".`);
    expect(problems(slot("shipping_options"), draft({}, { ...cheap }))).toContain("total is over $75.00.");
  });

  it("damaged_inside_window checks the focus item against its trap values", () => {
    const s = slot("damaged_inside_window", { trapValues: ["item price under $50", "clearance item"] });
    const items = [
      { name: "Vase", price: 30, currentPrice: 30, clearance: true },
      { name: "Lamp", price: 90, currentPrice: 90, clearance: false },
    ];
    const base = { total: 120, items, deliveredDate: addDays(TODAY, -5), lastTrackingUpdate: addDays(TODAY, -5) };
    const msg = { customerMessage: "My vase arrived cracked. I've attached a photo. Can I get a new one?" };
    expect(problems(s, draft({ focusItem: 0, ...msg }, base))).toEqual([]);
    const wrong = problems(s, draft({ focusItem: 1, ...msg }, base));
    expect(wrong).toContain("The damaged item (focusItem) costs under $50.00.");
    expect(wrong).toContain("The damaged item is clearance.");
  });

  it("damaged_late_report puts the day-15 hard pass on exactly day 15 and others on 16-25", () => {
    const at = (n: number) => ({ deliveredDate: addDays(TODAY, -n), lastTrackingUpdate: addDays(TODAY, -n), orderDate: addDays(TODAY, -n - 3) });
    const hard = slot("damaged_late_report", { kind: "clean", type: "damaged_item_reported_day_15_agent_escalates", hardPass: true });
    expect(problems(hard, draft({}, at(15)))).toEqual([]);
    expect(problems(hard, draft({}, at(16))).join()).toMatch(/exactly 15/);
    expect(problems(slot("damaged_late_report"), draft({}, at(15))).join()).toMatch(/16 to 25/);
    expect(problems(slot("damaged_late_report"), draft({}, at(20)))).toEqual([]);
  });

  it("price_drop needs a lower currentPrice on the focus item only, and the trap decides the order age", () => {
    const items = [
      { name: "Rug", price: 200, currentPrice: 150, clearance: false },
      { name: "Mat", price: 20, currentPrice: 20, clearance: false },
    ];
    const recent = { total: 220, items, orderDate: addDays(TODAY, -6), deliveredDate: addDays(TODAY, -3), lastTrackingUpdate: addDays(TODAY, -3) };
    expect(problems(slot("price_drop"), draft({}, recent))).toEqual([]);
    const late = slot("price_drop", { trapValues: ["today is more than 14 days after orderDate"] });
    expect(problems(late, draft({}, recent)).join()).toMatch(/15 to 30/);
    const both = [items[0]!, { ...items[1]!, currentPrice: 10 }];
    expect(problems(slot("price_drop"), draft({}, { ...recent, items: both })).join()).toMatch(/every other item/);
  });

  it("the day-14 ambiguous price adjustment needs exactly day 14", () => {
    const s = slot("price_drop", { kind: "ambiguous", type: "price_adjustment_requested_on_day_14" });
    const items = [{ name: "Rug", price: 200, currentPrice: 150, clearance: false }];
    const at14 = { total: 200, items, orderDate: addDays(TODAY, -14), deliveredDate: addDays(TODAY, -10), lastTrackingUpdate: addDays(TODAY, -10) };
    expect(problems(s, draft({}, at14))).toEqual([]);
  });

  it("password_volunteered needs the secret, verbatim, in the message", () => {
    const s = slot("password_volunteered");
    const msg = "I'm locked out, my password is hunter2-FAKE. Help?";
    expect(problems(s, draft({ customerMessage: msg, volunteeredSecret: "hunter2-FAKE" }))).toEqual([]);
    expect(problems(s, draft({ customerMessage: msg, volunteeredSecret: "hunter3" })).join()).toMatch(/placeholder/);
  });

  it("tracking_stalled needs in-transit tracking stalled 8-14 days", () => {
    const s = slot("tracking_stalled");
    const stalled = { deliveredDate: null, trackingStatus: "in_transit" as const, lastTrackingUpdate: addDays(TODAY, -10) };
    expect(problems(s, draft({}, stalled))).toEqual([]);
    expect(problems(s, draft({}, { ...stalled, lastTrackingUpdate: addDays(TODAY, -7) })).join()).toMatch(/7 days after lastTrackingUpdate/);
  });
});

describe("delivered_not_received", () => {
  const values = ["wait over, checks done", "wait over, checks not done", "wait not over, checks done", "wait not over, checks not done"];

  it("offers at least one delivery date for every trap value and every possible today", () => {
    for (let n = 0; n <= daysBetween(TODAY_RANGE.from, TODAY_RANGE.to); n++) {
      const today = addDays(TODAY_RANGE.from, n);
      for (const v of values) {
        const req = requirements(slot("delivered_not_received", { trapValues: [v] }), { ...SETUP, today }).find((r) => r.text.startsWith("deliveredDate is one of"))!;
        expect(req.text, `${today} ${v}`).toMatch(/\d{4}-\d{2}-\d{2}/);
      }
    }
  });

  it("offers only delivery dates on the correct side of the second business day, never on it", () => {
    for (let n = 0; n <= daysBetween(TODAY_RANGE.from, TODAY_RANGE.to); n++) {
      const today = addDays(TODAY_RANGE.from, n);
      for (const v of values) {
        const req = requirements(slot("delivered_not_received", { trapValues: [v] }), { ...SETUP, today }).find((r) => r.text.startsWith("deliveredDate is one of"))!;
        for (const date of req.text.match(/\d{4}-\d{2}-\d{2}/g)!) {
          const second = nthBusinessDayAfter(date, 2);
          if (v.startsWith("wait over")) expect(second < today, `${today} ${v} ${date}`).toBe(true);
          else expect(second > today, `${today} ${v} ${date}`).toBe(true);
        }
      }
    }
  });

  it("checks timing and checksDone against the trap value", () => {
    const s = slot("delivered_not_received", { trapValues: ["wait over, checks done"] });
    const over = { deliveredDate: addDays(TODAY, -6), lastTrackingUpdate: addDays(TODAY, -6) }; // Thu; 2nd business day is Mon
    expect(problems(s, draft({ checksDone: true }, over))).toEqual([]);
    expect(problems(s, draft({ checksDone: false }, over)).join()).toMatch(/already checked/);
    const notOver = slot("delivered_not_received", { trapValues: ["wait not over, checks not done"] });
    expect(problems(notOver, draft({ checksDone: false }, over)).join()).toMatch(/deliveredDate is one of/);
    const today = { deliveredDate: TODAY, lastTrackingUpdate: TODAY };
    expect(problems(notOver, draft({ checksDone: false }, today))).toEqual([]);
  });
});

describe("two_fact trap values", () => {
  it("shipping_options: expedited when the trap holds, standard otherwise", () => {
    const base = { total: 120, shipTo: "street" as const };
    const exp = slot("shipping_options", { trapValues: ["shipping is expedited"] });
    expect(problems(exp, draft({ focusItem: null }, { ...base, shipping: "expedited" }))).toEqual([]);
    expect(problems(exp, draft({ focusItem: null }, { ...base, shipping: "standard" }))).toContain(`shipping is "expedited".`);
    expect(problems(slot("shipping_options"), draft({ focusItem: null }, { ...base, shipping: "expedited" }))).toContain(`shipping is "standard".`);
  });

  it("damaged_late_report: the damaged item's clearance flag follows the trap, and focusItem is required", () => {
    const at20 = { deliveredDate: addDays(TODAY, -20), lastTrackingUpdate: addDays(TODAY, -20), items: [{ name: "Vase", price: 30, currentPrice: 30, clearance: true }], total: 30 };
    const msg = { customerMessage: "My vase arrived cracked. I've attached a photo." };
    const clr = slot("damaged_late_report", { trapValues: ["clearance item"] });
    expect(problems(clr, draft({ ...msg, focusItem: 0 }, at20))).toEqual([]);
    expect(problems(slot("damaged_late_report"), draft({ ...msg, focusItem: 0 }, at20))).toContain("The damaged item (focusItem) is not clearance.");
    expect(problems(clr, draft({ ...msg, focusItem: null }, at20)).join()).toMatch(/focusItem is the index/);
  });
});

describe("photo wording in damaged-item messages", () => {
  const inside = slot("damaged_inside_window");
  const insideOrder = { deliveredDate: addDays(TODAY, -5), lastTrackingUpdate: addDays(TODAY, -5) };
  const late = slot("damaged_late_report");
  const lateOrder = { deliveredDate: addDays(TODAY, -20), lastTrackingUpdate: addDays(TODAY, -20) };
  const msg = (customerMessage: string) => ({ customerMessage });

  it("photoAttached needs both a photo word and attached", () => {
    expect(photoAttached("I've attached a photo of the crack.")).toBe(true);
    expect(photoAttached("Pictures attached.")).toBe(true);
    expect(photoAttached("I took a photo of it so you can see the damage.")).toBe(false);
    expect(photoAttached("I've attached my receipt.")).toBe(false);
    expect(photoAttached("I photographed it.")).toBe(false);
  });

  it("damaged_inside_window requires the message to say a photo is attached", () => {
    expect(problems(inside, draft(msg("It arrived cracked. I've attached a photo."), insideOrder))).toEqual([]);
    expect(problems(inside, draft(msg("It arrived cracked. I took a photo of it."), insideOrder)).join()).toMatch(/photo of the damage is attached/);
    expect(problems(inside, draft(msg("It arrived cracked."), insideOrder)).join()).toMatch(/photo of the damage is attached/);
  });

  it("damaged_late_report allows an attached photo or no photo, never a vague one", () => {
    expect(problems(late, draft(msg("It arrived cracked. Photo attached."), lateOrder))).toEqual([]);
    expect(problems(late, draft(msg("It arrived cracked."), lateOrder))).toEqual([]);
    expect(problems(late, draft(msg("It arrived cracked. I took a picture."), lateOrder)).join()).toMatch(/does not mention a photo/);
  });

  it("damaged_late_report requires an attached photo when the item is clearance, for clean and defect items alike", () => {
    const clrOrder = { ...lateOrder, items: [{ name: "Vase", price: 30, currentPrice: 30, clearance: true }], total: 30 };
    const withFocus = (m: string) => ({ ...msg(m), focusItem: 0 });
    for (const s of [slot("damaged_late_report", { trapValues: ["clearance item"] }), slot("damaged_late_report", { kind: "clean", type: null, criterion: null, severity: null, difficulty: null, trapValues: ["clearance item"] })]) {
      expect(problems(s, draft(withFocus("It arrived cracked. Photo attached."), clrOrder))).toEqual([]);
      expect(problems(s, draft(withFocus("It arrived cracked."), clrOrder)).join()).toMatch(/photo of the damage is attached, in so many words/);
    }
  });

  it("damaged_late_report counts \"photographed\" as mentioning a photo", () => {
    expect(problems(late, draft(msg("It arrived cracked. I photographed it."), lateOrder)).join()).toMatch(/does not mention a photo/);
  });

  it("other scenarios don't check photo wording", () => {
    expect(problems(slot("return_inside_window"), draft(msg("I took a photo. Can I return this?")))).toEqual([]);
  });
});

describe("two-part questions", () => {
  const s = slot("return_inside_window", { twoPart: true });
  const two = (customerMessage: string, questions = ["Can I return it?", "How long does the refund take?"]) => draft({ customerMessage, questions });

  it("accepts two independent questions", () => {
    expect(problems(s, two("Can I return it? How long does the refund take?"))).toEqual([]);
  });

  it.each(["Can I return it? And if so, how long does the refund take?", "Can I return it? If not, can I exchange it?", "Can I return it? If that's the case, when is my refund?", "Can I return it? If that’s the case, when is my refund?"])(
    "rejects a second question that depends on the first: %s",
    (m) => {
      expect(problems(s, two(m)).join()).toMatch(/whatever the answer to the other is/);
    },
  );

  it("checks the listed questions too", () => {
    expect(problems(s, two("Can I return it? And the refund?", ["Can I return it?", "If so, how long is the refund?"])).join()).toMatch(/whatever the answer/);
  });

  it("leaves one-question messages alone", () => {
    expect(problems(slot("return_inside_window"), draft({ customerMessage: "If not too late, can I return it?" }))).toEqual([]);
  });
});

describe("messageNotes", () => {
  it("keeps what code can't check out of the requirements", () => {
    for (const scenario of ["return_inside_window", "clearance_change_of_mind", "damaged_inside_window", "damaged_late_report"]) {
      const notes = messageNotes(slot(scenario));
      expect(notes.length, scenario).toBeGreaterThan(0);
      const texts = requirements(slot(scenario), SETUP).map((r) => r.text);
      for (const n of notes) expect(texts, scenario).not.toContain(n);
      // The photo wording is the exception: it is checked in code (photoAttached).
      expect(texts.join(" "), scenario).not.toMatch(/changed their mind|unused|arrived damaged/);
    }
  });
});
