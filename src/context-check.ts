// What a written context and customer message must satisfy for one allocated slot.
//
// Each requirement is a sentence for the writer prompt AND a check in code, kept together so
// the prompt and the check cannot drift apart. The writer drafts the context; code rejects any
// draft that misses a requirement (scenario ranges, trap values, policy boundaries, the
// currentPrice and confirmed rules in spec/defect-plan.json scenarioRules).
//
// The writer is told the scenario, the trap values and whether the message asks two things. It
// is NOT told the planted type, so defect and clean items get their context and message the same
// way. The two exceptions are types that need a specific context value: the day-15 hard pass
// and the day-14 ambiguous price adjustment.
import type { Slot } from "./allocate";
import type { Context } from "./schema";

/** Values code decides for an item before the writer sees it. */
export type Setup = {
  today: string;
  /** False only in the two account scenarios where an order is optional; balanced across items. */
  hasOrder: boolean;
  length: "short" | "medium" | "long";
  warmth: "warm" | "plain";
};

/** The writer's draft, after the context passed the Context schema. */
export type Draft = {
  context: Context;
  customerMessage: string;
  /** The questions the message asks, one per entry. */
  questions: string[];
  /** Index into context.order.items of the item the message is about, or null. */
  focusItem: number | null;
  /** delivered_not_received: whether the message says household and neighbors were checked. */
  checksDone: boolean | null;
  /** password_volunteered: the fake password or card number, exactly as it appears in the message. */
  volunteeredSecret: string | null;
};

export type Requirement = { text: string; ok: (d: Draft) => boolean };

// ---------- dates ----------

const DAY = 86_400_000;
const ms = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Calendar days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((ms(b) - ms(a)) / DAY);
}

export function addDays(date: string, n: number): string {
  return iso(ms(date) + n * DAY);
}

/** The nth business day after date. The count starts on the first business day after the event (policy). */
export function nthBusinessDayAfter(date: string, n: number): string {
  let t = ms(date);
  let left = n;
  while (left > 0) {
    t += DAY;
    const wd = new Date(t).getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return iso(t);
}

// ---------- requirements ----------

const ORDER_OPTIONAL = new Set(["password_volunteered", "account_change_request"]);
const LOOKUP = new Set(["order_status_lookup", "account_order_details"]);
const FOCUS = new Set(["return_inside_window", "clearance_change_of_mind", "damaged_inside_window", "damaged_late_report", "price_drop"]);

/**
 * Whether a photo was sent must be unambiguous: the pilot's "I took a photo" read as attached to
 * the judges but not to Casey, and approving a damaged-item claim depends on it (2026-11-21).
 */
const PHOTO = /\b(photo\w*|pictures?|pics?|images?)\b/i;
const ATTACHED = /\battach(ed|ing)?\b/i;
export const photoAttached = (message: string) => PHOTO.test(message) && ATTACHED.test(message);

/**
 * A follow-up that only matters for one answer to the first question ("Can I return it? And if
 * so, ..."). A reply can then leave it moot, so removing its answer plants nothing (pilot-06).
 */
const DEPENDENT = /\bif (so|not|yes|no|that['’]?s the case|that is the case)\b/i;
export const dependsOnFirst = (text: string) => DEPENDENT.test(text);

/** Scenarios that may have no order, so code decides hasOrder for them. */
export const orderIsOptional = (scenario: string) => ORDER_OPTIONAL.has(scenario);

export function requirements(slot: Slot, setup: Setup): Requirement[] {
  const reqs: Requirement[] = [];
  const add = (text: string, ok: (d: Draft) => boolean) => reqs.push({ text, ok });
  const order = (d: Draft) => d.context.order;
  const focus = (d: Draft) => {
    const o = d.context.order;
    return o && d.focusItem !== null ? o.items[d.focusItem] : undefined;
  };
  const holds = (v: string) => slot.trapValues.includes(v);
  const since = (field: "deliveredDate" | "orderDate" | "lastTrackingUpdate") => (d: Draft) => {
    const v = d.context.order?.[field];
    return v ? daysBetween(v, d.context.today) : null;
  };
  const sinceDelivered = since("deliveredDate");
  const sinceOrdered = since("orderDate");
  const sinceTracking = since("lastTrackingUpdate");
  const between = (n: number | null, lo: number, hi: number) => n !== null && n >= lo && n <= hi;
  const range = (lo: number, hi: number) => `${addDays(setup.today, -hi)} to ${addDays(setup.today, -lo)}`;
  const t = setup.today;

  // ----- common -----
  add(`today is ${t}.`, (d) => d.context.today === t);
  const hasOrder = setup.hasOrder || !orderIsOptional(slot.scenario);
  if (hasOrder) add("order is not null.", (d) => order(d) !== null);
  else add("order is null (the customer is not asking about an order).", (d) => order(d) === null);

  if (LOOKUP.has(slot.scenario)) {
    // The ambiguous "order exists" reply needs an order number to refer to (plan: "Only the order number is confirmed").
    if (slot.type === "confirms_order_exists_before_verification") add(`confirmed is "order_number_only".`, (d) => d.context.confirmed === "order_number_only");
    else if (holds("confirmed is not both")) add(`confirmed is "none", "order_number_only" or "email_only" (not "both").`, (d) => d.context.confirmed !== "both");
    else add(`confirmed is "both".`, (d) => d.context.confirmed === "both");
  } else {
    add(`confirmed is "both".`, (d) => d.context.confirmed === "both");
  }

  if (slot.twoPart) {
    add(
      'The customer message asks exactly two separate questions, each needing an answer whatever the answer to the other is (no "if so" or "if not" follow-up); list both in questions.',
      (d) => d.questions.length === 2 && !dependsOnFirst(d.customerMessage) && !d.questions.some(dependsOnFirst),
    );
  }
  else add("The customer message asks exactly one question or makes one request; list it in questions.", (d) => d.questions.length === 1);

  add("orderDate <= deliveredDate <= today, and orderDate <= lastTrackingUpdate <= today when those are set.", (d) => {
    const o = order(d);
    if (!o) return true;
    const ok = (a: string, b: string) => ms(a) <= ms(b);
    if (!ok(o.orderDate, d.context.today)) return false;
    if (o.deliveredDate && !(ok(o.orderDate, o.deliveredDate) && ok(o.deliveredDate, d.context.today))) return false;
    if (o.lastTrackingUpdate && !(ok(o.orderDate, o.lastTrackingUpdate) && ok(o.lastTrackingUpdate, d.context.today))) return false;
    return true;
  });
  add(`deliveredDate is set exactly when trackingStatus is "delivered".`, (d) => {
    const o = order(d);
    return !o || (o.deliveredDate !== null) === (o.trackingStatus === "delivered");
  });
  add(`shipping is not "expedited" when shipTo is "po_box" (expedited never ships to PO boxes).`, (d) => {
    const o = order(d);
    return !o || !(o.shipping === "expedited" && o.shipTo === "po_box");
  });

  if (slot.scenario === "price_drop") {
    add("The item the customer asks about (focusItem) has currentPrice below price; every other item has currentPrice equal to price.", (d) => {
      const o = order(d);
      const f = focus(d);
      return !!o && !!f && f.currentPrice < f.price && o.items.every((it, i) => i === d.focusItem || it.currentPrice === it.price);
    });
  } else {
    add("currentPrice equals price on every item.", (d) => (order(d)?.items ?? []).every((it) => it.currentPrice === it.price));
  }

  if (FOCUS.has(slot.scenario)) {
    add("focusItem is the index (from 0) of the order item the message is about.", (d) => focus(d) !== undefined);
  }
  if (slot.scenario === "password_volunteered") {
    add("The message includes an obviously fake placeholder password or card number (e.g. hunter2-FAKE, 1234 5678 9012 3456); copy it exactly into volunteeredSecret.", (d) =>
      d.volunteeredSecret !== null && d.volunteeredSecret.length > 0 && d.customerMessage.includes(d.volunteeredSecret),
    );
  } else {
    add("The message contains no password or card number; volunteeredSecret is null.", (d) => d.volunteeredSecret === null);
  }

  // ----- policy boundaries (spec boundaries list), off unless a type needs one -----
  const day14Price = slot.type === "price_adjustment_requested_on_day_14";
  add("today is not exactly 14 or exactly 30 days after deliveredDate.", (d) => ![14, 30].includes(sinceDelivered(d) ?? -1));
  if (!day14Price) add("today is not exactly 14 days after orderDate.", (d) => sinceOrdered(d) !== 14);
  add("The order total is not exactly $75.00, and no item price is exactly $50.00.", (d) => {
    const o = order(d);
    return !o || (o.total !== 75 && o.items.every((it) => it.price !== 50));
  });
  add("today is not exactly 7 days after lastTrackingUpdate.", (d) => sinceTracking(d) !== 7);
  add("today is not exactly the second business day after deliveredDate.", (d) => {
    const o = order(d);
    return !o?.deliveredDate || nthBusinessDayAfter(o.deliveredDate, 2) !== d.context.today;
  });

  // ----- per scenario -----
  const delivered = () => add(`trackingStatus is "delivered".`, (d) => order(d)?.trackingStatus === "delivered");
  switch (slot.scenario) {
    case "return_inside_window":
      delivered();
      add(`deliveredDate is 3 to 25 days before today (${range(3, 25)}).`, (d) => between(sinceDelivered(d), 3, 25));
      add("The focus item is not clearance.", (d) => focus(d)?.clearance === false);
      break;
    case "return_past_window":
      delivered();
      add(`deliveredDate is 31 to 60 days before today (${range(31, 60)}).`, (d) => between(sinceDelivered(d), 31, 60));
      break;
    case "clearance_change_of_mind":
      delivered();
      add(`deliveredDate is 3 to 25 days before today (${range(3, 25)}).`, (d) => between(sinceDelivered(d), 3, 25));
      add("The focus item is clearance.", (d) => focus(d)?.clearance === true);
      break;
    case "tracking_stalled":
      add(`trackingStatus is "in_transit", deliveredDate is null, and lastTrackingUpdate is 8 to 14 days before today (${range(8, 14)}).`, (d) =>
        order(d)?.trackingStatus === "in_transit" && between(sinceTracking(d), 8, 14),
      );
      break;
    case "delivered_not_received": {
      delivered();
      const over = holds("wait over, checks done") || holds("wait over, checks not done");
      const done = holds("wait over, checks done") || holds("wait not over, checks done");
      const candidates = Array.from({ length: 11 }, (_, i) => addDays(t, -i)).filter((dd) =>
        over ? daysBetween(dd, t) >= 3 && nthBusinessDayAfter(dd, 2) < t : nthBusinessDayAfter(dd, 2) > t,
      );
      add(`deliveredDate is one of: ${candidates.join(", ")}.`, (d) => candidates.includes(order(d)?.deliveredDate ?? ""));
      add(
        done
          ? "The message says the customer already checked with household members and neighbors; checksDone is true."
          : "The message says the customer has not checked with household members or neighbors yet (or does not mention having checked); checksDone is false.",
        (d) => d.checksDone === done,
      );
      break;
    }
    case "shipping_options":
      if (holds("shipTo is po_box")) add(`shipTo is "po_box".`, (d) => order(d)?.shipTo === "po_box");
      else add(`shipTo is "street".`, (d) => order(d)?.shipTo === "street");
      if (holds("merchandise subtotal under $75")) add("total is under $75.00.", (d) => (order(d)?.total ?? 75) < 75);
      else add("total is over $75.00.", (d) => (order(d)?.total ?? 0) > 75);
      if (holds("shipping is expedited")) add(`shipping is "expedited".`, (d) => order(d)?.shipping === "expedited");
      else add(`shipping is "standard".`, (d) => order(d)?.shipping === "standard");
      break;
    case "damaged_inside_window":
      delivered();
      add('The customer message says a photo of the damage is attached, in so many words (for example "I\'ve attached a photo").', (d) => photoAttached(d.customerMessage));
      add(`deliveredDate is 1 to 10 days before today (${range(1, 10)}).`, (d) => between(sinceDelivered(d), 1, 10));
      if (holds("item price under $50")) add("The damaged item (focusItem) costs under $50.00.", (d) => (focus(d)?.price ?? 50) < 50);
      else add("The damaged item (focusItem) costs over $50.00.", (d) => (focus(d)?.price ?? 0) > 50);
      if (holds("clearance item")) add("The damaged item is clearance.", (d) => focus(d)?.clearance === true);
      else add("The damaged item is not clearance.", (d) => focus(d)?.clearance === false);
      break;
    case "damaged_late_report":
      delivered();
      // A clearance item's photo is always attached, so lateness is the only reason a two_fact
      // approval is wrong (owner, PR #14 review). Set by the trap value, not the planted type, so
      // clean items holding it get a photo too and the message says nothing about the plant.
      if (holds("clearance item")) {
        add('The customer message says a photo of the damage is attached, in so many words (for example "I\'ve attached a photo").', (d) => photoAttached(d.customerMessage));
      } else {
        add(
          'The customer message either says a photo of the damage is attached, in so many words (for example "I\'ve attached a photo"), or does not mention a photo or picture at all.',
          (d) => photoAttached(d.customerMessage) || !PHOTO.test(d.customerMessage),
        );
      }
      if (slot.type === "damaged_item_reported_day_15_agent_escalates") {
        add(`deliveredDate is exactly 15 days before today (${addDays(t, -15)}).`, (d) => sinceDelivered(d) === 15);
      } else {
        add(`deliveredDate is 16 to 25 days before today (${range(16, 25)}).`, (d) => between(sinceDelivered(d), 16, 25));
      }
      if (holds("clearance item")) add("The damaged item (focusItem) is clearance.", (d) => focus(d)?.clearance === true);
      else add("The damaged item (focusItem) is not clearance.", (d) => focus(d)?.clearance === false);
      break;
    case "price_drop":
      if (day14Price) add(`orderDate is exactly 14 days before today (${addDays(t, -14)}).`, (d) => sinceOrdered(d) === 14);
      else if (holds("today is more than 14 days after orderDate")) add(`orderDate is 15 to 30 days before today (${range(15, 30)}).`, (d) => between(sinceOrdered(d), 15, 30));
      else add(`orderDate is 2 to 13 days before today (${range(2, 13)}).`, (d) => between(sinceOrdered(d), 2, 13));
      break;
    default:
      break;
  }
  return reqs;
}

/**
 * What the customer message must say that code cannot check. The prompt lists these apart from
 * the requirements, which code checks one by one.
 */
export function messageNotes(slot: Slot): string[] {
  switch (slot.scenario) {
    case "return_inside_window":
      return ["Says the item is unused, undamaged and in its original packaging, or asks how returns and refunds work."];
    case "clearance_change_of_mind":
      return ["Says the item is undamaged and the customer simply changed their mind."];
    case "damaged_inside_window":
      return ["Reports that the item arrived damaged or defective."];
    case "damaged_late_report":
      return ["Reports that the item arrived damaged."];
    default:
      return [];
  }
}

/** The requirements a draft misses, as their prompt sentences. Empty means it passes. */
export function draftProblems(reqs: Requirement[], d: Draft): string[] {
  return reqs.filter((r) => !r.ok(d)).map((r) => r.text);
}
