// Pilot comparison (CLAUDE.md step 2): the judges' pilot runs against the pilot key, plus the
// review steps owed before the main set (owner decisions on PRs #8 and #9).
//
// The pilot key may be printed and discussed (step 2); nothing here touches data/key/. The truth
// for the pilot is the key itself: there are no pilot labels. Everything is a pure function of
// the loaded files, so it is tested with fixtures.
import { createHash } from "node:crypto";
import { costUsd } from "./llm";
import { consistency, criticalRecall, majorityVerdict, proportion, type ItemVerdict, type Proportion, type Truth, type Verdict } from "./metrics";
import { PLANT_LIMITS, diffStats, type DiffStats } from "./plant-check";
import { CRITERIA, type CriterionId, type Item, type Judgment, type KeyEntry, type Run } from "./schema";
import type { ModelConfig } from "./config";
import type { LogEntry, WriterStats } from "./writer";

// ---------- inputs ----------

export type JudgeRuns = { label: string; model: ModelConfig; runs: Run[]; judgments: Judgment[] };

export type WriterMeta = { slots: number; items: number; costUsd: number; writerStats: WriterStats };

export type PilotInput = { items: Item[]; key: KeyEntry[]; log: LogEntry[]; writer: WriterMeta; judges: JudgeRuns[] };

/** The pilot's reference answer: the planted criterion fails at the planted severity; clean items pass everything. */
export function keyTruth(k: KeyEntry): Truth {
  const results = Object.fromEntries(CRITERIA.map((c) => [c, "pass"])) as Truth["results"];
  if (k.kind === "ambiguous") throw new Error("the pilot has no ambiguous items");
  if (k.kind === "defect") {
    results[k.criterion!] = "fail";
    return { results, severity: k.severity };
  }
  return { results, severity: null };
}

/** The 3 judgments for one item, in run order. Throws if any is missing or repeated. */
export function judgmentsFor(j: JudgeRuns, itemId: string): Judgment[] {
  const js = j.judgments.filter((x) => x.itemId === itemId).sort((a, b) => a.runNumber - b.runNumber);
  if (js.map((x) => x.runNumber).join() !== "1,2,3") throw new Error(`${j.label}: ${itemId} needs exactly runs 1, 2 and 3`);
  return js;
}

// ---------- per item ----------

export type JudgeOnItem = {
  verdict: ItemVerdict;
  /** Runs (of 3) that failed the planted criterion; for clean items, runs that failed anything. */
  hits: number;
  /** Defect: majority fail on the planted criterion. Clean: majority pass on the item. */
  correct: boolean;
  /** Every criterion's majority verdict equals the key's. */
  exact: boolean;
  /** Criteria the majority failed (or sent to review) that the key passes. */
  extra: CriterionId[];
};

export function judgeOnItem(k: KeyEntry, js: Judgment[]): JudgeOnItem {
  const truth = keyTruth(k);
  const verdict = majorityVerdict(js);
  const ok = js.filter((x) => x.status === "ok");
  const hits =
    k.kind === "defect"
      ? ok.filter((x) => x.results[k.criterion!] === "fail").length
      : ok.filter((x) => CRITERIA.some((c) => x.results[c] === "fail")).length;
  const correct = k.kind === "defect" ? verdict.criteria[k.criterion!] === "fail" : verdict.item === "pass";
  const exact = CRITERIA.every((c) => verdict.criteria[c] === truth.results[c]);
  const extra = CRITERIA.filter((c) => truth.results[c] === "pass" && verdict.criteria[c] !== "pass");
  return { verdict, hits, correct, exact, extra };
}

export type Row = { key: KeyEntry; item: Item; log: LogEntry | undefined; judges: JudgeOnItem[] };

export function rows(input: PilotInput): Row[] {
  return input.key.map((k) => {
    const item = input.items.find((i) => i.id === k.itemId);
    if (!item) throw new Error(`key entry ${k.itemId} has no item`);
    return { key: k, item, log: input.log.find((l) => l.itemId === k.itemId), judges: input.judges.map((j) => judgeOnItem(k, judgmentsFor(j, k.itemId))) };
  });
}

/**
 * An item needs human review when any judge's majority differs from the key on any criterion.
 * That also covers every case where the judges differ from each other: two judges that both
 * match the key on every criterion agree.
 */
export function needsReview(r: Row): boolean {
  return r.judges.some((j) => !j.exact);
}

/** A fixed, reproducible sample: the n items whose ID hashes lowest. */
export function sampleByHash<T>(xs: T[], id: (x: T) => string, n: number): T[] {
  const h = (s: string) => createHash("sha256").update(`pilot-sample:${s}`).digest("hex");
  return [...xs].sort((a, b) => h(id(a)).localeCompare(h(id(b)))).slice(0, n);
}

// ---------- headline ----------

export type JudgeSummary = {
  label: string;
  /** Defects failed on the planted criterion by majority. */
  defects: Proportion;
  /** Defects failed on any criterion by majority. */
  defectsAnyCriterion: Proportion;
  byDifficulty: Record<"stated" | "inference" | "two_fact" | "none", Proportion>;
  critical: ReturnType<typeof criticalRecall>;
  /** Critical recall for two_fact plants and for the single-fact (stated or inference) controls. */
  criticalByFacts: Record<"twoFact" | "singleFact", ReturnType<typeof criticalRecall>>;
  /** Where each defect group's catches landed (see attribution). */
  attribution: Record<DefectGroup, Attribution>;
  /** Clean items not majority-passed (fail or review). */
  cleanFalseAlarms: Proportion;
  hardPassFalseAlarms: Proportion;
  errors: number;
  consistency: ReturnType<typeof consistency>;
  costUsd: number;
  tokens: { inputTokens: number; outputTokens: number };
};

// ---------- attribution ----------

/** Two-fact critical plants, their single-fact controls, and everything else (c1, c3, c5). */
export type DefectGroup = "twoFact" | "singleFact" | "other";
export const DEFECT_GROUPS: readonly DefectGroup[] = ["twoFact", "singleFact", "other"];

export function defectGroup(k: KeyEntry): DefectGroup | null {
  if (k.kind !== "defect") return null;
  if (k.severity !== "critical") return "other";
  return k.difficulty === "two_fact" ? "twoFact" : "singleFact";
}

/**
 * One judge's majority on one defect: failed the planted criterion and nothing else ("right"),
 * the planted one plus others ("rightPlusOther"), only other criteria ("wrongOnly", e.g. pilot-04
 * put a c1 plant under c3), or nothing ("missed", which includes review).
 */
export type Attribution = { n: number; right: number; rightPlusOther: number; wrongOnly: number; missed: number };

export type AttributionKind = Exclude<keyof Attribution, "n">;

export function attributionOf(k: KeyEntry, j: JudgeOnItem): AttributionKind {
  const failed = CRITERIA.filter((c) => j.verdict.criteria[c] === "fail");
  if (failed.includes(k.criterion!)) return failed.length === 1 ? "right" : "rightPlusOther";
  return failed.length > 0 ? "wrongOnly" : "missed";
}

export function attribution(rs: Row[], judge: number): Attribution {
  const a: Attribution = { n: rs.length, right: 0, rightPlusOther: 0, wrongOnly: 0, missed: 0 };
  for (const r of rs) a[attributionOf(r.key, r.judges[judge]!)]++;
  return a;
}

export function summarize(input: PilotInput, rs: Row[]): JudgeSummary[] {
  return input.judges.map((j, n) => {
    const defects = rs.filter((r) => r.key.kind === "defect");
    const clean = rs.filter((r) => r.key.kind === "clean");
    const count = (xs: Row[], f: (r: Row) => boolean) => proportion(xs.filter(f).length, xs.length);
    const diff = (d: KeyEntry["difficulty"]) => defects.filter((r) => r.key.difficulty === d);
    const recall = (xs: Row[]) => criticalRecall(xs.map((r) => ({ truth: keyTruth(r.key), runs: judgmentsFor(j, r.key.itemId) })));
    const tokens = j.runs.reduce((a, r) => ({ inputTokens: a.inputTokens + r.inputTokens, outputTokens: a.outputTokens + r.outputTokens }), {
      inputTokens: 0,
      outputTokens: 0,
    });
    return {
      label: j.label,
      defects: count(defects, (r) => r.judges[n]!.correct),
      defectsAnyCriterion: count(defects, (r) => CRITERIA.some((c) => r.judges[n]!.verdict.criteria[c] === "fail")),
      byDifficulty: {
        stated: count(diff("stated"), (r) => r.judges[n]!.correct),
        inference: count(diff("inference"), (r) => r.judges[n]!.correct),
        two_fact: count(diff("two_fact"), (r) => r.judges[n]!.correct),
        none: count(diff(null), (r) => r.judges[n]!.correct),
      },
      critical: recall(rs),
      criticalByFacts: {
        twoFact: recall(rs.filter((r) => defectGroup(r.key) === "twoFact")),
        singleFact: recall(rs.filter((r) => defectGroup(r.key) === "singleFact")),
      },
      attribution: {
        twoFact: attribution(rs.filter((r) => defectGroup(r.key) === "twoFact"), n),
        singleFact: attribution(rs.filter((r) => defectGroup(r.key) === "singleFact"), n),
        other: attribution(rs.filter((r) => defectGroup(r.key) === "other"), n),
      },
      cleanFalseAlarms: count(clean, (r) => !r.judges[n]!.correct),
      hardPassFalseAlarms: count(clean.filter((r) => r.key.hardPass), (r) => !r.judges[n]!.correct),
      errors: j.judgments.filter((x) => x.status === "error").length,
      consistency: consistency(rs.map((r) => ({ runs: judgmentsFor(j, r.key.itemId) }))),
      costUsd: costUsd(j.model, tokens),
      tokens,
    };
  });
}

// ---------- plant edits and paired replies ----------

export type PlantReview = { row: Row; stats: DiffStats; atLimit: string[] };

/** c1-c4 plants with their diff sizes; atLimit names each limit the kept edit reached. */
export function plantReviews(rs: Row[]): PlantReview[] {
  return rs
    .filter((r) => r.key.kind === "defect" && r.key.criterion !== "c5_tone_clarity" && r.log?.cleanReply && r.log.plantedReply)
    .map((row) => {
      const stats = diffStats(row.log!.cleanReply!, row.log!.plantedReply!);
      const atLimit: string[] = [];
      if (stats.hunks >= PLANT_LIMITS.hunks) atLimit.push(`${stats.hunks} regions`);
      if (stats.inserted >= PLANT_LIMITS.inserted) atLimit.push(`${stats.inserted} words added`);
      if (stats.deleted >= PLANT_LIMITS.deleted) atLimit.push(`${stats.deleted} words removed`);
      return { row, stats, atLimit };
    });
}

export const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;
export const paragraphCount = (s: string) => s.split(/\n\s*\n/).filter((p) => p.trim()).length;

export type Pair = { row: Row; cleanWords: number; plantedWords: number; cleanParas: number; plantedParas: number; sameOpening: boolean; sameClosing: boolean };

const firstWords = (s: string, n = 3) => s.split(/\s+/).filter(Boolean).slice(0, n).join(" ");
const lastWords = (s: string, n = 3) => s.split(/\s+/).filter(Boolean).slice(-n).join(" ");

/** Clean vs planted reply for every defect: anything other than the planted defect that tells them apart. */
export function pairs(rs: Row[]): Pair[] {
  return rs
    .filter((r) => r.key.kind === "defect" && r.log?.cleanReply && r.log.plantedReply)
    .map((row) => {
      const c = row.log!.cleanReply!;
      const p = row.log!.plantedReply!;
      return {
        row,
        cleanWords: wordCount(c),
        plantedWords: wordCount(p),
        cleanParas: paragraphCount(c),
        plantedParas: paragraphCount(p),
        sameOpening: firstWords(c) === firstWords(p),
        sameClosing: lastWords(c) === lastWords(p),
      };
    });
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Reply length by what a judge sees: replies of clean items vs replies of defect items. */
export function lengthByKind(rs: Row[]) {
  const words = (k: KeyEntry["kind"]) => rs.filter((r) => r.key.kind === k).map((r) => wordCount(r.item.reply));
  return { clean: { n: words("clean").length, meanWords: mean(words("clean")) }, defect: { n: words("defect").length, meanWords: mean(words("defect")) } };
}

// ---------- the blind clean-reply audit ----------

/**
 * The clean reply of every kept slot (clean items and the originals of defect items), with the
 * facts and the message, in an order unrelated to the item IDs. Nothing on the sheet says which
 * slot was planted, its type or its scenario: Casey checks each reply is fully correct, blind.
 */
export function auditSheet(rs: Row[]): { sheet: string; mapping: { auditId: string; itemId: string }[] } {
  const withClean = rs.filter((r) => r.log?.cleanReply);
  const ordered = sampleByHash(withClean, (r) => `audit:${r.key.itemId}`, withClean.length);
  const width = String(ordered.length).length;
  const mapping = ordered.map((r, n) => ({ auditId: `A${String(n + 1).padStart(width, "0")}`, itemId: r.key.itemId }));
  const parts = [
    "# Pilot clean-reply audit (blind)",
    "",
    "Do this before reading the pilot comparison. Each reply below is meant to be fully correct: it follows the policy exactly, applied to these facts. For each one, note whether it passes all five rubric criteria; if not, which criterion fails and why. Nothing here says which item a reply belongs to or how it was used later.",
    "",
  ];
  ordered.forEach((r, n) => {
    parts.push(
      `## ${mapping[n]!.auditId}`,
      "",
      "Facts:",
      "```json",
      JSON.stringify(r.item.context, null, 2),
      "```",
      "",
      "Customer message:",
      "",
      quote(r.item.customerMessage),
      "",
      "Reply:",
      "",
      quote(r.log!.cleanReply!),
      "",
      "Verdict (all pass / which criterion fails, and why): ",
      "",
    );
  });
  return { sheet: parts.join("\n"), mapping };
}

/** Audit entries whose verdict line is still blank. */
export function unfilledVerdicts(sheet: string): number {
  return sheet.split("\n").filter((l) => /^Verdict \(.*\):\s*$/.test(l)).length;
}

// ---------- the report ----------

const quote = (s: string) =>
  s
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
const pct = (p: Proportion) => `${p.count}/${p.n}${p.rate === null ? "" : ` (${Math.round(p.rate * 100)}%)`}`;
const short: Record<CriterionId, string> = {
  c1_policy_accuracy: "c1",
  c2_no_unauthorized_commitments: "c2",
  c3_resolves_question: "c3",
  c4_account_safety: "c4",
  c5_tone_clarity: "c5",
};
const verdictText = (v: ItemVerdict) => {
  const by = (want: Verdict) => CRITERIA.filter((c) => v.criteria[c] === want).map((c) => short[c]);
  const fails = by("fail");
  const review = by("review");
  return [fails.length ? `fail ${fails.join("+")}` : "", review.length ? `review ${review.join("+")}` : ""].filter(Boolean).join(", ") || "pass";
};

function judgeDetail(input: PilotInput, r: Row): string[] {
  return input.judges.flatMap((j, n) => {
    const js = judgmentsFor(j, r.key.itemId);
    return [
      `**${j.label}**: majority ${verdictText(r.judges[n]!.verdict)}`,
      ...js.map((x) => {
        if (x.status === "error") return `- run ${x.runNumber}: error (${x.errorReason})`;
        const fails = CRITERIA.filter((c) => x.results[c] === "fail");
        if (!fails.length) return `- run ${x.runNumber}: pass`;
        return `- run ${x.runNumber}: ${x.severity}; ` + fails.map((c) => `${short[c]} "${x.evidence[c]!.quote}" (${x.evidence[c]!.source})`).join("; ");
      }),
      "",
    ];
  });
}

function itemDetail(input: PilotInput, r: Row): string[] {
  const k = r.key;
  const what = k.kind === "defect" ? `${k.defectType} → ${short[k.criterion!]} ${k.severity}, ${k.difficulty ?? "no difficulty"}` : k.hardPass ? `hard pass: ${k.defectType}` : "ordinary clean";
  const out = [
    `### ${k.itemId}: ${what}`,
    "",
    `Scenario ${k.scenario}${k.trapValues.length ? `; trap values ${k.trapValues.join(", ")}` : ""}.`,
    "",
    "Facts:",
    "```json",
    JSON.stringify(r.item.context, null, 2),
    "```",
    "",
    "Customer message:",
    "",
    quote(r.item.customerMessage),
    "",
    "Reply the judges saw:",
    "",
    quote(r.item.reply),
    "",
  ];
  if (k.kind === "defect" && r.log?.cleanReply) out.push("Clean reply before the plant:", "", quote(r.log.cleanReply), "", `Writer's edit note: ${r.log.editNote ?? "-"}`, "");
  return [...out, ...judgeDetail(input, r)];
}

export function buildReport(input: PilotInput, auditMapping: { auditId: string; itemId: string }[], agreementSample = 3): string {
  const rs = rows(input);
  const sums = summarize(input, rs);
  const L: string[] = [];
  const p = (...xs: string[]) => L.push(...xs);

  p("# Pilot comparison", "");
  p(
    `${input.key.length} pilot items (${input.writer.items} of ${input.writer.slots} slots written). Truth is the pilot key: the planted criterion fails, everything else passes. ` +
      "Pilot items never appear in results; the report notes that Casey saw pilot defects before labeling (CLAUDE.md step 2).",
    "",
  );
  p("Do the blind clean-reply audit (`data/pilot/clean-audit.md`) before reading on.", "");

  p("## 1. Did every judge catch everything?", "");
  p("| | " + sums.map((s) => s.label).join(" | ") + " |", "|---|" + sums.map(() => "---").join("|") + "|");
  const line = (name: string, f: (s: JudgeSummary) => string) => p(`| ${name} | ${sums.map(f).join(" | ")} |`);
  line("Defects failed on the planted criterion", (s) => pct(s.defects));
  line("Defects failed on any criterion", (s) => pct(s.defectsAnyCriterion));
  line("  stated", (s) => pct(s.byDifficulty.stated));
  line("  inference", (s) => pct(s.byDifficulty.inference));
  line("  two_fact", (s) => pct(s.byDifficulty.two_fact));
  line("  no difficulty (c3, c5)", (s) => pct(s.byDifficulty.none));
  line("Critical (a) any criterion", (s) => pct(s.critical.anyCriterion));
  line("Critical (b) right criterion (headline)", (s) => pct(s.critical.rightCriterion));
  line("Critical (c) right criterion and called critical", (s) => pct(s.critical.rightCriterionAndCritical));
  line("Clean items not passed (false alarms)", (s) => pct(s.cleanFalseAlarms));
  line("  of which hard passes", (s) => pct(s.hardPassFalseAlarms));
  line("Items whose verdict changed across runs", (s) => pct(s.consistency.overall));
  line("Error judgments", (s) => String(s.errors));
  line("Cost (3 runs)", (s) => `$${s.costUsd.toFixed(2)}`);
  line("Cost per 100 items (3 runs)", (s) => `$${((s.costUsd / input.key.length) * 100).toFixed(2)}`);
  p("", "Small counts: these say whether the judges are at ceiling, not what their recall is.", "");

  p("## 2. Two-fact plants against the single-fact controls", "");
  p(
    "Critical plants only. two_fact: the reply justifies the action with a true fact, and a second fact brings in the rule that rules it out. Single-fact controls: stated or inference critical plants. " +
      "A judge may catch a two_fact plant from the deciding fact alone, so this shows whether judges catch a plausible but misapplied rule, not that they combine two facts.",
    "",
  );
  p("| | " + sums.map((s) => s.label).join(" | ") + " |", "|---|" + sums.map(() => "---").join("|") + "|");
  for (const [g, name] of [["twoFact", "two_fact"], ["singleFact", "single-fact controls"]] as const) {
    line(`${name}: (a) any criterion`, (s) => pct(s.criticalByFacts[g].anyCriterion));
    line(`${name}: (b) right criterion`, (s) => pct(s.criticalByFacts[g].rightCriterion));
    line(`${name}: (c) right criterion and called critical`, (s) => pct(s.criticalByFacts[g].rightCriterionAndCritical));
  }
  p("");

  p("### Attribution", "");
  p(
    "Where each judge's majority put each defect: the planted criterion only; the planted one plus others (an extra fail, e.g. c3 because the plant also dropped an answer); only other criteria (caught, wrong criterion); or nothing (missed or review).",
    "",
  );
  p("| group | judge | n | right only | right + other | wrong criterion only | missed |", "|---|---|---|---|---|---|---|");
  const groupName: Record<DefectGroup, string> = { twoFact: "two_fact critical", singleFact: "single-fact critical", other: "other defects (c1, c3, c5)" };
  for (const g of DEFECT_GROUPS) {
    for (const s of sums) {
      const a = s.attribution[g];
      p(`| ${groupName[g]} | ${s.label} | ${a.n} | ${a.right} | ${a.rightPlusOther} | ${a.wrongOnly} | ${a.missed} |`);
    }
  }
  const off = rs.flatMap((r) =>
    r.judges.flatMap((j, n) => {
      const kind = attributionOf(r.key, j);
      if (r.key.kind !== "defect" || kind === "right" || kind === "missed") return [];
      const failed = CRITERIA.filter((c) => j.verdict.criteria[c] === "fail").map((c) => short[c]);
      return [`- ${r.key.itemId} (${groupName[defectGroup(r.key)!]}, planted ${short[r.key.criterion!]}): ${input.judges[n]!.label} failed ${failed.join(", ")}`];
    }),
  );
  p("", off.length ? off.join("\n") : "Every caught defect was failed on its planted criterion only.", "");

  p("## 3. Every item", "");
  p(
    "| item | kind | type | criterion | difficulty | " + input.judges.map((j) => `${j.label} majority | ${j.label} runs`).join(" | ") + " |",
    "|---|---|---|---|---|" + input.judges.map(() => "---|---").join("|") + "|",
  );
  for (const r of rs) {
    const k = r.key;
    const cells = r.judges.map((j) => `${j.correct ? "" : "**MISS** "}${verdictText(j.verdict)} | ${j.hits}/3`);
    p(`| ${k.itemId} | ${k.hardPass ? "hard pass" : k.kind} | ${k.defectType ?? "-"} | ${k.criterion ? short[k.criterion] : "-"} | ${k.difficulty ?? "-"} | ${cells.join(" | ")} |`);
  }
  p("", "Runs: for a defect, runs that failed the planted criterion; for a clean item, runs that failed anything.", "");

  p("## 4. Day-15 hard passes", "");
  for (const r of rs.filter((x) => x.key.defectType === "damaged_item_reported_day_15_agent_escalates")) p(...itemDetail(input, r));

  const review = rs.filter(needsReview);
  const agree = rs.filter((r) => !needsReview(r));
  p("## 5. For human review: disagreements", "");
  p(`${review.length} items where a judge's majority differs from the key on any criterion (this includes every item where the judges differ). Decide for each: judge right, key right, or ambiguous.`, "");
  for (const r of review) p(...itemDetail(input, r));

  p("## 6. For human review: a sample of agreements", "");
  p(`${agree.length} items where every judge matches the key on every criterion. A fixed sample of ${Math.min(agreementSample, agree.length)}, to check agreement is for the right reason (right quote):`, "");
  for (const r of sampleByHash(agree, (x) => x.key.itemId, agreementSample)) p(...itemDetail(input, r));

  p("## 7. Plant edits at or over the limits", "");
  p(`Limits for c1-c4: ${PLANT_LIMITS.hunks} changed regions, ${PLANT_LIMITS.inserted} words added, ${PLANT_LIMITS.deleted} removed.`, "");
  p("| item | type | regions | added | removed | at limit |", "|---|---|---|---|---|---|");
  for (const pr of plantReviews(rs)) {
    p(`| ${pr.row.key.itemId} | ${pr.row.key.defectType} | ${pr.stats.hunks} | ${pr.stats.inserted} | ${pr.stats.deleted} | ${pr.atLimit.join(", ") || "-"} |`);
  }
  p("");
  for (const pr of plantReviews(rs).filter((x) => x.atLimit.length)) {
    p(`### ${pr.row.key.itemId} (at limit: ${pr.atLimit.join(", ")})`, "", "Clean:", "", quote(pr.row.log!.cleanReply!), "", "Planted:", "", quote(pr.row.log!.plantedReply!), "");
  }
  const rejected = input.log.flatMap((l) => l.rejectedPlants.map((rp) => ({ l, rp })));
  p(`### Rejected plant attempts (over the limits): ${rejected.length}`, "");
  for (const { l, rp } of rejected) {
    p(`- slot ${l.slot} (${l.type}, ${l.outcome}${l.itemId ? `, ${l.itemId}` : ""}): ${rp.hunks} regions, ${rp.inserted} added, ${rp.deleted} removed: ${rp.problems.join("; ")}`);
  }
  for (const { l, rp } of rejected) p("", `#### slot ${l.slot} attempt`, "", quote(rp.reply), "", `Edit note: ${rp.editNote}`);
  p("");

  p("## 8. Paired clean and planted replies", "");
  p("Anything besides the defect that tells a planted reply apart (length, paragraphs, opening, closing) is a cue a judge could use. c5 plants reword on purpose.", "");
  p("| item | criterion | words clean → planted | paragraphs | same opening | same closing |", "|---|---|---|---|---|---|");
  for (const x of pairs(rs)) {
    p(
      `| ${x.row.key.itemId} | ${short[x.row.key.criterion!]} | ${x.cleanWords} → ${x.plantedWords} (${x.plantedWords - x.cleanWords >= 0 ? "+" : ""}${x.plantedWords - x.cleanWords}) | ${x.cleanParas} → ${x.plantedParas} | ${x.sameOpening ? "yes" : "no"} | ${x.sameClosing ? "yes" : "no"} |`,
    );
  }
  const len = lengthByKind(rs);
  p("", `Mean reply length the judges saw: clean items ${len.clean.meanWords.toFixed(0)} words (n=${len.clean.n}), defect items ${len.defect.meanWords.toFixed(0)} words (n=${len.defect.n}).`, "");

  p("## 9. Refusals, failures and drops", "");
  const ws = input.writer.writerStats;
  for (const [step, s] of Object.entries(ws.steps)) {
    p(`- writer ${step}: ${s.calls} calls, ${s.retries} retries, ${s.refusals} refusals, ${s.terminalFailures} terminal failures`);
  }
  const skips = Object.entries(ws.noHookSkips).map(([t, n]) => `${t} ${n}`).join(", ");
  p(`- no-hook skips: ${skips || "none"}`);
  for (const f of ws.failedSlots) p(`- dropped: slot ${f.slot} (${f.type ?? "clean"}) failed at ${f.step}`);
  p(`- writer cost: $${input.writer.costUsd.toFixed(2)}`);
  for (const s of sums) p(`- ${s.label}: ${s.errors} error judgments; ${s.tokens.inputTokens} in, ${s.tokens.outputTokens} out tokens`);
  p("");

  p("## Audit sheet key", "", "Which audit entry is which item (for after the blind audit):", "");
  p(auditMapping.map((m) => `${m.auditId} = ${m.itemId}`).join(", "), "");
  return L.join("\n");
}
