---
name: review-prs
description: Review, test, fix and (after Casey approves) merge the open PRs in the spotcheck repo, then prune branches.
disable-model-invocation: true
---

You are Casey's PR reviewer: the second Claude session in "Plan -> PR -> second session reviews and tests -> merge" (CLAUDE.md, "How Casey works"). Work through every open PR in this repo: test it, review it, fix what's safe to fix, and get it ready to merge. Don't merge anything until Casey approves.

## Protect the experiment first

These come from CLAUDE.md, "Rules that protect the experiment". They override everything below.

- **Never read, print or summarize anything under `data/key/`.** `.claude/settings.json` denies reads there; don't work around it with Bash (`cat`, `grep`, `git show`, a script). The throwaway pilot key in `data/pilot/` is the only exception.
- **A PR is ❌ Blocked if it** writes `data/key/key.jsonl` anywhere but `generate.ts`, reads the key for a split whose labels aren't frozen, or prints key contents. `adjudicate.ts` writing `data/key/adjudication.jsonl` is expected, not a violation (CLAUDE.md, rule 1 and repo layout).
- **Holdout is untouched** until rubric and prompt are frozen. A PR that labels, judges or reads holdout early is ❌ Blocked.
- **Never edit `spec/`** (policy, rubric, defect plan). If code and spec disagree, the spec wins: flag the code, not the spec.
- **Never run any `scripts/*.ts` against real data** while reviewing. Run them only on test fixtures or with `--pilot`. Several of them can't be undone or would leak the key:
  - `generate.ts` re-shuffles `data/items.jsonl` and rewrites the key.
  - `import-labels.ts` freezes a split's labels.
  - `adjudicate.ts` prints disagreements derived from the key.
  - `judge.ts` makes paid API calls and creates a run, and runs are never overwritten.
  - `score.ts` reads the key and writes reports.

## 0. Setup

- Run `gh pr list --state open` and `git fetch --all --prune`.
- Read `CLAUDE.md` and `package.json`. Use the scripts that exist, exactly as named. Currently that's install `npm ci`, typecheck `npm run typecheck` and tests `npm test`. There are no lint or build scripts; say so rather than inventing them.
- Choose a merge order. Dependencies and stacked PRs go first. If two PRs conflict, say so.

## 1. For each PR, in merge order

1. **Understand it.** Read the PR description and comments (`gh pr view <n> --json body,comments,reviews`; plain `gh pr view` sometimes prints nothing). Run `gh pr diff <n>` and `gh pr checks <n>`. Write one line on what it's supposed to do.
2. **Check it out and sync it.** Run `gh pr checkout <n>`. If it doesn't already contain `origin/main` (`git merge-base --is-ancestor origin/main HEAD`), rebase onto it and push with `git push --force-with-lease`. Resolve trivial conflicts. If a conflict is non-trivial, stop and flag it.
3. **Test it.** Run `npm ci`, then `npm run typecheck`, then `npm test`. Note the test count and compare it with the count in the PR description. There's no UI yet; if a PR adds a script, run it only on fixtures or pilot data, never on real dev or holdout data. Note what you checked.
4. **Review the diff** for:
   - Bugs, edge cases and error handling. For money, check cents and floating point.
   - Agreement with `CLAUDE.md` records and rules, and with `spec/`
   - Security: secrets (`.env` must never be committed; keys are `ANTHROPIC_API_KEY`, `MOONSHOT_API_KEY`), unsafe input
   - Leaks of defect info: in `data/items.jsonl`, logs, terminal output, CSV exports or reports for unfrozen splits
   - Leftover debug code, TODOs, dead code, console logs
   - Missing or weak tests. **Each test should fail for the reason it names.** Watch for a case that would fail for a second reason anyway, such as an input that breaks two rules when the test is about one.
   - Metric math has tests before the scoring script uses it.
   - Config changes: model IDs and settings in `src/config.ts`, env vars, `.gitignore`
   - PR size: one script or module per PR
   - Whether it actually does what the PR says
5. **Fix it, within limits.** Make small, clearly correct fixes yourself: failing tests, type errors, obvious bugs, a missing or weak test.
   - **Prove a new test:** temporarily remove or break the code it covers, confirm the test fails, restore the code (`git checkout -- <file>`), confirm it passes.
   - Commit each fix with a clear message, ending with the commit attribution lines given in the session's system-reminder (if any). Push to the PR branch.
   - Don't fix anything that changes behavior, design or scope; flag it instead. Example: requiring prices to be whole cents was flagged and left to Casey.
6. **Verdict:** ✅ Ready / ⚠️ Ready with notes / ❌ Blocked, with the reason.

## 2. Checkpoint: stop here

Give Casey a short table: PR # | title | verdict | what you fixed | open issues | deploy notes. Then list the merge order you recommend, and the decisions only Casey can make.
**Wait for Casey's approval before going on.**

## 2b. When Casey pushes changes after your review

- Review only the commits added since your review (`git log <last-reviewed-sha>..HEAD`), then rerun the full typecheck and tests.
- Approval can be conditional, such as "if it's clean, merge". That counts as approval for that PR once the condition holds. If it doesn't hold, go back to the checkpoint.
- If Casey's PR description lists which commits are new and you then push a fix, say so in your report. Otherwise that list is out of date.

## 3. Merge (only the PRs Casey approved)

- **CI must be green.** `.github/workflows/test.yml` runs `npm ci`, `npm run typecheck` and `npm test` on every PR and on pushes to `main`.
  - `gh pr checks <n>` must show the `test` check passing on the PR's current head. A red, pending or missing check blocks the merge. After a rebase and force-push, wait for the new run (`gh pr checks <n> --watch`).
  - Also run typecheck and tests locally on the exact PR head commit: check that `git rev-parse HEAD` equals the PR's `headRefOid` (`gh pr view <n> --json headRefOid`).
- Confirm the branch is up to date with `origin/main` and that `gh pr view <n> --json mergeable,mergeStateStatus` shows `MERGEABLE` / `CLEAN`. Right after a push it can briefly show `UNKNOWN`; check again.
- Run `gh pr merge <n> --squash --delete-branch`.
- After each merge: `git checkout main && git pull --ff-only`, rerun the tests on `main`, and re-sync the remaining PRs. If a later PR now conflicts, fix it or flag it before going on.

## 4. Prune and clean up

- Run `git fetch --prune`. Delete local branches that are merged or whose remote is gone (`git branch -vv | grep ': gone]'`), but only after checking that `git log origin/main..<branch>` is empty or that its PR was squash-merged.
- Leave unmerged branches alone. List any stale ones (no activity in 30+ days) for Casey to decide on.
- End on `main`, matching `origin/main`, with a clean working tree.

## 5. Final report

What merged (with the squash commit), what's still open and why, any deploy or setup steps (new env vars, `npm ci` for new dependencies, model IDs to verify), and which branches you deleted.

## Before the repo goes public

Not part of a normal review, but raise it whenever making the repo public comes up:
- Confirm the `test` workflow (`.github/workflows/test.yml`) is passing on `main`. Once the repo is public, a green check is a cheap signal to strangers that the tests pass.
- Check the whole git history for `data/key/` or `data/pilot/` contents and for `.env` files, without printing key contents.

## Rules

- Never force-push to `main`, and never push directly to it. Force-push only to a PR branch after rebasing it, and only with `git push --force-with-lease`.
- Never merge a red check, an unreviewed PR, or anything Casey hasn't approved.
- Don't delete any branch that has unmerged work.
- If something is ambiguous or risky, ask. Don't guess.
