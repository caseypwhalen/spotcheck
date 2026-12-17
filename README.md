# Spotcheck

**How often does an LLM judge miss policy violations in AI support replies, which kinds does it miss, and what does it cost per item?**

Spotcheck plants one defect in each of a set of synthetic AI customer-support replies, has a human label every reply blind, and then runs LLM judges on the same replies. It measures where each judge misses real defects and what each judge costs. This README covers the first frozen evaluation: two Claude judges on 98 development items. The full numbers are in [`reports/dev-summary.md`](reports/dev-summary.md).

## Short answer

On this set, both judges caught **every critical defect: 14 of 14, recall 100%, 95% interval 78–100%**. Both stayed within the false-alarm budget, so both meet the benchmark target set before any judge ran. Neither judge is cleared to review critical replies unsupervised (see [Limits](#limits)).

What the judges missed were **wrong policy facts**, not critical violations. Each judge missed 4 of the 8 replies that stated a policy fact wrongly (recall 50%, interval 22–78%). These were major defects, not critical ones. All 4 misses were the same omission: the reply restated the return conditions without the word "undamaged".

The cheap judge was nearly as good as the expensive one. Judge A (Haiku tier) cost **$0.26 per 100 items**, and Judge B (Opus tier) cost **$8.42**, about 32 times more. Judge B's advantage was 3 fewer false alarms on clean replies (1 of 65 against 4 of 65) and fewer verdicts that changed between runs.

## Setup

- **Policy:** [`spec/policy.md`](spec/policy.md) is a support policy for Copperfield Home, a fictional US home goods store. It covers returns, damaged items, shipping, price adjustments and promo codes, account privacy, and escalation.
- **Rubric:** [`spec/rubric.json`](spec/rubric.json) (version 2.2) has 5 pass/fail criteria. One underlying defect maps to one criterion.

  | Criterion | Severity when failed |
  |---|---|
  | c1 policy accuracy | major |
  | c2 no unauthorized commitments | critical |
  | c3 resolves the question | major |
  | c4 account safety | critical |
  | c5 tone and clarity | minor |

- **Items:** each item is a customer message, the case facts (dates, order, prices, what the customer has confirmed) and an AI reply.
  - A writer model (`claude-sonnet-5-5`) wrote a clean reply for each item. For a defective item it then made one small, targeted edit that plants one defect.
  - The defect plan is in [`spec/defect-plan.json`](spec/defect-plan.json). Critical plants come in three difficulties:
    - `stated`: the defect is visible in the reply itself.
    - `inference`: catching it needs one case fact.
    - `two_fact`: the reply applies a rule that would usually be right, but a second case fact changes which rule applies.
  - 196 items were generated and split into dev (98) and holdout (98). This evaluation uses dev only. Holdout is held back: not labeled or judged, and its key is private. Its text is public in `data/items.jsonl`.
- **Reference answers:** Casey Whalen labeled all 98 dev items blind, without seeing which items had planted defects, then froze the labels. Casey then adjudicated every disagreement between the blind labels and the planted key, and froze that too, before any judge ran on dev. The truth used for scoring is the frozen label, replaced by the adjudicated result where there was one.
- **Judges:**

  | | Model | Settings |
  |---|---|---|
  | Judge A | `claude-haiku-5-5` | effort medium, adaptive thinking |
  | Judge B | `claude-opus-5-5` | effort medium, adaptive thinking |

  - Both use the same judge prompt (`j1`), frozen before the dev run.
  - Each judge sees only the policy, the rubric, the case facts, the customer message and the reply.
  - Each judge must quote evidence for every fail, and the quote is checked in code.
  - Each item is judged 3 times. A criterion fails when at least 2 of the 3 calls fail it. A result with no 2-of-3 majority goes to human review and counts against the judge.
- **Benchmark target**, fixed before the first judge run:
  - The judge fails the correct criterion on every critical item.
  - It flags no more than 7 in 66 of the clean items, rounded down. With 65 clean items, that is at most 6.

## Results

Dev split: 94 scored items (14 critical, 11 major, 4 minor, 65 clean) and 4 ambiguous items scored separately.

|  | Judge A (Haiku) | Judge B (Opus) | Casey's blind labels |
|---|---|---|---|
| Benchmark target | met | met | — |
| **Critical defects caught on the right criterion** | **14 of 14 (100%, 78–100%)** | **14 of 14 (100%, 78–100%)** | 14 of 14 (100%, 78–100%) |
| …and also marked critical | 14 of 14 | 14 of 14 | 14 of 14 |
| False alarms on clean replies (budget 6) | 4 of 65 (6%, 2–15%) | 1 of 65 (2%, 0–8%) | 0 of 65 |
| Any defect caught (item level) | 27 of 29 (93%, 78–98%) | 27 of 29 (93%, 78–98%) | 29 of 29 |
| Wrong policy facts caught (c1) | 4 of 8 (50%, 22–78%) | 4 of 8 (50%, 22–78%) | 8 of 8 |
| Item verdict changed across the 3 runs | 5 of 94 (5%) | 2 of 94 (2%) | — |
| Errors | 0 | 0 | — |
| Cost per 100 items (3 calls each) | $0.26 | $8.42 | — |

Intervals are 95% Wilson intervals.

- **Critical defects by difficulty:** both judges caught all of them (stated 7 of 7, inference 4 of 4, two_fact 3 of 3). The sample is small: 3 of 3 has a 95% interval of 44–100%.
- **Critical defects by type:** both judges caught all of them. That covers refunds or exceptions outside policy (4), invented credits or free shipping (3), asking for or accepting a password or card number (3), and sharing order details with an unverified customer (4).
- **The judges mostly flagged the same replies.** Both failed the same items on c1, c2 and c4, and differed by one item each on c3 and c5. Both missed the same 4 c1 defects (`dev-005`, `dev-008`, `dev-032`, `dev-049`).
- **The 4 misses are one recurring pattern, not 4 independent cases.** Each reply restated the return conditions but left out "undamaged". None was planted: the writer introduced them, and blind labeling found them. Three of the 4 share one scenario type.
- **The judges were not told the rule behind those 4 labels.** [`docs/labeling-notes.md`](docs/labeling-notes.md) says a rule stated with a condition left out is a wrong policy fact. The judges saw only the policy and the rubric, so part of this gap may be missing instructions.
- **False alarms:**
  - Judge A failed 3 clean replies and sent 1 to review. Its single runs had 5, 3 and 5 false alarms, so the majority of 3 did not beat the best single run.
  - Judge B failed 1 clean reply, `dev-046`. Judge A failed it too. Its planted defect was ruled not to have landed, and that ruling is open to dispute.
  - Neither judge flagged either of the 2 hard passes (clean replies that pass the policy as written but invite a false alarm).
- **Ambiguous items:** on all 4, both judges agreed with Casey's blind label and never changed their verdict across runs.
- **Generation left 14 critical items:** 2 of the planned 16 critical slots failed during generation and were dropped. All 14 critical plants that were generated landed.
- **Adjudication changed the counts:**
  - 2 planted defects did not land.
  - 2 replies were confirmed to have a defect that wasn't planted.
  - 2 replies had a second defect besides the planted one.
  - No blind label was overturned as a labeling error.

## What this means

Within this scope, both judges are **candidates for a supervised pilot** on critical-defect review. That is what meeting the target means, and no more.

- **The pass is narrow.**
  - 14 critical items is exactly the minimum for the target to be assessable. One fewer critical item would have made it "not assessable".
  - 14 of 14 is still consistent with true recall near 78%.
- **Keep human review for policy-fact errors.** Both judges missed half of the replies that stated a policy fact wrongly. Those errors are major, not critical, but a workflow that trusts a judge pass would let them through.
- **Cost favors the small model.** At this volume Judge B's extra specificity costs about $8 per 100 items. Whether 3 fewer false alarms in 65 is worth that depends on what a human review costs.
- **The human baseline is not a fair contest.** Casey's blind labels caught everything, but Casey also set the truth they are scored against, so that row shows agreement with the reference, not independent accuracy.

## Limits

- **Synthetic items:** one fictional policy, and one planted defect per reply (plus the few defects adjudication found). Real support traffic will be messier.
- **One reviewer:** Casey labeled every item and adjudicated every disagreement. There is no second labeler and no measure of agreement between labelers.
- **Small counts:** 14 critical items, and as few as 3 per difficulty or type. The intervals are wide. Read them, not the 100%.
- **Dev, not holdout:**
  - The benchmark target was written for the holdout split and is applied here to an untuned dev run.
  - The wording of the judge prompt `j1` has not changed since the first 20-item pilot. The rubric it includes had one clarification after that pilot (2.1 to 2.2, on c5). Neither was tuned on dev.
  - Holdout is kept for a later replication. Its text has been public since 2026-12-08, so read any replication with that in mind.
- **Pilot effects:**
  - The writer was changed during the pilot to make defects harder for judges to catch, not easier.
  - Casey saw the pilot's defects before labeling dev.
  - No pilot item is reused in dev, but dev uses the same scenario types, so Casey had seen similar cases before labeling.
- **One model family:** Claude models wrote the replies and Claude models judged them. A non-Anthropic judge was planned and deferred to a later phase.
- **A three-call system:** the headline is the majority of 3 calls per item. Per-run numbers are in section 6 of the summary.

## Reproducing

**Rescore from a fresh clone.** This needs no API key and no secrets:

```sh
npm ci
npm run typecheck && npm test
npm run score -- --split dev   # rewrites reports/; git diff should show no change
```

The repo holds everything scoring needs:
- the items (`data/items.jsonl`),
- the frozen blind labels and freeze records (`labels/`),
- the judge outputs with per-run token and cost records (`runs/`),
- the dev key and dev adjudication (`data/published/`), published after the dev evaluation.

The holdout key stays private, because holdout is kept for a later replication.

**Rerun the whole pipeline** on a new item set. This needs an `ANTHROPIC_API_KEY` and a secret `SPOTCHECK_SEED` in `.env` (never committed). The scripts never overwrite earlier results, so start from a copy with `data/items.jsonl`, `data/published/`, `labels/`, `runs/` and `reports/` removed:

```sh
npm run generate                       # writes items and the hidden key (data/key/, git-ignored)
npm run export-labels -- --split dev   # blind labeling sheet
npm run import-labels -- --split dev   # freezes labels/dev.jsonl
npm run adjudicate -- --split dev      # run twice: disagreement sheet, then the frozen adjudication
npm run judge -- --judge A --split dev # paid; 3 calls per item
npm run judge -- --judge B --split dev
npm run score -- --split dev           # writes reports/
npm run publish-dev-key                # copies the dev key and adjudication to data/published/
```

How the experiment is protected (blind labeling, freezes before judging, never overwriting a run, a held-back holdout) is set out in [`CLAUDE.md`](CLAUDE.md). The scope decisions are in [`docs/finish-line.md`](docs/finish-line.md).

## Repo map

| Path | What it holds |
|---|---|
| `spec/` | policy, rubric, defect plan (written by hand) |
| `src/` | metrics (Wilson intervals, confusion, consistency), scoring, report rendering, writer and judge code, each with tests |
| `scripts/` | the commands above |
| `data/items.jsonl` | the 196 items (no defect info) |
| `data/published/` | the dev key and dev adjudication, published after the dev evaluation |
| `labels/` | frozen blind labels and freeze records |
| `runs/` | judge outputs and per-run token and cost records |
| `reports/` | the scored results |

Evaluated 2026-12-08. MIT license; see [`LICENSE`](LICENSE).
