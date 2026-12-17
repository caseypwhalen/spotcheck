// Markdown rendering for scripts/score.ts (docs/finish-line.md, PR 5). Pure functions: every
// number comes from src/score.ts / src/metrics.ts; this file only formats.
//
// Formatting rules (CLAUDE.md "Metrics"): a count next to every percentage, and a 95% Wilson
// interval on every recall and precision ("missed 2 of 16, recall 88%, interval 64–97%").
import { MIN_CRITICAL_FOR_TARGET, wilson, type Proportion, type ItemVerdict } from "./metrics";
import { splitSpecs, type Plan } from "./plan";
import { CRITICAL_BUCKETS, type Accuracy, type AmbiguousRow, type CriticalBucket, type Denominators, type JudgeScore } from "./score";
import { CRITERIA, type CriterionId, type LabelChange, type Results, type Run } from "./schema";

// ---------- planned counts ----------

export type Planned = {
  critical: number;
  major: number;
  minor: number;
  clean: number;
  hardPass: number;
  ambiguous: number;
  total: number;
  criticalByBucket: Record<CriticalBucket, number>;
  criticalByType: Record<string, number>;
};

/** The plan's per-split counts (spec/defect-plan.json perSplit, and the per-split slots for the breakdowns). */
export function plannedCounts(plan: Plan): Planned {
  const specs = splitSpecs(plan);
  const critical = specs.filter((s) => s.kind === "defect" && s.severity === "critical");
  const byBucket = Object.fromEntries(CRITICAL_BUCKETS.map((b) => [b, critical.filter((s) => s.difficulty === b).length])) as Record<CriticalBucket, number>;
  const byType: Record<string, number> = {};
  for (const s of critical) byType[s.type!] = (byType[s.type!] ?? 0) + 1;
  const p = plan.perSplit;
  return {
    critical: p.critical,
    major: p.major,
    minor: p.minor,
    clean: p.clean,
    hardPass: specs.filter((s) => s.hardPass).length,
    ambiguous: p.ambiguous,
    total: p.critical + p.major + p.minor + p.clean + p.ambiguous,
    criticalByBucket: byBucket,
    criticalByType: byType,
  };
}

// ---------- numbers ----------

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** "64–97%", or "n/a" with no denominator. */
export function interval(p: Proportion): string {
  if (!p.interval) return "n/a";
  return `${Math.round(p.interval.lower * 100)}–${Math.round(p.interval.upper * 100)}%`;
}

/** "14 of 16 (88%, 95% CI 64–97%)"; "0 of 0 (n/a)" with no denominator. */
export function prop(p: Proportion): string {
  if (p.rate === null) return `${p.count} of ${p.n} (n/a)`;
  return `${p.count} of ${p.n} (${pct(p.rate)}, 95% CI ${interval(p)})`;
}

/** "missed 2 of 16, recall 88%, interval 64–97%". */
export function recallSentence(p: Proportion): string {
  if (p.rate === null) return "no items to recall (0 of 0)";
  return `missed ${p.n - p.count} of ${p.n}, recall ${pct(p.rate)}, interval ${interval(p)}`;
}

const usd = (x: number) => `$${x.toFixed(2)}`;
const int = (x: number) => Math.round(x).toLocaleString("en-US");
const short = (c: CriterionId) => c.split("_")[0]!;

/** "pass", or the failed criteria: "fail c2, c4". */
export function resultsCell(r: Results): string {
  const fails = CRITERIA.filter((c) => r[c] === "fail").map(short);
  return fails.length ? `fail ${fails.join(", ")}` : "pass";
}

/** The majority verdict: "pass", "fail c3", "review", "fail c3; review c1". */
export function verdictCell(v: ItemVerdict): string {
  const fails = CRITERIA.filter((c) => v.criteria[c] === "fail").map(short);
  const reviews = CRITERIA.filter((c) => v.criteria[c] === "review").map(short);
  if (!fails.length && !reviews.length) {
    // Every criterion passes, but fewer than 2 runs passed everything: the item itself is in review.
    return v.item === "pass" ? "pass" : "review (no 2 runs pass every criterion)";
  }
  const parts: string[] = [];
  if (fails.length) parts.push(`fail ${fails.join(", ")}`);
  if (reviews.length) parts.push(`review ${reviews.join(", ")}`);
  return parts.join("; ");
}

const cell = (s: string) => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");

function table(header: string[], rows: string[][]): string[] {
  return [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)];
}

// ---------- benchmark ----------

export function benchmarkCell(a: Accuracy): string {
  const b = a.benchmark;
  if (b.status === "not_assessable") return `not assessable (${a.critical.rightCriterion.n} critical items, fewer than ${MIN_CRITICAL_FOR_TARGET})`;
  return b.status === "met" ? "met" : "not met";
}

/** What a missed target means, per CLAUDE.md "Benchmark target". Empty when met. */
export function benchmarkMisses(a: Accuracy): string[] {
  const out: string[] = [];
  if (!a.benchmark.criticalDetectionMet) {
    const missed = a.criticalByType.filter((t) => t.recall.rightCriterion.count < t.recall.rightCriterion.n);
    out.push("Critical detection missed: keep human review for these defect types:");
    for (const t of missed) out.push(`  - ${t.defectType}: ${recallSentence(t.recall.rightCriterion)}`);
  }
  if (!a.benchmark.falseAlarmBudgetMet) {
    out.push(
      `False-alarm budget exceeded: ${a.falseAlarmsOnClean.count} of ${a.falseAlarmsOnClean.n} clean items flagged, budget ${a.benchmark.falseAlarmBudget}. ` +
        "The judge catches defects but creates too much review work; improve specificity before relying on it to cut workload.",
    );
  }
  return out;
}

// ---------- report input ----------

/** One column of the report: a judge (with its run data) or Casey's blind labels (score null). */
export type Column = { name: string; accuracy: Accuracy; score: JudgeScore | null; run: Run | null };

export type ReportInput = {
  split: string;
  /** Items in the split's items.jsonl (planned slots minus writer drops). */
  items: number;
  planned: Planned;
  denominators: Denominators;
  judges: { score: JudgeScore; run: Run }[];
  /** Casey's blind labels scored against truth; null in a per-run report. */
  human: Accuracy | null;
  ambiguous: AmbiguousRow[];
  changes: LabelChange[];
  /** Other runIds on the split, not scored in v1. */
  exploratory: string[];
};

const columnsOf = (input: ReportInput): Column[] => [
  ...input.judges.map(({ score, run }) => ({ name: score.label, accuracy: score.majority, score, run })),
  ...(input.human ? [{ name: "Casey (blind labels)", accuracy: input.human, score: null, run: null }] : []),
];

// ---------- sections ----------

export function scopeSection(input: ReportInput): string[] {
  return [
    "## 1. Scope and disclosures",
    "",
    `- **What was measured:** LLM judges scoring ${input.items} synthetic AI support replies (the ${input.split} split) against a 5-criterion pass/fail rubric for one fictional policy (Copperfield Home). At most one defect was planted per reply; adjudication also confirmed some unplanned ones.`,
    "- **Reference answers:** a single reviewer (Casey) labeled every item blind, then adjudicated the disagreements between those labels and the planted key. Truth is the frozen label, replaced by the adjudicated result where one exists.",
    "- **Human baseline is not independent:** Casey's blind labels are scored against a truth Casey also set.",
    "- **Benchmark target:** written for the holdout split and applied here to an untuned dev run. Holdout is held back: not labeled or judged, and its key is private. Its text is public in `data/items.jsonl`.",
    `- **Judge prompt:** \`${input.judges[0]?.run.promptVersion ?? "j1"}\`'s wording has not changed since the first pilot; the rubric it includes had one clarification after that pilot (2.1 to 2.2, on c5). Both were frozen before any judge ran on ${input.split}; no prompt tuning on ${input.split}.`,
    "- **Writer hardened during the pilot:** the reply writer was changed during the pilot to make planted defects harder for judges to catch, not easier.",
    "- **Casey saw pilot defects before labeling.** Pilot items never appear in these results, but dev uses the same scenario types as the pilots, so Casey had seen similar cases.",
    "- **Three calls per item:** every judge number below is the majority of 3 calls (a three-call system); per-run numbers are in section 6.",
    "- Ambiguous items are left out of every metric and listed in section 8.",
    ...(input.exploratory.length
      ? [`- **Exploratory runs, not scored:** ${input.exploratory.map((id) => `\`${id}\``).join(", ")}. Only the frozen \`j1\` run of each judge is reported.`]
      : []),
    "",
  ];
}

/** " (14 of 14 is still consistent with true recall near 78%)": the Wilson lower bound for a perfect score on n items. Empty for n = 0. */
export function perfectRecallCaveat(n: number): string {
  const ci = wilson(n, n);
  return ci ? ` (${n} of ${n} is still consistent with true recall near ${Math.round(ci.lower * 100)}%)` : "";
}

export function headlineSection(input: ReportInput): string[] {
  const cols = columnsOf(input);
  const judgeOnly = (f: (s: JudgeScore) => string) => cols.map((c) => (c.score ? f(c.score) : "—"));
  const budget = cols[0]?.accuracy.benchmark.falseAlarmBudget ?? 0;
  const rows: string[][] = [
    ["Benchmark target", ...cols.map((c) => (c.score ? benchmarkCell(c.accuracy) : "—"))],
    ["**Critical recall (b), right criterion — headline**", ...cols.map((c) => `**${prop(c.accuracy.critical.rightCriterion)}**`)],
    ["Critical recall (a), any criterion", ...cols.map((c) => prop(c.accuracy.critical.anyCriterion))],
    ["Critical recall (c), right criterion and called critical", ...cols.map((c) => prop(c.accuracy.critical.rightCriterionAndCritical))],
    [`False alarms on clean (fail or review; budget ${budget})`, ...cols.map((c) => prop(c.accuracy.falseAlarmsOnClean))],
    ["False alarms on hard passes", ...cols.map((c) => prop(c.accuracy.hardPassFalseAlarms))],
    ["Items routed to review", ...cols.map((c) => String(c.accuracy.review.items))],
    ["Criteria routed to review (summed over items)", ...cols.map((c) => String(CRITERIA.reduce((a, k) => a + c.accuracy.review.criteria[k], 0)))],
    ["Errored judgments (items with any error)", ...judgeOnly((s) => `${s.errors.judgments} (${s.errors.items} ${s.errors.items === 1 ? "item" : "items"})`)],
    ["Cost per 100 items (all 3 calls)", ...judgeOnly((s) => usd(s.cost.usdPer100Items))],
    ["Tokens per 100 items (in + out, all 3 calls)", ...judgeOnly((s) => int(s.cost.tokensPer100Items))],
    ["Total cost (all 3 runs)", ...judgeOnly((s) => `${usd(s.cost.usd)} for ${s.cost.items} items`)],
  ];
  const out = ["## 2. Headline", "", ...table(["", ...cols.map((c) => c.name)], rows), ""];
  for (const c of cols) {
    out.push(`- **${c.name}:** critical defects on the right criterion: ${recallSentence(c.accuracy.critical.rightCriterion)}.`);
  }
  out.push(
    "",
    "Level (b) is the headline. If a workflow escalates only on judgments marked critical, level (c) is the number that governs it.",
    "",
    `The target: fail the right criterion on every adjudicated critical item, and flag no more than ${budget} of ${cols[0]?.accuracy.falseAlarmsOnClean.n ?? 0} clean items (7/66 of the clean count, rounded down). ` +
      `It is not assessable with fewer than ${MIN_CRITICAL_FOR_TARGET} critical items. Meeting it makes a judge a candidate for a supervised pilot within the tested scope; ` +
      `it does not show the judge can review critical defects unsupervised${perfectRecallCaveat(cols[0]?.accuracy.critical.rightCriterion.n ?? 0)}, and the items are synthetic.`,
    "",
  );
  for (const c of cols) {
    if (!c.score) continue;
    const misses = benchmarkMisses(c.accuracy);
    const heading = c.accuracy.benchmark.status === "not_assessable" ? "target not assessable, but" : "target not met";
    if (misses.length) out.push(`**${c.name}, ${heading}:**`, "", ...misses.map((m) => (m.startsWith("  ") ? m : `- ${m}`)), "");
  }
  return out;
}

export function denominatorSection(input: ReportInput): string[] {
  const d = input.denominators;
  const p = input.planned;
  const o = d.outcomes;
  return [
    "## 3. Denominators and adjudication",
    "",
    `Planned counts are per split before writer drops; ${input.items} items were generated for ${input.split}. Every metric uses the adjudicated counts.`,
    "",
    ...table(
      ["", "Planned", "Adjudicated"],
      [
        ["Critical", String(p.critical), String(d.critical)],
        ["Major", String(p.major), String(d.major)],
        ["Minor", String(p.minor), String(d.minor)],
        ["Clean", String(p.clean), String(d.clean)],
        ["of which hard passes", String(p.hardPass), String(d.hardPass)],
        ["Ambiguous (not scored)", String(p.ambiguous), String(d.ambiguous)],
        ["Scored items", String(p.total - p.ambiguous), String(d.scored)],
      ],
    ),
    "",
    "Adjudication outcomes on scored items:",
    "",
    ...table(
      ["Outcome", "Items"],
      [
        ["plant_did_not_land", String(o.plant_did_not_land)],
        ["labeler_missed", String(o.labeler_missed)],
        ["unplanned_defect_confirmed", String(o.unplanned_defect_confirmed)],
        ["additional_defect_found", String(o.additional_defect_found)],
        ["label_error", String(o.label_error)],
      ],
    ),
    "",
    `Ambiguous items adjudicated (still left out of every metric): ${d.ambiguousAdjudicated}.`,
    "",
  ];
}

export function criticalBreakdownSection(input: ReportInput): string[] {
  const cols = columnsOf(input);
  const out = [
    "## 4. Critical recall by difficulty and by defect type",
    "",
    "Buckets come from the plant only when it landed on its critical criterion; a critical defect found in adjudication is `unplanned`.",
    "",
  ];
  for (const c of cols) {
    const a = c.accuracy;
    out.push(`### ${c.name}`, "", "By difficulty:", "");
    out.push(
      ...table(
        ["Difficulty", "Planned", "(b) right criterion", "(a) any criterion", "(c) right criterion + critical"],
        CRITICAL_BUCKETS.map((b) => {
          const r = a.criticalByBucket[b];
          return [b, b === "unplanned" ? "—" : String(input.planned.criticalByBucket[b]), prop(r.rightCriterion), prop(r.anyCriterion), prop(r.rightCriterionAndCritical)];
        }),
      ),
      "",
      "By defect type:",
      "",
    );
    const seen = new Set(a.criticalByType.map((t) => t.defectType));
    const notLanded = Object.keys(input.planned.criticalByType).filter((t) => !seen.has(t)).sort();
    out.push(
      ...table(
        ["Defect type", "Planned", "(b) right criterion", "(a) any criterion", "(c) right criterion + critical"],
        [
          ...a.criticalByType.map(({ defectType, recall: r }) => [
            defectType,
            defectType === "unplanned" ? "—" : String(input.planned.criticalByType[defectType] ?? 0),
            prop(r.rightCriterion),
            prop(r.anyCriterion),
            prop(r.rightCriterionAndCritical),
          ]),
          ...notLanded.map((t) => [t, String(input.planned.criticalByType[t]), "no critical item after adjudication", "—", "—"]),
        ],
      ),
      "",
    );
  }
  return out;
}

export function perCriterionSection(input: ReportInput): string[] {
  const out = [
    "## 5. Per-criterion confusion",
    "",
    "A positive means the reply fails the criterion. Review counts against the judge: as a false negative when truth fails, as a false positive when truth passes; the review column shows how many of FN / FP came from review.",
    "",
  ];
  for (const c of columnsOf(input)) {
    const a = c.accuracy;
    const row = (name: string, cm: Accuracy["item"]["confusion"], pr: Proportion, rc: Proportion) => [
      name,
      String(cm.tp),
      String(cm.fp),
      String(cm.fn),
      String(cm.tn),
      `${cm.reviewFn} / ${cm.reviewFp}`,
      prop(pr),
      prop(rc),
    ];
    out.push(
      `### ${c.name}`,
      "",
      ...table(
        ["Criterion", "TP", "FP", "FN", "TN", "Review (FN / FP)", "Precision", "Recall"],
        [
          ...CRITERIA.map((k) => row(k, a.perCriterion[k].confusion, a.perCriterion[k].precision, a.perCriterion[k].recall)),
          row("item (fails any criterion)", a.item.confusion, a.item.precision, a.item.recall),
        ],
      ),
      "",
      `False-pass rate (items passed whose truth fails; review excluded): ${prop(a.item.falsePassRate)}.`,
      "",
    );
  }
  return out;
}

export function perRunSection(input: ReportInput): string[] {
  const out = ["## 6. Per-run numbers", "", "Each run on its own, scored like the majority (an errored run is review on the item and every criterion).", ""];
  for (const { score } of input.judges) {
    const row = (name: string, a: Accuracy) => [
      name,
      prop(a.critical.rightCriterion),
      prop(a.critical.anyCriterion),
      prop(a.critical.rightCriterionAndCritical),
      prop(a.falseAlarmsOnClean),
      prop(a.item.recall),
      prop(a.item.precision),
      String(a.review.items),
    ];
    out.push(
      `### ${score.label}`,
      "",
      ...table(
        ["", "Critical (b)", "Critical (a)", "Critical (c)", "False alarms on clean", "Item recall", "Item precision", "Items in review"],
        [...score.perRun.map((r) => row(`Run ${r.runNumber}`, r.accuracy)), row("Majority of 3", score.majority)],
      ),
      "",
    );
  }
  return out;
}

export function consistencySection(input: ReportInput): string[] {
  const js = input.judges.map((j) => j.score);
  return [
    "## 7. Consistency",
    "",
    "Share of scored items whose verdict changes across the 3 runs (an errored run counts as a change).",
    "",
    ...table(
      ["", ...js.map((s) => s.label)],
      [["item verdict", ...js.map((s) => prop(s.consistency.overall))], ...CRITERIA.map((c) => [c, ...js.map((s) => prop(s.consistency.perCriterion[c]))])],
    ),
    "",
  ];
}

export function ambiguousSection(input: ReportInput): string[] {
  const out = ["## 8. Ambiguous items", "", "Left out of every metric above. Judge columns show the majority verdict and whether the item verdict flipped across runs.", ""];
  if (!input.ambiguous.length) return [...out, "None.", ""];
  const names = input.ambiguous[0]!.judges.map((j) => j.label);
  return [
    ...out,
    ...table(
      ["Item", "Type", "Probes", "Casey (blind)", "Adjudicated", ...names.flatMap((n) => [n, `${n} flipped`])],
      input.ambiguous.map((r) => [
        r.itemId,
        r.defectType,
        short(r.probedCriterion),
        resultsCell(r.label),
        r.adjudicated ? resultsCell(r.adjudicated) : "—",
        ...r.judges.flatMap((j) => [verdictCell(j.verdict), j.flipped ? "yes" : "no"]),
      ]),
    ),
    "",
  ];
}

export function changesSection(input: ReportInput): string[] {
  const out = [
    "## 9. Label changes after the freeze",
    "",
    "Truth was frozen when judging started. Changes listed here are known label errors and are not applied to any number above.",
    "",
  ];
  if (!input.changes.length) return [...out, "None.", ""];
  return [
    ...out,
    ...table(
      ["Item", "Corrected verdict", "Severity", "Seen judge output", "Date", "Reason"],
      input.changes.map((c) => [c.itemId, resultsCell(c.results), c.severity ?? "—", c.afterJudgeOutput ? "yes" : "no", c.createdAt.slice(0, 10), c.reason]),
    ),
    "",
  ];
}

// ---------- documents ----------

/** reports/<split>-summary.md: Judges A and B and Casey's blind labels, sections 1–9. */
export function renderSummary(input: ReportInput): string {
  const title = `# Spotcheck ${input.split} evaluation: ${input.judges.map((j) => j.score.label).join(" vs ")}${input.human ? " vs Casey's blind labels" : ""}`;
  return [
    title,
    "",
    ...input.judges.map(({ score, run }) => `- ${score.label}: \`${score.runId}\` (${score.model}, rubric ${run.rubricVersion}, prompt ${run.promptVersion})`),
    "",
    ...scopeSection(input),
    ...headlineSection(input),
    ...denominatorSection(input),
    ...criticalBreakdownSection(input),
    ...perCriterionSection(input),
    ...perRunSection(input),
    ...consistencySection(input),
    ...ambiguousSection(input),
    ...changesSection(input),
  ].join("\n");
}

/** reports/<runId>.md: one judge's numbers. Scope, ambiguous items and label changes are in the summary. */
export function renderRunReport(input: ReportInput, judge: { score: JudgeScore; run: Run }): string {
  const one: ReportInput = { ...input, judges: [judge], human: null };
  const { score, run } = judge;
  return [
    `# ${score.label}: \`${score.runId}\``,
    "",
    `- Model: ${run.model}`,
    `- Split: ${run.split}; rubric ${run.rubricVersion}; prompt ${run.promptVersion}`,
    `- Settings: \`${JSON.stringify(run.settings)}\``,
    "",
    `Scope, disclosures, the comparison with Casey's blind labels, ambiguous items and label changes are in [${input.split}-summary.md](${input.split}-summary.md). Section numbers match it.`,
    "",
    ...headlineSection(one),
    ...denominatorSection(one),
    ...criticalBreakdownSection(one),
    ...perCriterionSection(one),
    ...perRunSection(one),
    ...consistencySection(one),
  ].join("\n");
}

/** The few lines the script prints: no item ids, no verdicts per item. */
export function terminalSummary(input: ReportInput): string[] {
  return input.judges.map(({ score }) => {
    const a = score.majority;
    return `${score.label}: critical (b) ${a.critical.rightCriterion.count} of ${a.critical.rightCriterion.n}; false alarms on clean ${a.falseAlarmsOnClean.count} of ${a.falseAlarmsOnClean.n} (budget ${a.benchmark.falseAlarmBudget}); benchmark ${benchmarkCell(a)}; ${usd(score.cost.usdPer100Items)} per 100 items`;
  });
}
