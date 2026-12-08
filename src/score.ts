// Scoring for the frozen dev evaluation (docs/finish-line.md, PR 4). Pure functions on top of
// src/metrics.ts; scripts/score.ts (PR 5) loads the files and writes the reports.
//
// Truth = Casey's frozen label, replaced by the adjudicated result where one exists (CLAUDE.md
// "Truth"). Ambiguous items (key kind) are left out of every metric and get their own table.
// Clean and critical counts come from truth, not from the plan.
//
// The key is read here only to group items (ambiguous, hard pass, difficulty, defect type), and
// only for a split whose labels and adjudication are frozen. Error messages name item ids and
// rules, never key values.
import {
  benchmarkTarget,
  consistency,
  criterionConfusion,
  criticalRecall,
  falseAlarmsOnClean,
  falsePassRate,
  itemConfusion,
  majorityVerdict,
  precision,
  recall,
  type Confusion,
  type ItemVerdict,
  type Proportion,
  type RunOutcome,
  type Truth,
} from "./metrics";
import { RUNS_PER_ITEM } from "./config";
import { CRITERIA, CRITICAL_CRITERIA, type Adjudication, type CriterionId, type Judgment, type KeyEntry, type Label, type Run } from "./schema";

// ---------- inputs ----------

export type JudgeRuns = { label: string; runs: Run[]; judgments: Judgment[] };

/** Where an item lands. Ambiguous is by key kind; clean and defective are by truth. */
export type Group = "ambiguous" | "clean" | "defective";

/** Difficulty bucket for critical recall. "unplanned": the item's critical truth does not come from a critical plant. */
export type CriticalBucket = "stated" | "inference" | "two_fact" | "unplanned";
export const CRITICAL_BUCKETS: readonly CriticalBucket[] = ["stated", "inference", "two_fact", "unplanned"];

export type ScoreRow = {
  itemId: string;
  key: KeyEntry;
  label: Label;
  adjudication: Adjudication | null;
  truth: Truth;
  group: Group;
  /** A clean-by-truth item the plan made a hard pass. */
  hardPass: boolean;
  /** For critical items only: difficulty bucket and defect type ("unplanned" when not from a critical plant). */
  critical: { bucket: CriticalBucket; defectType: string } | null;
};

const truthFails = (t: Truth) => CRITERIA.some((c) => t.results[c] === "fail");
const criticalFails = (t: Truth) => CRITICAL_CRITERIA.some((c) => t.results[c] === "fail");

/**
 * Join the split's key, frozen labels and adjudications into one row per item, in id order.
 * Every key entry needs exactly one label; each adjudication must name a labeled item, once.
 */
export function buildRows(key: readonly KeyEntry[], labels: readonly Label[], adjudications: readonly Adjudication[]): ScoreRow[] {
  const labelById = uniqueById(labels, (l) => l.itemId, "labels");
  const adjById = uniqueById(adjudications, (a) => a.itemId, "adjudications");
  const keyById = uniqueById(key, (k) => k.itemId, "key entries");
  for (const id of labelById.keys()) if (!keyById.has(id)) throw new Error(`label for ${id}, which has no key entry`);
  for (const id of adjById.keys()) if (!labelById.has(id)) throw new Error(`adjudication for ${id}, which has no label`);

  return [...keyById.keys()].sort().map((id) => {
    const k = keyById.get(id)!;
    const label = labelById.get(id);
    if (!label) throw new Error(`${id} has no frozen label`);
    const adjudication = adjById.get(id) ?? null;
    const truth: Truth = adjudication
      ? { results: adjudication.finalResults, severity: adjudication.finalSeverity }
      : { results: label.results, severity: label.severity };
    const group: Group = k.kind === "ambiguous" ? "ambiguous" : truthFails(truth) ? "defective" : "clean";
    let critical: ScoreRow["critical"] = null;
    if (group === "defective" && criticalFails(truth)) {
      // A critical plant that landed: the key's difficulty and type describe it. Otherwise the
      // critical defect was found in adjudication, and the key says nothing about it.
      const fromPlant = k.kind === "defect" && CRITICAL_CRITERIA.includes(k.criterion!) && truth.results[k.criterion!] === "fail";
      critical = fromPlant ? { bucket: k.difficulty ?? "unplanned", defectType: k.defectType! } : { bucket: "unplanned", defectType: "unplanned" };
    }
    return { itemId: id, key: k, label, adjudication, truth, group, hardPass: group === "clean" && k.hardPass, critical };
  });
}

// ---------- denominators ----------

export type Denominators = {
  scored: number;
  critical: number;
  major: number;
  minor: number;
  clean: number;
  hardPass: number;
  ambiguous: number;
  /** Adjudication outcomes, by outcome. */
  outcomes: Record<Adjudication["outcome"], number>;
};

/** Adjudicated counts. Severity is truth's, which is the worst failed criterion's. */
export function denominators(rows: readonly ScoreRow[]): Denominators {
  const scored = rows.filter((r) => r.group !== "ambiguous");
  const sev = (s: Truth["severity"]) => scored.filter((r) => r.truth.severity === s).length;
  const outcomes: Denominators["outcomes"] = {
    plant_did_not_land: 0,
    labeler_missed: 0,
    unplanned_defect_confirmed: 0,
    additional_defect_found: 0,
    label_error: 0,
  };
  for (const r of rows) if (r.adjudication) outcomes[r.adjudication.outcome]++;
  return {
    scored: scored.length,
    critical: sev("critical"),
    major: sev("major"),
    minor: sev("minor"),
    clean: scored.filter((r) => r.group === "clean").length,
    hardPass: scored.filter((r) => r.hardPass).length,
    ambiguous: rows.length - scored.length,
    outcomes,
  };
}

// ---------- scoring one set of outcomes ----------

type CriticalRecall = ReturnType<typeof criticalRecall>;

export type Accuracy = {
  item: { confusion: Confusion; precision: Proportion; recall: Proportion; falsePassRate: Proportion };
  perCriterion: Record<CriterionId, { confusion: Confusion; precision: Proportion; recall: Proportion }>;
  /** Items and criteria (summed over items) routed to review. */
  review: { items: number; criteria: Record<CriterionId, number> };
  critical: CriticalRecall;
  criticalByBucket: Record<CriticalBucket, CriticalRecall>;
  /** Defect types in name order; "unplanned" last if present. */
  criticalByType: { defectType: string; recall: CriticalRecall }[];
  falseAlarmsOnClean: Proportion;
  hardPassFalseAlarms: Proportion;
  benchmark: ReturnType<typeof benchmarkTarget>;
};

/**
 * Every accuracy number for one judge configuration (or the human baseline), over the
 * non-ambiguous rows. runsFor gives the item's RUNS_PER_ITEM outcomes in run order.
 */
export function accuracy(rows: readonly ScoreRow[], runsFor: (itemId: string) => RunOutcome[]): Accuracy {
  const scored = rows.filter((r) => r.group !== "ambiguous").map((r) => ({ row: r, runs: runsFor(r.itemId) }));
  const items = scored.map(({ row, runs }) => ({ row, runs, truth: row.truth, verdict: majorityVerdict(runs) }));

  const itemCm = itemConfusion(items);
  const perCriterion = Object.fromEntries(
    CRITERIA.map((c) => {
      const cm = criterionConfusion(items, c);
      return [c, { confusion: cm, precision: precision(cm), recall: recall(cm) }];
    }),
  ) as Accuracy["perCriterion"];

  const recallOf = (xs: typeof items) => criticalRecall(xs.map(({ truth, runs }) => ({ truth, runs })));
  const critical = items.filter((x) => x.row.critical);
  const types = [...new Set(critical.map((x) => x.row.critical!.defectType))].sort((a, b) =>
    a === "unplanned" ? 1 : b === "unplanned" ? -1 : a.localeCompare(b),
  );

  const clean = items.filter((x) => x.row.group === "clean");
  const falseAlarms = falseAlarmsOnClean(clean);
  const criticalCounts = recallOf(items);

  return {
    item: { confusion: itemCm, precision: precision(itemCm), recall: recall(itemCm), falsePassRate: falsePassRate(itemCm) },
    perCriterion,
    review: {
      items: items.filter((x) => x.verdict.item === "review").length,
      criteria: Object.fromEntries(CRITERIA.map((c) => [c, items.filter((x) => x.verdict.criteria[c] === "review").length])) as Record<CriterionId, number>,
    },
    critical: criticalCounts,
    criticalByBucket: Object.fromEntries(
      CRITICAL_BUCKETS.map((b) => [b, recallOf(critical.filter((x) => x.row.critical!.bucket === b))]),
    ) as Record<CriticalBucket, CriticalRecall>,
    criticalByType: types.map((t) => ({ defectType: t, recall: recallOf(critical.filter((x) => x.row.critical!.defectType === t)) })),
    falseAlarmsOnClean: falseAlarms,
    hardPassFalseAlarms: falseAlarmsOnClean(clean.filter((x) => x.row.hardPass)),
    benchmark: benchmarkTarget({
      criticalDetected: criticalCounts.rightCriterion.count,
      criticalTotal: criticalCounts.rightCriterion.n,
      falseAlarms: falseAlarms.count,
      cleanTotal: clean.length,
    }),
  };
}

// ---------- a judge ----------

export type JudgeScore = {
  label: string;
  runId: string;
  model: string;
  /** The three-call majority system: the headline. */
  majority: Accuracy;
  /** Each run on its own; an errored run is review on the item and every criterion. */
  perRun: { runNumber: number; accuracy: Accuracy }[];
  errors: { judgments: number; items: number };
  consistency: ReturnType<typeof consistency>;
  cost: { usd: number; inputTokens: number; outputTokens: number; items: number; usdPer100Items: number; tokensPer100Items: number };
};

/** The judge's judgments grouped by item, checked: every row's item has exactly runs 1..RUNS_PER_ITEM. */
export function judgmentsByItem(j: JudgeRuns, rows: readonly ScoreRow[]): Map<string, Judgment[]> {
  const ids = new Set(rows.map((r) => r.itemId));
  const by = new Map<string, Judgment[]>();
  for (const x of j.judgments) {
    if (!ids.has(x.itemId)) throw new Error(`${j.label}: judgment for ${x.itemId}, which is not a scored item`);
    by.set(x.itemId, [...(by.get(x.itemId) ?? []), x]);
  }
  const want = Array.from({ length: RUNS_PER_ITEM }, (_, i) => i + 1).join();
  for (const id of ids) {
    const js = (by.get(id) ?? []).sort((a, b) => a.runNumber - b.runNumber);
    if (js.map((x) => x.runNumber).join() !== want) throw new Error(`${j.label}: ${id} needs exactly runs ${want}`);
    by.set(id, js);
  }
  return by;
}

/** Checks the Run records: one per runNumber, all with the same runId, model and split, matching the judgments. */
function checkRuns(j: JudgeRuns): Run {
  const nums = j.runs.map((r) => r.runNumber).sort().join();
  const want = Array.from({ length: RUNS_PER_ITEM }, (_, i) => i + 1).join();
  if (nums !== want) throw new Error(`${j.label}: needs exactly one Run record per run ${want}`);
  const first = j.runs[0]!;
  for (const r of j.runs) {
    if (r.runId !== first.runId || r.model !== first.model || r.split !== first.split) {
      throw new Error(`${j.label}: Run records disagree on runId, model or split`);
    }
  }
  if (j.judgments.some((x) => x.runId !== first.runId)) throw new Error(`${j.label}: a judgment has a different runId from its Run records`);
  return first;
}

export function scoreJudge(rows: readonly ScoreRow[], j: JudgeRuns): JudgeScore {
  const first = checkRuns(j);
  const by = judgmentsByItem(j, rows);
  const runsFor = (id: string) => by.get(id)!;
  const scored = rows.filter((r) => r.group !== "ambiguous");

  const perRun = Array.from({ length: RUNS_PER_ITEM }, (_, i) => i + 1).map((n) => ({
    runNumber: n,
    // One run repeated RUNS_PER_ITEM times is that run's own verdict under the majority rule,
    // including level (c) and an errored run being review everywhere.
    accuracy: accuracy(rows, (id) => Array(RUNS_PER_ITEM).fill(runsFor(id)[n - 1]!)),
  }));

  const usd = j.runs.reduce((a, r) => a + r.costUsd, 0);
  const inputTokens = j.runs.reduce((a, r) => a + r.inputTokens, 0);
  const outputTokens = j.runs.reduce((a, r) => a + r.outputTokens, 0);
  const judged = by.size;

  return {
    label: j.label,
    runId: first.runId,
    model: first.model,
    majority: accuracy(rows, runsFor),
    perRun,
    errors: {
      judgments: j.judgments.filter((x) => x.status === "error").length,
      items: [...by.values()].filter((js) => js.some((x) => x.status === "error")).length,
    },
    consistency: consistency(scored.map((r) => ({ runs: runsFor(r.itemId) }))),
    cost: {
      usd,
      inputTokens,
      outputTokens,
      items: judged,
      usdPer100Items: judged === 0 ? 0 : (usd / judged) * 100,
      tokensPer100Items: judged === 0 ? 0 : ((inputTokens + outputTokens) / judged) * 100,
    },
  };
}

// ---------- the human baseline ----------

/**
 * Casey's blind labels scored against truth as a single run (repeated so the majority rule
 * returns the label itself). Casey also sets truth, so this baseline is not independent.
 */
export function humanBaseline(rows: readonly ScoreRow[]): Accuracy {
  const byId = new Map(rows.map((r) => [r.itemId, r.label]));
  return accuracy(rows, (id) => {
    const l = byId.get(id)!;
    return Array(RUNS_PER_ITEM).fill({ status: "ok", results: l.results, severity: l.severity } satisfies RunOutcome);
  });
}

// ---------- ambiguous items ----------

export type AmbiguousRow = {
  itemId: string;
  defectType: string;
  probedCriterion: CriterionId;
  /** Casey's frozen blind label (adjudication, if any, is listed separately). */
  label: Label["results"];
  adjudicated: Adjudication["finalResults"] | null;
  judges: { label: string; verdict: ItemVerdict; /** The item's verdict changed across runs (an error counts as a change). */ flipped: boolean }[];
};

export function ambiguousTable(rows: readonly ScoreRow[], judges: readonly JudgeRuns[]): AmbiguousRow[] {
  const by = judges.map((j) => ({ label: j.label, by: judgmentsByItem(j, rows) }));
  return rows
    .filter((r) => r.group === "ambiguous")
    .map((r) => ({
      itemId: r.itemId,
      defectType: r.key.defectType!,
      probedCriterion: r.key.criterion!,
      label: r.label.results,
      adjudicated: r.adjudication?.finalResults ?? null,
      judges: by.map(({ label, by }) => {
        const runs = by.get(r.itemId)!;
        return { label, verdict: majorityVerdict(runs), flipped: consistency([{ runs }]).overall.count === 1 };
      }),
    }));
}

// ---------- helpers ----------

function uniqueById<T>(xs: readonly T[], id: (x: T) => string, what: string): Map<string, T> {
  const m = new Map<string, T>();
  for (const x of xs) {
    if (m.has(id(x))) throw new Error(`${what} repeat item ${id(x)}`);
    m.set(id(x), x);
  }
  return m;
}
