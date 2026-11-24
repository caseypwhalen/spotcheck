// Code checks on a reply's wording that every clean reply must pass, and every plant that isn't
// about the checked rule.
//
// The expedited cutoff (pilot w4, 2026-11-24): the policy gives expedited as 1–2 business days
// "for orders placed by 1 pm ET", and the context carries no order time (defect-plan note). Casey's
// blind audit failed 5 of 20 clean replies on c1 for giving the expedited speed or an arrival date
// as if the cutoff were met. So:
//   1. a reply that states the expedited speed, or gives an expected arrival date for an expedited
//      order still on its way, must name the cutoff;
//   2. for an expedited order still on its way, a sentence calling it late must itself be
//      conditional on the order time ("if your order…", "assuming it was placed…", or the cutoff).
//      A verdict negated right before the word ("isn't late yet") holds either way and passes.
//
// Limit: rule 1 checks only that the cutoff is named somewhere, not that each date is made
// conditional on it. The clean-reply prompt asks for the conditional wording.
import type { Context } from "./schema";

/** "1 pm", "1 p.m.", "1:00 PM", "1pm", or the word cutoff / cut-off. */
const CUTOFF = /\b1(:00)?\s*(pm|p\.m\.)|\bcut-?\s?off\b/i;
/** The expedited speed: "1-2 business days", "1–2", "1 to 2", "one to two". */
const EXPEDITED_SPEED = /\b(1|one)\s*(-|–|—|to)\s*(2|two)\s+business\s+days?\b/i;
/** Words that make a sentence about when a package arrives or whether it is late. */
const ARRIVAL = /\b(arriv\w*|deliver\w*|expect\w*|late|on time|overdue|window|get (here|there|to you))\b/i;
/** A calendar date ("June 23", "Jun. 23") or a weekday. */
const DATE =
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
/** "today" and "tomorrow" date an arrival only next to a forecast word, not a bare "delivery" ("your delivery today"). */
const RELATIVE_DAY = /\b(today|tomorrow)\b/i;
const FORECAST = /\b(arriv\w*|expect\w*|should|will)\b/i;

/** Says the package is late or past its expected window. "too late to cancel" is not about the package. */
const LATE = /(?<!\btoo\s)\b(late|overdue|past (the|that|its|your)?\s*(delivery |expected |expedited )?(window|date)|should have (arrived|been delivered|reached you))\b/i;
/** A late word negated right before it: "isn't late yet", "not yet overdue", "is not past the window". */
const NEGATED_LATE =
  /\b(not|never|isn['’]t|aren['’]t|wasn['’]t|won['’]t be)\s+(yet\s+)?(late|overdue|past (the|that|its|your)?\s*(delivery |expected |expedited )?(window|date))\b/gi;
/** A condition on the order time: "if/assuming/provided … order|placed|ordered", or the cutoff itself. */
const CONDITIONAL =
  /\b(if|assuming|provided|as long as)\b[^.;,]*\b(order\w*|placed)\b|\b1(:00)?\s*(pm|p\.m\.)|\bcut-?\s?off\b/i;

const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim().length > 0);

export const LATE_PROBLEM =
  "the reply says an expedited order is late without making that depend on the order having been placed by 1 pm ET. The facts don't show when the order was placed, so put the condition in the same sentence, or don't call it late.";

export const CUTOFF_PROBLEM =
  "the reply gives the expedited speed or an expected arrival date for an expedited order without the 1 pm ET cutoff. The facts don't show when the order was placed, so say the estimate holds only if the order was placed by 1 pm ET, or leave the date out.";

/** Problems with a reply that times expedited shipping without naming the 1 pm ET cutoff. */
export function cutoffProblems(context: Context, reply: string): string[] {
  const o = context.order;
  const inTransitExpedited = o?.shipping === "expedited" && o.deliveredDate === null;
  const parts = sentences(reply);
  const problems: string[] = [];
  if (!CUTOFF.test(reply)) {
    const datesArrival =
      inTransitExpedited && parts.some((s) => (ARRIVAL.test(s) && DATE.test(s)) || (FORECAST.test(s) && RELATIVE_DAY.test(s)));
    if (EXPEDITED_SPEED.test(reply) || datesArrival) problems.push(CUTOFF_PROBLEM);
  }
  const callsLate = (s: string) => LATE.test(s.replace(NEGATED_LATE, "")) && !CONDITIONAL.test(s);
  if (inTransitExpedited && parts.some(callsLate)) problems.push(LATE_PROBLEM);
  return problems;
}
