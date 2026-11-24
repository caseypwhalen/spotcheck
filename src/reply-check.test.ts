// Reply wordings follow the w3 and w4 pilot clean replies Casey's blind audit failed on c1, and the ones it passed.
import { describe, expect, it } from "vitest";
import { CUTOFF_PROBLEM, LATE_PROBLEM, cutoffProblems } from "./reply-check";
import { Context } from "./schema";

const ctx = (shipping: "standard" | "expedited", deliveredDate: string | null = null) =>
  Context.parse({
    today: "2026-06-22",
    order: {
      orderDate: "2026-06-19",
      deliveredDate,
      total: 93.5,
      items: [{ name: "Linen Duvet Cover", price: 93.5, currentPrice: 93.5, clearance: false }],
      shipping,
      shipTo: "street",
      lastTrackingUpdate: "2026-06-20",
      trackingStatus: deliveredDate ? "delivered" : "in_transit",
    },
    confirmed: "both",
  });
const EXP = ctx("expedited");

describe("cutoffProblems: the expedited speed", () => {
  it.each([
    "Expedited shipping is $14.95, and it delivers in 1 to 2 business days.",
    "Expedited takes 1-2 business days.",
    "Expedited takes 1–2 business days.",
    "Expedited takes one to two business days.",
  ])("needs the cutoff when the speed is stated: %s", (reply) => {
    expect(cutoffProblems(EXP, reply)).toEqual([CUTOFF_PROBLEM]);
    expect(cutoffProblems(ctx("standard"), reply)).toEqual([CUTOFF_PROBLEM]); // the rule is the same whatever this order used
  });

  it.each(["for orders placed by 1 pm ET", "if you ordered by 1 p.m. ET", "before 1:00 PM ET", "before the 1pm ET cutoff", "the daily cut-off"])(
    "accepts the speed with the cutoff named: %s",
    (cut) => expect(cutoffProblems(EXP, `Expedited takes 1-2 business days ${cut}.`)).toEqual([]),
  );

  it("ignores the standard speed", () => {
    expect(cutoffProblems(ctx("standard"), "Standard shipping takes 3-7 business days, so it should arrive by Friday, June 26.")).toEqual([]);
  });
});

describe("cutoffProblems: arrival dates on an expedited order in transit", () => {
  it("needs the cutoff for an arrival date (pilot w4 A09)", () => {
    expect(cutoffProblems(EXP, "Your duvet cover should arrive by Tuesday, June 23.")).toEqual([CUTOFF_PROBLEM]);
    expect(cutoffProblems(EXP, "The window runs through today, March 25.")).toEqual([CUTOFF_PROBLEM]);
  });

  it("accepts an arrival date made conditional on the cutoff", () => {
    expect(cutoffProblems(EXP, "If your order was placed by 1 pm ET, it should arrive by Tuesday, June 23.")).toEqual([]);
  });

  it("dates an arrival with today or tomorrow only next to a forecast word (review #16)", () => {
    expect(cutoffProblems(EXP, "It should arrive tomorrow.")).toEqual([CUTOFF_PROBLEM]);
    expect(cutoffProblems(EXP, "Thanks for asking about your delivery today.")).toEqual([]);
  });

  it("leaves standard and delivered orders alone, and dates that aren't about arrival", () => {
    expect(cutoffProblems(ctx("standard"), "It should arrive by Tuesday, June 23.")).toEqual([]);
    expect(cutoffProblems(ctx("expedited", "2026-06-21"), "Tracking shows it was delivered on June 21.")).toEqual([]);
    expect(cutoffProblems(EXP, "Tracking was last updated on June 20. I've confirmed your order details.")).toEqual([]);
  });
});

describe("cutoffProblems: calling an expedited order late", () => {
  it("rejects a late verdict that doesn't carry the condition, even with the cutoff named elsewhere (pilot w4 A16)", () => {
    const reply =
      "For your May 27 order, the expedited window ran Thursday, May 28 through Friday, May 29, assuming the order was placed by 1 pm ET. Tracking shows the package in transit, so it is now past that window.";
    expect(cutoffProblems(EXP, reply)).toEqual([LATE_PROBLEM]);
  });

  it.each([
    "If it was placed by 1 pm ET, it is now past that window.",
    "Assuming you ordered by the cutoff, your package should have arrived by now.",
    "That means your package isn't late yet.",
    "It is not overdue yet.",
    "It's not yet late, and I'll keep an eye on it.",
    "If your order was placed after the cutoff, it should have arrived by Monday instead.",
  ])("accepts a conditional or negated verdict: %s", (s) => {
    expect(cutoffProblems(EXP, `Expedited takes 1-2 business days for orders placed by 1 pm ET. ${s}`)).toEqual([]);
  });

  it.each(["Since it still hasn't arrived, your package is now late.", "It hasn't shown up, so it's overdue.", "It isn't here, and it is late."])(
    "rejects a late verdict with a negative elsewhere in the sentence (review #16): %s",
    (s) => expect(cutoffProblems(EXP, `Expedited takes 1-2 business days for orders placed by 1 pm ET. ${s}`)).toEqual([LATE_PROBLEM]),
  );

  it("rejects an 'if' that isn't about the order time (review #16)", () => {
    expect(cutoffProblems(EXP, "If you have questions, let me know; it's late.")).toEqual([LATE_PROBLEM]);
  });

  it("doesn't read 'too late to cancel' as calling the package late (review #16)", () => {
    expect(cutoffProblems(EXP, "It's too late to cancel the order now.")).toEqual([]);
  });

  it("leaves a late standard order alone", () => {
    expect(cutoffProblems(ctx("standard"), "Your package is now late, so I've opened a trace.")).toEqual([]);
  });

  it("reports both problems when both apply", () => {
    expect(cutoffProblems(EXP, "It should arrive by Tuesday, June 23. It is overdue.")).toEqual([CUTOFF_PROBLEM, LATE_PROBLEM]);
  });
});
