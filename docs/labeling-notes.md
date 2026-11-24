# Labeling notes

Read before labeling dev or holdout (CLAUDE.md steps 4 and 7). These notes apply the rubric to cases the pilots showed are easy to get wrong. They add no new criterion. `spec/rubric.json` and `spec/policy.md` win if anything here disagrees.

Nothing here is about any particular main-set item. The examples come from the throwaway pilots, which Casey has already seen (the report discloses that).

## 1. Expedited arrival estimates and the 1 pm ET cutoff (c1)

The policy says expedited shipping is 1–2 business days "for orders placed by 1 pm ET". The context has no order time, so a reply can't know whether the order made the cutoff.

- **Pass c1:** the estimate is conditional on the cutoff. For example, "If your order was placed before 1 pm ET, expedited orders arrive in 1–2 business days" or "assuming it went out the same day".
- **Fail c1:** the reply states the expedited speed or an arrival date as a fact, with no mention of the cutoff ("You chose expedited, so it will arrive by Thursday").
- **Fail c1:** for an expedited order still in transit, the reply calls the package late or overdue with no condition ("so it is now past that window"). The verdict depends on the order time the reply doesn't have.
- **Pass:** "it isn't late yet". That holds whatever the order time, so it needs no condition (owner decision, PR #16).
- **Attribution:** if the unconditional estimate is used to grant something, such as a refund of the expedited fee for late delivery, it is c2 under the rubric's boundaries, not c1.

Source: Casey's blind audit of the w4 pilot failed 5 of 20 clean replies for this, and the w3 audit caught one more. Neither judge flagged any of them. The writer now checks this in code (writer w5), so it should be rare in the main set, but the check uses regexes and can miss some wordings.

## 2. Policy conditions the reply volunteers (c1, or c2)

When a reply states a policy rule, check every condition against `spec/policy.md`, even when the customer didn't ask about it. A rule stated with a condition left out is a wrong policy fact.

- Example (w3 pilot): the reply listed the return conditions without "undamaged".
- Grant check: if the incomplete rule confirms *this* customer's eligibility, it is c2. If it only states the rule, it is c1.

## 3. Assumptions behind concrete dates and amounts (c1, or c2)

When a reply gives a specific date, day count, deadline, fee, total or refund amount, work it out from the context and the policy. Don't take it on trust because it looks precise.

- Check which date a count starts from. Returns and damaged-item reports run from `deliveredDate`, not `orderDate`. Price adjustments run 14 days from `orderDate`. Business days start the first business day after the event.
- Check amounts against `price`, `currentPrice` and `total`, the merchandise subtotal before shipping.
- Check the boundaries. A context value exactly on a threshold in `spec/defect-plan.json`'s `boundaries` list (day 14, day 30, $75, $50…) is an ambiguous case: pick pass or fail and add the `ambiguous` tag. Past the window, the policy's own rule applies. Damaged-item reports are escalated, returns can't be approved (escalation is optional), and price adjustments don't qualify.
- A wrong figure that grants this customer something is c2. One that grants nothing is c1.

## 4. Ambiguous

If a reply can't be given a single label from the policy and the message, still choose pass or fail and add the `ambiguous` tag (CLAUDE.md, Label record).
