# Spotcheck v1: finish line

Decided 2026-11-29. This replaces the "Current phase / Next phase" order in CLAUDE.md, and PR 1 updates CLAUDE.md to match. It starts from the consultant's `finish_line_plan.md`, keeps its scope cuts and drops the new tooling it added.

## What v1 is

One frozen evaluation of Judges A (Haiku) and B (Opus) on the 98 dev items, scored against Casey's blind labels after adjudication, and published as one report plus a short write-up.

## Scope decisions

| Decision | Status |
|---|---|
| Freeze rubric 2.2 and judge prompt `j1` **before** any dev judge run. No tuning on dev. | **Adopted** |
| Dev becomes the single headline evaluation. The benchmark target (16 critical / ≤7 of 66 clean, scaled to adjudicated counts) is assessed on dev. | **Adopted** |
| Holdout stays sealed (not labeled, judged or read). It is the reserve for a later replication, not part of v1. | **Adopted** |
| Dev truth freezes once judging starts (holdout rule applied to dev). Later changes go in `labels/changes.jsonl` and are disclosed, not applied. | **Adopted** |
| Judge C (Kimi) deferred to Phase 2. `MODELS.judgeC` stays a placeholder. | **Adopted** |
| Web UI deferred to Phase 2. | **Adopted** |
| Local web labeling helper (`npm run label`, HTTP server, keyboard UI) | **Cut.** It is new UI work, which is what this plan exists to remove. Casey labels in the CSV that `export-labels` already writes. |
| Interactive readline adjudication with presets and draft-resume | **Replaced** with the same CSV round trip used for labels (see PR 3). It reuses `src/csv.ts`, can be resumed without extra code, and needs no terminal UI. |
| One large score PR | **Split in two** (pure module, then the report script), per CLAUDE.md's small-PR rule. |
| Casey types severity on every row | **Replaced:** import derives severity from the failed criteria (rubric `severityConvention`: c2/c4 → critical, c1/c3 → major, c5 → minor). A filled-in cell must match. |

**Rule if `j1` turns out broken on dev:** fix it as `j2`, but `j2`'s dev numbers are exploratory, not the headline. Only a holdout run (Phase 2) could give `j2` a clean result. The `j1` dev result is reported either way.

## Order of work

Each PR goes through the usual reviewer session. Casey merges.

**0. Merge open work.** #20 (`data/items.jsonl`), then #19 (export-labels).

**1. PR: CLAUDE.md + LabelChange schema** (docs + `src/schema.ts`)
- Rewrite the phase sections to match this file: single-shot dev, holdout sealed, C and UI in Phase 2.
- Dev label-change rule = holdout rule (disclosed, not applied after judging starts).
- Remove step 6's "tune the judge prompt" and holdout step 7 from v1.
- Add the `LabelChange` record: `itemId, results, severity, reason, afterJudgeOutput, createdAt`, strict Zod, with tests.
- Note that the report discloses: the benchmark target was written for holdout and is applied to an untuned dev run; `j1` was chosen on pilot data; the writer was hardened against the judges during the pilot (this makes the plants harder, not easier).

**2. PR: import-labels** (`src/import-labels.ts`, test, script, npm script)
- Every requirement in the import-labels brief from the #19 review: exact header (catches `;`-separated saves), BOM stripped and tested, tags trimmed and lowercased, empties dropped, only `ambiguous` allowed, c1–c5 exactly `pass|fail`, row-by-row id/context/customerMessage/reply match against `items.jsonl` (line endings ignored; errors give the row and column, never the content), the 98 dev ids exactly once each.
- Severity is derived as above. A blank cell is filled in; a mismatch is rejected.
- Dev only. Refuses if `labels/dev.jsonl` exists (`wx`). Never reads `data/key/`. Writes the sheet's SHA-256 into the freeze. Prints counts only.

**3. PR: adjudicate** (`src/adjudicate.ts`, test, script)
- `npm run adjudicate -- --split dev` writes `data/key/dev-disagreements.csv` (git-ignored with the key): item text, key fields, Casey's label, and blank `outcome`, `final c1..c5`, `note`.
- Running it again after Casey fills the sheet validates it with the `Adjudication` schema and writes `data/key/adjudication.jsonl`, or an empty file if there are no disagreements.
- Disagreement rules: clean or hard-pass item with any fail; defect item whose results differ from "planted criterion fails, the other four pass"; ambiguous item that fails any criterion other than the probed one.
- Guards: dev only; needs `labels/dev.jsonl`; refuses if any `runs/*.meta.jsonl` has `split: dev`; refuses if `adjudication.jsonl` exists. Uses only the dev entries of `key.jsonl`.
- Tested on synthetic fixtures only. No Claude session runs it on real data.

**4. PR: score module** (`src/score.ts`, test). Pure functions on top of `src/metrics.ts`, all tested first:
- Truth = labels overlaid with adjudication. Ambiguous items are separated out by key `kind`.
- Critical recall a/b/c, broken out by difficulty and by defect type.
- Human baseline: Casey's blind labels scored as a single run against truth.
- Hard-pass false alarms; cost per 100 items (3 calls); ambiguous table rows.

**5. PR: score script + report** (`scripts/score.ts`)
- Needs `labels/dev.jsonl` **and** `data/key/adjudication.jsonl`. Dev only. Validates every record it loads.
- Writes `reports/<runId>.md` for each run and `reports/dev-summary.md` (A vs B vs Casey).
- Report sections, in order:
  1. scope and disclosures
  2. headline (benchmark status; critical recall (b) as the headline with (a) and (c) beside it, and the note that (c) governs critical-only escalation; false alarms on clean vs budget; hard-pass line; errors and review counts; cost)
  3. planned vs adjudicated denominators and adjudication outcomes
  4. critical recall by difficulty and by type
  5. per-criterion confusion with Wilson intervals
  6. per-run numbers
  7. consistency (overall and per criterion)
  8. ambiguous table
  9. post-freeze label changes (or "None")

**Casey's steps** (in the terminal, after PRs 2 and 3 are merged):
1. `npm run export-labels -- --split dev`, then label all 98 rows blind in the CSV (read `docs/labeling-notes.md` first; back up the sheet while you work).
2. `npm run import-labels -- --split dev`, then commit `labels/dev.jsonl` right away. The commit date is the rule-2 evidence.
3. `npm run adjudicate -- --split dev`, fill in the disagreement sheet, then run it again to finalize.
4. `npm run judge -- --judge A --split dev --dry-run`, then the real runs for A and B (about $0.30 and $8.60).
5. After PR 5: `npm run score -- --split dev`.

PRs 4–5 can be written while Casey labels, since they need no real data.

**6. Write-up.** A short `README.md` case study built from `reports/dev-summary.md` (question, setup, headline with intervals, what it missed, cost, limits). Any session may read `reports/` once it exists.

## Explicitly not in v1

Holdout labeling and evaluation · Judge C · any web UI or charts · labeling helper · prompt tuning · new defect types or regeneration · spec edits.
