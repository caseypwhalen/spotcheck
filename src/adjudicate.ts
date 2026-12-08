// Adjudication of the frozen labels against the key (CLAUDE.md step 5, docs/finish-line.md PR 3).
// Pure functions; the script is scripts/adjudicate.ts.
//
// A CSV round trip, like labeling: the first run writes the disagreement sheet, Casey fills in
// outcome, final c1-c5 and note, and the second run turns it into Adjudication records.
//
// Blindness (rule 1): this module reads the key, so it is only ever called on a split whose labels
// are frozen. Its errors name rows, columns and rules, never key values or item text.
import { encodeCsv, parseCsv } from "./csv";
import { renderContext } from "./export-labels";
import { deriveSeverity, ImportError, sha256 } from "./import-labels";
import { Adjudication, CRITERIA, Item, KeyEntry, Label, type CriterionId, type Results, type Split } from "./schema";

export const OUTCOMES = Adjudication.shape.outcome.options;

const labelCol = (c: CriterionId) => `label_${c}` as const;
const finalCol = (c: CriterionId) => `final_${c}` as const;

/** Columns copied from the item, key and frozen label. Casey reads these; they must come back unchanged. */
export const FIXED_COLUMNS = [
  "id",
  "context",
  "customerMessage",
  "reply",
  "reason",
  "key_kind",
  "key_defectType",
  "key_criterion",
  "key_severity",
  "key_difficulty",
  "key_hardPass",
  ...CRITERIA.map(labelCol),
  "label_severity",
  "label_tags",
  "label_note",
] as const;
/** Columns Casey fills in. Final severity is derived from the final verdicts, as on import. */
export const FILL_COLUMNS = ["outcome", ...CRITERIA.map(finalCol), "note"] as const;
export const ADJ_HEADER = [...FIXED_COLUMNS, ...FILL_COLUMNS] as const;
type Column = (typeof ADJ_HEADER)[number];

/** The verdicts the key implies for a defect item: the planted criterion fails, the other four pass. */
export function plantedResults(criterion: CriterionId): Results {
  return Object.fromEntries(CRITERIA.map((c) => [c, c === criterion ? "fail" : "pass"])) as Results;
}

/**
 * Why a label disagrees with the key, or null if it doesn't (docs/finish-line.md, PR 3):
 * - clean or hard-pass item with any fail;
 * - defect item whose results differ from "planted criterion fails, the other four pass";
 * - ambiguous item that fails any criterion other than the probed one.
 */
export function disagreement(key: KeyEntry, label: Label): string | null {
  const failed = CRITERIA.filter((c) => label.results[c] === "fail");
  if (key.kind === "clean") {
    if (failed.length === 0) return null;
    return key.hardPass ? "hard-pass item labeled with a fail" : "clean item labeled with a fail";
  }
  if (key.kind === "defect") {
    const planted = key.criterion!;
    const missed = label.results[planted] === "pass";
    const extra = failed.some((c) => c !== planted);
    if (missed && extra) return "planted criterion passed, and another criterion failed";
    if (missed) return "planted criterion passed";
    if (extra) return "another criterion failed besides the planted one";
    return null;
  }
  return failed.some((c) => c !== key.criterion) ? "ambiguous item fails a criterion it does not probe" : null;
}

/**
 * The rule each outcome must satisfy against the key, the frozen label and the final verdicts
 * (Casey, decision 4 on #23), so a spreadsheet typo can't freeze a contradictory adjudication.
 * The texts state the rule only, never this item's key values (rule 1).
 */
export const OUTCOME_RULES: Record<Adjudication["outcome"], string> = {
  plant_did_not_land: "needs a defect item whose planted criterion passes in the final verdicts",
  labeler_missed: "needs a defect item whose planted criterion passed in the label and fails in the final verdicts",
  unplanned_defect_confirmed: "needs a clean or ambiguous item with a final fail on a criterion the key does not plant or probe",
  additional_defect_found: "needs a defect item with a final fail on a criterion other than the planted one",
  label_error: "needs final verdicts that differ from the label, and all five pass on a clean item",
};

/** Null if the outcome fits the key, label and final verdicts; otherwise the outcome's rule. */
export function outcomeProblem(outcome: Adjudication["outcome"], key: KeyEntry, label: Label, final: Results): string | null {
  const isDefect = key.kind === "defect";
  const otherFails = CRITERIA.some((c) => c !== key.criterion && final[c] === "fail");
  const ok = (() => {
    switch (outcome) {
      case "plant_did_not_land":
        return isDefect && final[key.criterion!] === "pass";
      case "labeler_missed":
        return isDefect && label.results[key.criterion!] === "pass" && final[key.criterion!] === "fail";
      case "unplanned_defect_confirmed":
        return !isDefect && otherFails;
      case "additional_defect_found":
        return isDefect && otherFails;
      case "label_error":
        return CRITERIA.some((c) => final[c] !== label.results[c]) && (key.kind !== "clean" || CRITERIA.every((c) => final[c] === "pass"));
    }
  })();
  return ok ? null : OUTCOME_RULES[outcome];
}

export type Disagreement = { item: Item; key: KeyEntry; label: Label; reason: string };

const byId = <T>(xs: readonly T[], id: (x: T) => string) => [...xs].sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));

/**
 * Items, key and frozen labels -> the split's disagreements in id order. Every record is
 * re-validated, and the split's item, key and label ids must be the same set.
 */
export function findDisagreements(
  items: readonly unknown[],
  key: readonly unknown[],
  labels: readonly unknown[],
  split: Split,
): Disagreement[] {
  const parse = <T>(xs: readonly unknown[], schema: { safeParse: (x: unknown) => { success: boolean; data?: T } }, what: string) =>
    xs.map((x, i) => {
      const r = schema.safeParse(x);
      if (!r.success) throw new Error(`${what} line ${i + 1} is not valid`); // no field values: key lines are secret
      return r.data as T;
    });
  const allItems = parse<Item>(items, Item, "items.jsonl");
  const allKey = parse<KeyEntry>(key, KeyEntry, "key.jsonl");
  const allLabels = parse<Label>(labels, Label, "labels");

  const splitItems = new Map(allItems.filter((it) => it.split === split).map((it) => [it.id, it]));
  if (splitItems.size === 0) throw new Error(`no ${split} items in items.jsonl`);
  // The key has no split field; its entries for this split are the ones whose itemId is a split item.
  const keyById = new Map<string, KeyEntry>();
  for (const k of allKey) {
    if (!splitItems.has(k.itemId)) continue;
    if (keyById.has(k.itemId)) throw new Error(`key.jsonl has more than one entry for a ${split} item`);
    keyById.set(k.itemId, k);
  }
  const labelById = new Map<string, Label>();
  for (const l of allLabels) {
    if (labelById.has(l.itemId)) throw new Error(`labels repeat item ${l.itemId}`);
    if (!splitItems.has(l.itemId)) throw new Error(`label for ${l.itemId}, which is not a ${split} item`);
    labelById.set(l.itemId, l);
  }
  const noKey = [...splitItems.keys()].filter((id) => !keyById.has(id)).length;
  if (noKey > 0) throw new Error(`${noKey} ${split} item(s) have no key entry`);
  const noLabel = [...splitItems.keys()].filter((id) => !labelById.has(id));
  if (noLabel.length > 0) throw new Error(`${noLabel.length} ${split} item(s) have no frozen label: ${noLabel.slice(0, 10).join(", ")}`);

  const out: Disagreement[] = [];
  for (const id of byId([...splitItems.keys()], (x) => x)) {
    const item = splitItems.get(id)!;
    const k = keyById.get(id)!;
    const label = labelById.get(id)!;
    const reason = disagreement(k, label);
    if (reason) out.push({ item, key: k, label, reason });
  }
  return out;
}

function fixedCells(d: Disagreement): Record<(typeof FIXED_COLUMNS)[number], string> {
  const { item, key: k, label } = d;
  return {
    id: item.id,
    context: renderContext(item.context),
    customerMessage: item.customerMessage,
    reply: item.reply,
    reason: d.reason,
    key_kind: k.kind,
    key_defectType: k.defectType ?? "",
    key_criterion: k.criterion ?? "",
    key_severity: k.severity ?? "",
    key_difficulty: k.difficulty ?? "",
    key_hardPass: String(k.hardPass),
    ...(Object.fromEntries(CRITERIA.map((c) => [labelCol(c), label.results[c]])) as Record<ReturnType<typeof labelCol>, string>),
    label_severity: label.severity ?? "",
    label_tags: label.tags.join(";"),
    label_note: label.note,
  };
}

/** The sheet Casey fills in: one row per disagreement, fill columns empty. */
export function disagreementSheet(ds: readonly Disagreement[]): string {
  return encodeCsv(
    ADJ_HEADER,
    ds.map((d) => {
      const f = fixedCells(d);
      return ADJ_HEADER.map((h) => (h in f ? f[h as keyof typeof f] : ""));
    }),
  );
}

const lf = (s: string) => s.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
/** Spreadsheet apps re-save true/false as TRUE/FALSE, so key_hardPass is compared without case. */
const sameFixed = (h: (typeof FIXED_COLUMNS)[number], got: string, want: string) =>
  h === "key_hardPass" ? got.toLowerCase() === want.toLowerCase() : lf(got) === lf(want);

/**
 * The filled-in sheet -> one Adjudication per disagreement, in id order. The fixed columns must
 * match what the sheet was written from, every disagreement must appear exactly once, and every
 * fill cell is required except note. Throws ImportError listing every problem.
 */
export function readAdjudications(sheetText: string, ds: readonly Disagreement[]): Adjudication[] {
  // U+FFFD is what invalid UTF-8 decodes to (as in import-labels). Rejecting it also means every
  // accepted sheet is valid UTF-8, so the freeze record's sha256(sheetText) equals the file's hash.
  if (sheetText.includes("\uFFFD")) {
    const lines = sheetText.split(/\r\n|\n|\r/).flatMap((l, i) => (l.includes("\uFFFD") ? [i + 1] : []));
    throw new ImportError([
      `sheet is not valid UTF-8 (unreadable characters on line(s) ${lines.slice(0, 20).join(", ")}${lines.length > 20 ? ", …" : ""}). ` +
        "Re-save it as CSV UTF-8 (comma delimited) and run again.",
    ]);
  }
  let rows: string[][];
  try {
    rows = parseCsv(sheetText);
  } catch (e) {
    throw new ImportError([`not valid CSV: ${(e as Error).message}`]);
  }
  const [header, ...body] = rows;
  if (!header || header.length !== ADJ_HEADER.length || header.some((h, i) => h !== ADJ_HEADER[i])) {
    throw new ImportError([
      `header must be exactly the ${ADJ_HEADER.length} columns the script wrote. ` +
        "If it was saved with ';' as the separator, re-save as CSV UTF-8 (comma delimited).",
    ]);
  }
  const col = Object.fromEntries(ADJ_HEADER.map((h, i) => [h, i])) as Record<Column, number>;
  const expected = new Map(ds.map((d) => [d.item.id, d]));

  const problems: string[] = [];
  const out: Adjudication[] = [];
  const seen = new Set<string>();
  for (const [i, cells] of body.entries()) {
    const at = `row ${i + 2}`;
    if (cells.length === 1 && cells[0] === "") continue;
    if (cells.length !== ADJ_HEADER.length) {
      problems.push(`${at}: has ${cells.length} cells, expected ${ADJ_HEADER.length}`);
      continue;
    }
    const cell = (h: Column) => cells[col[h]]!;
    const id = cell("id");
    const d = expected.get(id);
    if (!d) {
      problems.push(`${at}, column id: not one of the disagreements`);
      continue;
    }
    if (seen.has(id)) {
      problems.push(`${at}, column id: ${id} appears more than once`);
      continue;
    }
    seen.add(id);

    const fixed = fixedCells(d);
    for (const h of FIXED_COLUMNS) {
      if (!sameFixed(h, cell(h), fixed[h])) problems.push(`${at} (${id}), column ${h}: changed since the sheet was written`);
    }

    const outcome = cell("outcome").trim();
    if (!(OUTCOMES as readonly string[]).includes(outcome)) {
      problems.push(`${at} (${id}), column outcome: must be one of ${OUTCOMES.join(", ")}${outcome === "" ? " (blank)" : ""}`);
    }
    const results: Partial<Results> = {};
    for (const c of CRITERIA) {
      const v = cell(finalCol(c)).trim();
      if (v === "pass" || v === "fail") results[c] = v;
      else problems.push(`${at} (${id}), column ${finalCol(c)}: must be pass or fail${v === "" ? " (blank)" : ""}`);
    }
    if (Object.keys(results).length !== CRITERIA.length || !(OUTCOMES as readonly string[]).includes(outcome)) continue;

    const finalResults = results as Results;
    const rule = outcomeProblem(outcome as Adjudication["outcome"], d.key, d.label, finalResults);
    if (rule) {
      problems.push(`${at} (${id}), column outcome: ${outcome} ${rule}`);
      continue;
    }
    const parsed = Adjudication.safeParse({
      itemId: id,
      outcome,
      finalResults,
      finalSeverity: deriveSeverity(finalResults),
      note: cell("note").trim(),
    });
    if (!parsed.success) {
      problems.push(`${at} (${id}): not a valid Adjudication (${parsed.error.issues.map((e) => e.path.join(".")).join(", ")})`);
      continue;
    }
    out.push(parsed.data);
  }
  const missing = [...expected.keys()].filter((id) => !seen.has(id)).sort();
  if (missing.length > 0) problems.push(`${missing.length} disagreement(s) missing from the sheet: ${missing.slice(0, 20).join(", ")}`);
  if (problems.length > 0) throw new ImportError(problems);
  return byId(out, (a) => a.itemId);
}

/** True if any line of a runs/*.meta.jsonl file records a run on this split. Unparseable lines count as a run. */
export function metaHasSplit(metaText: string, split: Split): boolean {
  return metaText
    .split("\n")
    .filter((l) => l.trim())
    .some((l) => {
      try {
        return (JSON.parse(l) as { split?: unknown }).split === split;
      } catch {
        return true;
      }
    });
}

/**
 * The freeze record committed next to the labels (labels/<split>.adjudication.freeze.json): hashes
 * and a count only, never outcomes or verdicts. Its commit, before any judge run on the split, is
 * the git evidence that adjudication came first (rule 2); data/key/ itself is git-ignored.
 * sheetSha256 is null when there were no disagreements and so no sheet.
 */
export function adjudicationFreezeRecord(split: Split, adjudicationText: string, sheetText: string | null, count: number, frozenAt: string) {
  return {
    split,
    count,
    adjudicationSha256: sha256(adjudicationText),
    sheetSha256: sheetText === null ? null : sha256(sheetText),
    frozenAt,
  };
}
