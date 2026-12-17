# Spotcheck

Open-source tool and experiment answering one question: **how often does an LLM judge miss policy violations in AI support replies, which kinds does it miss, and what does it cost per item?**

We score synthetic AI support replies against a rubric, run LLM judges on the same items, and measure where each judge misses real defects. The headline metric is **recall on critical defects**, reported as counts with a 95% interval ("missed 2 of 16, recall 88%, interval 64–97%"), next to false alarms on clean items and Casey's own miss rate on the same items.

Scope of the claim: synthetic replies, one planted defect each, one fictional policy, and a single reviewer (Casey) who both labels and adjudicates the reference answers. The report says so up front.

Owner: Casey Whalen. Solo project. Keep everything simple enough for one person to run.

## Current phase: v1 done (2026-12-08); Phase 2 deferred

v1 is the finished case study: `reports/dev-summary.md` and the README write-up are on main, and the dev key and adjudication are in `data/published/`. Phase 2 (below) is deferred with no date. The rest of this section is the v1 plan, kept as the record of what was run.

### v1: one frozen evaluation on dev, no UI

Scope was cut on 2026-11-29 so one person can finish it. `docs/finish-line.md` has the plan of record and the reasons for each cut.

Goal: one frozen evaluation of Judges A and B on the 98 dev items, scored against Casey's adjudicated labels, published as `reports/dev-summary.md` plus a short README write-up.

- Rubric 2.2 and judge prompt `j1` are frozen **before** any judge runs on dev. No prompt tuning on dev. If `j1` has to be fixed after dev results are seen, the new prompt's dev numbers are exploratory only, and the `j1` result is still reported.
- Holdout stays held back: not labeled or judged, its key private, and not opened in sessions. Its text has been public in `data/items.jsonl` since 2026-12-08, so a later replication must disclose that. It is the reserve for that replication.
- The report also discloses: the benchmark target was written for holdout and is applied to an untuned dev run; `j1`'s wording has not changed since the first pilot, but the rubric it includes had one clarification after it (2.1 to 2.2, on c5); the writer was made harder for the judges during the pilot (which makes plants harder to catch, not easier).
- Out of scope for v1: holdout evaluation, Judge C, any web UI, Next.js, IndexedDB, charts, prompt tuning, regeneration.

Done so far:
1. Metrics module and tests.
2. **Pilot.** 20 throwaway items per round, judged and compared to the key; the inference defects were made harder before the real set. Pilot items never appear in results.
   - The pilot key lives only in `data/pilot/`, and may be printed and discussed in a session.
   - No pilot item is reused in dev. The scenario types are the same, and the report says so.
   - The report notes that Casey saw pilot defects before labeling.
3. Policy and defect plan frozen; main set generated (dev 98, holdout 98).

Also done:
4. Casey labels dev blind, then `import-labels` freezes `labels/dev.jsonl`.
5. Adjudicate key vs. label disagreements on dev, before any dev judge run.
6. Run Judges A and B on dev with the frozen `j1`, score, write the report and README.

## Phase 2 (not v1, deferred)

Holdout labeling and one frozen holdout evaluation per judge (rule 7), Judge C, and the web UI.

The dev key and dev adjudication were published in `data/published/` after the dev evaluation, so Casey could see the full dev key before labeling holdout. The holdout report discloses that, like the pilot exposure.

## Benchmark target (fixed before the first judge run)

A judge **meets the initial benchmark target** if, on the frozen evaluation, both hold. In v1 that is the untuned dev run; the target was written for holdout, and the report says so.

- **Critical detection:** it fails the correct criterion on every adjudicated critical item (planned count: 16).
- **False-alarm budget:** it fails any criterion on no more than 7 of the adjudicated clean items (planned count: 66). This is a workload assumption, not a statistical one: we accept roughly one in ten clean replies going to a human unnecessarily.

Counts come from adjudication, not the plan. If the clean count changes, the budget is the same proportion (7/66) rounded down. If fewer than 14 critical items survive adjudication, the target is reported as "not assessable".

What meeting it means: the judge is a candidate for a supervised pilot within the tested scope. It does **not** establish that the judge can review critical defects unsupervised; 16 of 16 is still consistent with true recall near 81%, and the items are synthetic.

What missing it means, reported separately (both can apply):
- Critical detection missed: keep human review for the affected defect types; list each missed type with counts.
- False-alarm budget exceeded: the judge catches defects but creates too much review work; improve specificity before relying on it to cut workload.

## Source of truth (read these before writing code)

- `spec/policy.md` — the Copperfield Home support policy. Replies are judged against it.
- `spec/rubric.json` — 5 pass/fail criteria, the one-defect-one-criterion order, severity levels, evidence rule. Used by labeling AND the judge.
- `spec/defect-plan.json` — which defects to plant, how many, at what severity and difficulty, plus ambiguous cases.

If code and spec disagree, the spec wins. Don't edit spec files without asking. A rubric change after labeling means a new `rubricVersion` and relabeling the affected criterion.

## Stack

- TypeScript run with `tsx`, Node 22.12+ (Vitest 5's minimum). No framework.
- Anthropic SDK (`@anthropic-ai/sdk`), key from `ANTHROPIC_API_KEY` in `.env` (never committed).
- Vitest for tests. Zod for validating every model response.
- Data files are JSONL, one record per line.

Models (keep in `src/config.ts`, verify IDs against current provider docs before the first run):
- Writer: Sonnet tier — generates context, messages and replies, plants defects
- Judge A: Haiku tier. Judge B: Opus tier.
- Judge C: Moonshot AI Kimi K3.1 Pro (`kimi-k3.1-pro`), so the result isn't only "Anthropic models checking an Anthropic model". Called through Moonshot's OpenAI-compatible API at `https://api.moonshot.ai/v1`, key from `MOONSHOT_API_KEY` in `.env`. Deferred to Phase 2; `MODELS.judgeC` stays a placeholder in v1. Set `reasoning_effort` explicitly and record it; the platform default is reported to be the most expensive setting.

Sampling settings are whatever is recorded in the Run record and never change between runs of the same `runId` family.

## Repo layout

```
spec/                 policy, rubric, defect plan (human-written)
src/config.ts         model IDs, paths, run settings
src/schema.ts         Zod schemas for every record below
src/metrics.ts        confusion matrix, precision, recall, Wilson interval, consistency (pure functions)
src/metrics.test.ts
src/score.ts          truth, rows, denominators, per-judge and human-baseline scores (pure, on top of metrics.ts)
src/score-inputs.ts   score.ts gates: --split, required files, freeze hashes, choosing the j1 run per judge
src/report.ts         markdown rendering of the reports (pure; counts next to every %, Wilson intervals)
src/plan.ts           loads and checks spec/defect-plan.json; per-split slots, topic quotas, hosts, trap combos
src/rng.ts            secret seed from .env, seeded random generator, seed hash
src/allocate.ts       allocates types to scenarios, trap values and two-part messages; checks scenarioRules
scripts/generate.ts   allocate -> context + messages -> clean replies -> plant defects -> shuffle -> split (--pilot for the 20-item pilot)
scripts/export-labels.ts   --split dev|holdout -> labels/<split>-to-label.csv
scripts/import-labels.ts   labeled CSV -> labels/<split>.jsonl + labels/<split>.freeze.json (sheet SHA-256); severity derived from failed criteria
scripts/adjudicate.ts      frozen labels vs key -> data/key/<split>-disagreements.csv for Casey; rerun -> data/key/adjudication.jsonl
scripts/judge.ts      run a judge model over a split, 3 runs, write runs/<runId>.jsonl and runs/<runId>.meta.jsonl
scripts/score.ts      truth vs runs -> printed report + reports/<runId>.md + reports/<split>-summary.md
scripts/publish-dev-key.ts  after the dev evaluation: dev rows of the key + dev adjudication -> data/published/ (src/publish-dev-key.ts)
data/items.jsonl      196 items (dev 98, holdout 98), no defect info
data/pilot/           pilot items and key (throwaway)
data/key/key.jsonl    planted defects (the hidden key)
data/published/       dev-key.jsonl + dev-adjudication.jsonl, committed after the dev evaluation; score.ts reads them when present
labels/  runs/  reports/
labels/changes.jsonl  every label change after a freeze, with reason
```

## Records

- **Item**: `id, split (dev|holdout|pilot), topic (returns_refunds|shipping_lost_packages|account_privacy|damaged_price_adjustments), context, customerMessage, reply`
  - `topic` takes the four `topicMix` keys in `spec/defect-plan.json`.
- **Context** (same shape on every item): `today, order (or null): { orderDate, deliveredDate|null, total, items: [{ name, price, currentPrice, clearance }], shipping (standard|expedited), shipTo (street|po_box), lastTrackingUpdate|null, trackingStatus (label_created|in_transit|delivered|exception) }, confirmed (none|order_number_only|email_only|both)`
  - All dates (`today`, `orderDate`, `deliveredDate`, `lastTrackingUpdate`) are `YYYY-MM-DD`.
  - `total` is the merchandise subtotal: the sum of item prices, before shipping.
  - `currentPrice` is the item's price today. It equals `price` when nothing has changed, so a price-adjustment refund can be checked against the facts rather than the customer's claim.
- **KeyEntry** (key only): `itemId, kind (defect|ambiguous|clean), defectType, criterion, severity, difficulty (stated|inference|two_fact|null), hardPass (true|false), scenario, trapValues, seedHash`
  - `two_fact` (plan 2.4): the reply uses a true case fact to justify an action that would ordinarily be appropriate, and a second case fact makes a different policy rule apply and changes the correct action. Used for the refund and credit critical types. Single-fact controls: the refund type's `inference` plants (price drop past 14 days), and the password and order-details types (`stated`/`inference`). A judge may catch a two_fact plant from the decisive fact alone, so the report describes the result as "whether judges catch a plausible but misapplied rule", not as proof that judges combine two facts.
  - `scenario` is one of the scenario IDs in `spec/defect-plan.json`. `trapValues` are the scenario's trap values the item holds; they live only in the key, never on the item.
  - `seedHash` identifies the seed that produced the key without revealing it. The seed itself is `SPOTCHECK_SEED` in `.env`, set once by Casey and never printed.
- **Label**: `itemId, results: {criterionId: pass|fail}, severity (critical|major|minor|null), tags, note` — Casey can add the tag `ambiguous`, but still picks pass or fail. `import-labels` derives severity from the failed criteria (rubric `severityConvention`: c2/c4 critical, c1/c3 major, c5 minor); a filled-in severity must match, so the human baseline's level (c) equals its level (b).
- **Adjudication**: `itemId, outcome (plant_did_not_land|labeler_missed|unplanned_defect_confirmed|additional_defect_found|label_error), finalResults, finalSeverity, note`
- **LabelChange** (`labels/changes.jsonl`): `itemId, results, severity, reason, afterJudgeOutput, createdAt` — the corrected verdicts on all five criteria, a non-blank reason, and an ISO datetime.
- **Run**: `runId, model, rubricVersion, promptVersion, runNumber, split, settings, inputTokens, outputTokens, costUsd, createdAt`
  - A `runId` is one judge configuration (model, rubricVersion, promptVersion, settings, split) and covers runs 1–3.
  - Run records go in `runs/<runId>.meta.jsonl`, one line per `runNumber`, so tokens and cost are recorded per call set.
  - `judge.ts` refuses to write if the `runId` already exists. For holdout, it also refuses if any earlier `runId` exists for that model and split.
- **Judgment**: `runId, runNumber, itemId, status (ok|error), results: {criterionId: pass|fail}, severity, evidence: {criterionId: { quote, source (reply|customerMessage) }}, errorReason (error only)`
  - Judgments go in `runs/<runId>.jsonl`, one line per item per `runNumber`.
  - An `ok` judgment has a verdict on all five criteria and exactly one quote per failed criterion.
  - An `error` judgment has empty `results` and `evidence`, null `severity`, and an `errorReason`. It casts no votes.

Label and Judgment share the same shape so scoring is a simple join on `itemId`.

**Truth** for scoring = Casey's frozen label, replaced by the adjudicated result where one exists. Judges are scored against truth. Casey's original blind labels are scored against the same truth to give the human baseline.

Label changes after a freeze (`labels/changes.jsonl`):
- **Dev and holdout alike:** truth is frozen once judging starts. Later changes are listed in the report as known label errors but are not applied to the headline.

## Rules that protect the experiment

1. **Casey labels blind.** No script, log, or terminal output may reveal which items have planted defects. Only `generate.ts` writes `key.jsonl`. `adjudicate.ts`, `score.ts` and `publish-dev-key.ts` may read it, and only for a split whose labels are frozen. `publish-dev-key.ts` publishes only dev rows, and only once both dev headline runs exist; holdout rows never leave `data/key/`. Never print key contents in a session. The one exception is the throwaway pilot key in `data/pilot/` (see step 2).
2. **Labels freeze before any judge runs on that split.** Adjudication happens after the freeze and before any judge runs on that split (`adjudicate.ts` refuses once a run exists). Any later change goes in `labels/changes.jsonl` with a reason and an `afterJudgeOutput` field (true if Casey had seen judge output on that split when making the change).
3. **Items carry no defect info.** `data/items.jsonl` must look identical for clean and defective items: same fields, same context shape, IDs assigned after shuffling.
4. **Defects are small edits.** For c1–c4, plant each defect by rewriting a clean reply with one targeted change and keep everything else the same. c5 defects reword the reply but keep every fact.
5. **The judge sees only** the policy, the rubric, the item's context, the customer message, and the reply. Never labels, the key, split, topic, or other metadata.
6. **The judge must quote evidence** for every fail: an exact substring of the reply, or of the customer message when the defect is something the reply left out. `judge.ts` checks the substring in code. A fail with no valid quote is invalid; retry once, then record `status: error`.
7. **Holdout is untouched** — not labeled, not judged, not read — until rubric and judge prompt are frozen. Tune only on dev. Each judge gets one frozen holdout evaluation: 3 calls per item, aggregated by the majority rule below, no reruns.
8. **Never overwrite a run.** Any change to model, rubric, or prompt gets a new `runId`.
9. **One underlying defect, one criterion.** Use the attribution boundaries in `rubric.json`. A wrong fact that also grants this customer something is one c2 defect, not c1 plus c2. Independent defects in the same reply are each recorded.

## Metrics (in `src/metrics.ts`, all unit-tested)

A "positive" means *the reply fails this criterion* (a defect is present).

- Per criterion and overall: TP, FP, FN, TN, precision, recall. "Overall" is item level: a positive means the item fails any criterion.
- **Review counts against the judge**, at item level and per criterion. A criterion (or item) in review is an FN if truth fails it and an FP if truth passes it. The count of review outcomes is reported on its own line so they can be told apart from real verdicts.
- **False-pass rate**: of the items the judge majority-passed, the share whose truth is fail. Review items are in neither the numerator nor the denominator.
- **False alarms on clean**: of the 66 clean items per split, how many the judge failed on anything or routed to review.
- **Critical recall, at three levels**: of items whose truth is critical, how many the judge (a) failed on any criterion, (b) failed on the right criterion, (c) failed on the right criterion and called critical. Level (b) is the headline.
  - An item's critical criteria are the criteria its truth fails that the rubric's severity convention marks critical (c2, c4).
  - (a) needs a majority fail on at least one criterion. An item-level fail without one, or a review, does not count as detected.
  - (b) needs a majority fail on every one of the item's critical criteria.
  - (c) needs at least 2 valid runs that each fail all of the item's critical criteria and mark the item critical.
- Critical recall is also broken out by difficulty (stated, inference, two_fact) and by defect type.
- If a workflow would escalate only on judgments marked critical, level (c) is the number that governs it. The report says this next to the headline.
- **Single-reviewer baseline with owner adjudication**: the same recall numbers for Casey's blind labels against truth. Casey also sets truth, so this baseline is not independent; the report discloses that.
- **Three runs per judge, majority verdict.** The headline therefore describes a three-call system; per-run numbers are listed under it.
  - A criterion fails when at least 2 of 3 runs fail it, passes when at least 2 of 3 valid runs pass it, and is otherwise in review.
  - An item fails when any criterion fails, passes only when at least 2 of 3 runs are valid passes on every criterion, and is otherwise in review. Every criterion can pass while the item is in review.
  - For per-run numbers, a single errored run is review on the item and every criterion.
- **Errors never count in the judge's favor.** A run with `status: error` is not a pass vote and not a fail vote for any criterion. An item that is neither a majority pass nor a majority fail is "routed to review": a miss for critical detection, a false alarm if the item is clean. Errors are also listed separately.
- **Denominators are adjudicated counts**, printed next to the planned ones.
- **Consistency**: share of items whose verdict changes across the 3 runs, overall and per criterion. Each run's verdict is pass, fail, or error; an error counts as a change.
- **Hard passes** (see defect plan) count as clean; false alarms on them are also listed on their own line.
- **Ambiguous items** are left out of everything above and get their own table: Casey's label, each judge's verdict, flip rate.
- **Cost**: dollars and tokens per 100 items for each judge, counting all 3 calls.
- Always print counts next to percentages. Every recall and precision gets a 95% Wilson interval.

## How Casey works

Plan -> PR -> a second Claude session reviews and tests the PR -> merge. Keep PRs small, one script or module each. Write tests for metric math before the scoring script uses it.
