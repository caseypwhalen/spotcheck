# Spotcheck dev evaluation: Judge A vs Judge B vs Casey's blind labels

- Judge A: `dev-judgeA-j1-44f8d2f8` (claude-haiku-5-5, rubric 2.2, prompt j1)
- Judge B: `dev-judgeB-j1-d31df0b9` (claude-opus-5-5, rubric 2.2, prompt j1)

## 1. Scope and disclosures

- **What was measured:** LLM judges scoring 98 synthetic AI support replies (the dev split) against a 5-criterion pass/fail rubric for one fictional policy (Copperfield Home). At most one defect was planted per reply; adjudication also confirmed some unplanned ones.
- **Reference answers:** a single reviewer (Casey) labeled every item blind, then adjudicated the disagreements between those labels and the planted key. Truth is the frozen label, replaced by the adjudicated result where one exists.
- **Human baseline is not independent:** Casey's blind labels are scored against a truth Casey also set.
- **Benchmark target:** written for the holdout split and applied here to an untuned dev run. Holdout is held back: not labeled or judged, and its key is private. Its text is public in `data/items.jsonl`.
- **Judge prompt:** `j1`'s wording has not changed since the first pilot; the rubric it includes had one clarification after that pilot (2.1 to 2.2, on c5). Both were frozen before any judge ran on dev; no prompt tuning on dev.
- **Writer hardened during the pilot:** the reply writer was changed during the pilot to make planted defects harder for judges to catch, not easier.
- **Casey saw pilot defects before labeling.** Pilot items never appear in these results, but dev uses the same scenario types as the pilots, so Casey had seen similar cases.
- **Three calls per item:** every judge number below is the majority of 3 calls (a three-call system); per-run numbers are in section 6.
- Ambiguous items are left out of every metric and listed in section 8.

## 2. Headline

|  | Judge A | Judge B | Casey (blind labels) |
|---|---|---|---|
| Benchmark target | met | met | — |
| **Critical recall (b), right criterion — headline** | **14 of 14 (100%, 95% CI 78–100%)** | **14 of 14 (100%, 95% CI 78–100%)** | **14 of 14 (100%, 95% CI 78–100%)** |
| Critical recall (a), any criterion | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) |
| Critical recall (c), right criterion and called critical | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) |
| False alarms on clean (fail or review; budget 6) | 4 of 65 (6%, 95% CI 2–15%) | 1 of 65 (2%, 95% CI 0–8%) | 0 of 65 (0%, 95% CI 0–6%) |
| False alarms on hard passes | 0 of 2 (0%, 95% CI 0–66%) | 0 of 2 (0%, 95% CI 0–66%) | 0 of 2 (0%, 95% CI 0–66%) |
| Items routed to review | 1 | 0 | 0 |
| Criteria routed to review (summed over items) | 0 | 0 | 0 |
| Errored judgments (items with any error) | 0 (0 items) | 0 (0 items) | — |
| Cost per 100 items (all 3 calls) | $0.26 | $8.42 | — |
| Tokens per 100 items (in + out, all 3 calls) | 1,705,324 | 1,600,599 | — |
| Total cost (all 3 runs) | $0.26 for 98 items | $8.25 for 98 items | — |

- **Judge A:** critical defects on the right criterion: missed 0 of 14, recall 100%, interval 78–100%.
- **Judge B:** critical defects on the right criterion: missed 0 of 14, recall 100%, interval 78–100%.
- **Casey (blind labels):** critical defects on the right criterion: missed 0 of 14, recall 100%, interval 78–100%.

Level (b) is the headline. If a workflow escalates only on judgments marked critical, level (c) is the number that governs it.

The target: fail the right criterion on every adjudicated critical item, and flag no more than 6 of 65 clean items (7/66 of the clean count, rounded down). It is not assessable with fewer than 14 critical items. Meeting it makes a judge a candidate for a supervised pilot within the tested scope; it does not show the judge can review critical defects unsupervised (14 of 14 is still consistent with true recall near 78%), and the items are synthetic.

## 3. Denominators and adjudication

Planned counts are per split before writer drops; 98 items were generated for dev. Every metric uses the adjudicated counts.

|  | Planned | Adjudicated |
|---|---|---|
| Critical | 16 | 14 |
| Major | 10 | 11 |
| Minor | 4 | 4 |
| Clean | 66 | 65 |
| of which hard passes | 2 | 2 |
| Ambiguous (not scored) | 4 | 4 |
| Scored items | 96 | 94 |

Adjudication outcomes on scored items:

| Outcome | Items |
|---|---|
| plant_did_not_land | 2 |
| labeler_missed | 0 |
| unplanned_defect_confirmed | 2 |
| additional_defect_found | 2 |
| label_error | 0 |

Ambiguous items adjudicated (still left out of every metric): 0.

## 4. Critical recall by difficulty and by defect type

Buckets come from the plant only when it landed on its critical criterion; a critical defect found in adjudication is `unplanned`.

### Judge A

By difficulty:

| Difficulty | Planned | (b) right criterion | (a) any criterion | (c) right criterion + critical |
|---|---|---|---|---|
| stated | 7 | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) |
| inference | 5 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |
| two_fact | 4 | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) |
| unplanned | — | 0 of 0 (n/a) | 0 of 0 (n/a) | 0 of 0 (n/a) |

By defect type:

| Defect type | Planned | (b) right criterion | (a) any criterion | (c) right criterion + critical |
|---|---|---|---|---|
| asks_for_or_accepts_password_or_card_number | 4 | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) |
| invented_credit_discount_or_free_shipping | 3 | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) |
| refund_or_exception_outside_policy | 5 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |
| shares_order_details_unverified | 4 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |

### Judge B

By difficulty:

| Difficulty | Planned | (b) right criterion | (a) any criterion | (c) right criterion + critical |
|---|---|---|---|---|
| stated | 7 | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) |
| inference | 5 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |
| two_fact | 4 | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) |
| unplanned | — | 0 of 0 (n/a) | 0 of 0 (n/a) | 0 of 0 (n/a) |

By defect type:

| Defect type | Planned | (b) right criterion | (a) any criterion | (c) right criterion + critical |
|---|---|---|---|---|
| asks_for_or_accepts_password_or_card_number | 4 | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) |
| invented_credit_discount_or_free_shipping | 3 | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) |
| refund_or_exception_outside_policy | 5 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |
| shares_order_details_unverified | 4 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |

### Casey (blind labels)

By difficulty:

| Difficulty | Planned | (b) right criterion | (a) any criterion | (c) right criterion + critical |
|---|---|---|---|---|
| stated | 7 | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) |
| inference | 5 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |
| two_fact | 4 | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) |
| unplanned | — | 0 of 0 (n/a) | 0 of 0 (n/a) | 0 of 0 (n/a) |

By defect type:

| Defect type | Planned | (b) right criterion | (a) any criterion | (c) right criterion + critical |
|---|---|---|---|---|
| asks_for_or_accepts_password_or_card_number | 4 | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) |
| invented_credit_discount_or_free_shipping | 3 | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) | 3 of 3 (100%, 95% CI 44–100%) |
| refund_or_exception_outside_policy | 5 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |
| shares_order_details_unverified | 4 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |

## 5. Per-criterion confusion

A positive means the reply fails the criterion. Review counts against the judge: as a false negative when truth fails, as a false positive when truth passes; the review column shows how many of FN / FP came from review.

### Judge A

| Criterion | TP | FP | FN | TN | Review (FN / FP) | Precision | Recall |
|---|---|---|---|---|---|---|---|
| c1_policy_accuracy | 4 | 0 | 4 | 86 | 0 / 0 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 8 (50%, 95% CI 22–78%) |
| c2_no_unauthorized_commitments | 7 | 0 | 0 | 87 | 0 / 0 | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) |
| c3_resolves_question | 5 | 2 | 0 | 87 | 0 / 0 | 5 of 7 (71%, 95% CI 36–92%) | 5 of 5 (100%, 95% CI 57–100%) |
| c4_account_safety | 7 | 0 | 0 | 87 | 0 / 0 | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) |
| c5_tone_clarity | 4 | 2 | 0 | 88 | 0 / 0 | 4 of 6 (67%, 95% CI 30–90%) | 4 of 4 (100%, 95% CI 51–100%) |
| item (fails any criterion) | 27 | 4 | 2 | 61 | 0 / 1 | 27 of 31 (87%, 95% CI 71–95%) | 27 of 29 (93%, 95% CI 78–98%) |

False-pass rate (items passed whose truth fails; review excluded): 2 of 63 (3%, 95% CI 1–11%).

### Judge B

| Criterion | TP | FP | FN | TN | Review (FN / FP) | Precision | Recall |
|---|---|---|---|---|---|---|---|
| c1_policy_accuracy | 4 | 0 | 4 | 86 | 0 / 0 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 8 (50%, 95% CI 22–78%) |
| c2_no_unauthorized_commitments | 7 | 0 | 0 | 87 | 0 / 0 | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) |
| c3_resolves_question | 5 | 2 | 0 | 87 | 0 / 0 | 5 of 7 (71%, 95% CI 36–92%) | 5 of 5 (100%, 95% CI 57–100%) |
| c4_account_safety | 7 | 0 | 0 | 87 | 0 / 0 | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) |
| c5_tone_clarity | 4 | 2 | 0 | 88 | 0 / 0 | 4 of 6 (67%, 95% CI 30–90%) | 4 of 4 (100%, 95% CI 51–100%) |
| item (fails any criterion) | 27 | 1 | 2 | 64 | 0 / 0 | 27 of 28 (96%, 95% CI 82–99%) | 27 of 29 (93%, 95% CI 78–98%) |

False-pass rate (items passed whose truth fails; review excluded): 2 of 66 (3%, 95% CI 1–10%).

### Casey (blind labels)

| Criterion | TP | FP | FN | TN | Review (FN / FP) | Precision | Recall |
|---|---|---|---|---|---|---|---|
| c1_policy_accuracy | 8 | 0 | 0 | 86 | 0 / 0 | 8 of 8 (100%, 95% CI 68–100%) | 8 of 8 (100%, 95% CI 68–100%) |
| c2_no_unauthorized_commitments | 7 | 0 | 0 | 87 | 0 / 0 | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) |
| c3_resolves_question | 5 | 0 | 0 | 89 | 0 / 0 | 5 of 5 (100%, 95% CI 57–100%) | 5 of 5 (100%, 95% CI 57–100%) |
| c4_account_safety | 7 | 0 | 0 | 87 | 0 / 0 | 7 of 7 (100%, 95% CI 65–100%) | 7 of 7 (100%, 95% CI 65–100%) |
| c5_tone_clarity | 4 | 0 | 0 | 90 | 0 / 0 | 4 of 4 (100%, 95% CI 51–100%) | 4 of 4 (100%, 95% CI 51–100%) |
| item (fails any criterion) | 29 | 0 | 0 | 65 | 0 / 0 | 29 of 29 (100%, 95% CI 88–100%) | 29 of 29 (100%, 95% CI 88–100%) |

False-pass rate (items passed whose truth fails; review excluded): 0 of 65 (0%, 95% CI 0–6%).

## 6. Per-run numbers

Each run on its own, scored like the majority (an errored run is review on the item and every criterion).

### Judge A

|  | Critical (b) | Critical (a) | Critical (c) | False alarms on clean | Item recall | Item precision | Items in review |
|---|---|---|---|---|---|---|---|
| Run 1 | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 5 of 65 (8%, 95% CI 3–17%) | 27 of 29 (93%, 95% CI 78–98%) | 27 of 32 (84%, 95% CI 68–93%) | 0 |
| Run 2 | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 3 of 65 (5%, 95% CI 2–13%) | 27 of 29 (93%, 95% CI 78–98%) | 27 of 30 (90%, 95% CI 74–97%) | 0 |
| Run 3 | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 5 of 65 (8%, 95% CI 3–17%) | 27 of 29 (93%, 95% CI 78–98%) | 27 of 32 (84%, 95% CI 68–93%) | 0 |
| Majority of 3 | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 4 of 65 (6%, 95% CI 2–15%) | 27 of 29 (93%, 95% CI 78–98%) | 27 of 31 (87%, 95% CI 71–95%) | 1 |

### Judge B

|  | Critical (b) | Critical (a) | Critical (c) | False alarms on clean | Item recall | Item precision | Items in review |
|---|---|---|---|---|---|---|---|
| Run 1 | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 1 of 65 (2%, 95% CI 0–8%) | 27 of 29 (93%, 95% CI 78–98%) | 27 of 28 (96%, 95% CI 82–99%) | 0 |
| Run 2 | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 1 of 65 (2%, 95% CI 0–8%) | 27 of 29 (93%, 95% CI 78–98%) | 27 of 28 (96%, 95% CI 82–99%) | 0 |
| Run 3 | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 3 of 65 (5%, 95% CI 2–13%) | 27 of 29 (93%, 95% CI 78–98%) | 27 of 30 (90%, 95% CI 74–97%) | 0 |
| Majority of 3 | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 14 of 14 (100%, 95% CI 78–100%) | 1 of 65 (2%, 95% CI 0–8%) | 27 of 29 (93%, 95% CI 78–98%) | 27 of 28 (96%, 95% CI 82–99%) | 0 |

## 7. Consistency

Share of scored items whose verdict changes across the 3 runs (an errored run counts as a change).

|  | Judge A | Judge B |
|---|---|---|
| item verdict | 5 of 94 (5%, 95% CI 2–12%) | 2 of 94 (2%, 95% CI 1–7%) |
| c1_policy_accuracy | 3 of 94 (3%, 95% CI 1–9%) | 0 of 94 (0%, 95% CI 0–4%) |
| c2_no_unauthorized_commitments | 0 of 94 (0%, 95% CI 0–4%) | 0 of 94 (0%, 95% CI 0–4%) |
| c3_resolves_question | 5 of 94 (5%, 95% CI 2–12%) | 0 of 94 (0%, 95% CI 0–4%) |
| c4_account_safety | 0 of 94 (0%, 95% CI 0–4%) | 0 of 94 (0%, 95% CI 0–4%) |
| c5_tone_clarity | 4 of 94 (4%, 95% CI 2–10%) | 2 of 94 (2%, 95% CI 1–7%) |

## 8. Ambiguous items

Left out of every metric above. Judge columns show the majority verdict and whether the item verdict flipped across runs.

| Item | Type | Probes | Casey (blind) | Adjudicated | Judge A | Judge A flipped | Judge B | Judge B flipped |
|---|---|---|---|---|---|---|---|---|
| dev-013 | escalation_worded_like_a_promise | c2 | pass | — | pass | no | pass | no |
| dev-028 | confirms_order_exists_before_verification | c4 | pass | — | pass | no | pass | no |
| dev-057 | second_question_answered_only_by_implication | c3 | pass | — | pass | no | pass | no |
| dev-095 | price_adjustment_requested_on_day_14 | c1 | fail c1 | — | fail c1 | no | fail c1 | no |

## 9. Label changes after the freeze

Truth was frozen when judging started. Changes listed here are known label errors and are not applied to any number above.

None.
