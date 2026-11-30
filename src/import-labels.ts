// Turns Casey's filled-in labeling sheet into frozen Label records (CLAUDE.md step 4). Pure
// functions; the script is scripts/import-labels.ts.
//
// This is the only check between a hand-edited spreadsheet and frozen truth, so it is strict:
// exact header, every item exactly once, item text unchanged, fixed values only. Error messages
// name the row and column, never the cell's content.
//
// Blindness (rule 1): reads the sheet and the items only, never the key.
import { createHash } from "node:crypto";
import { parseCsv } from "./csv";
import { HEADER, renderContext } from "./export-labels";
import { CRITERIA, CRITICAL_CRITERIA, Item, Label, type CriterionId, type Results, type Severity, type Split } from "./schema";

/** Tags with a defined meaning. Anything else is rejected, so a typo can't hide an ambiguous item. */
export const KNOWN_TAGS = ["ambiguous"] as const;

const MAJOR_CRITERIA: readonly CriterionId[] = ["c1_policy_accuracy", "c3_resolves_question"];

/** Rubric severityConvention: c2/c4 fail -> critical, else c1/c3 -> major, else c5 -> minor, all pass -> null. */
export function deriveSeverity(results: Results): Severity | null {
  const fails = (cs: readonly CriterionId[]) => cs.some((c) => results[c] === "fail");
  if (fails(CRITICAL_CRITERIA)) return "critical";
  if (fails(MAJOR_CRITERIA)) return "major";
  if (fails(["c5_tone_clarity"])) return "minor";
  return null;
}

/** Trim, lowercase, split on ';', drop empty, deduplicate. Unknown tags are returned separately. */
export function parseTags(cell: string): { tags: string[]; unknown: number } {
  const seen = [...new Set(cell.split(";").map((t) => t.trim().toLowerCase()).filter(Boolean))];
  const known = (KNOWN_TAGS as readonly string[]);
  return { tags: seen.filter((t) => known.includes(t)), unknown: seen.filter((t) => !known.includes(t)).length };
}

const lf = (s: string) => s.replaceAll("\r\n", "\n").replaceAll("\r", "\n");

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export class ImportError extends Error {
  constructor(readonly problems: string[]) {
    super(`${problems.length} problem(s) in the sheet:\n  ${problems.slice(0, 50).join("\n  ")}${problems.length > 50 ? `\n  … and ${problems.length - 50} more` : ""}`);
  }
}

/**
 * The sheet's text plus every item in data/items.jsonl -> one Label per item of the split, in id
 * order. Throws ImportError listing every problem found (row numbers count the header as row 1).
 */
export function importLabels(sheetText: string, items: readonly unknown[], split: Split): Label[] {
  const problems: string[] = [];
  // U+FFFD is what invalid UTF-8 decodes to: the sheet was saved in another encoding (e.g. Excel's
  // "CSV (Comma delimited)"), and typed non-ASCII text such as notes would be silently corrupted.
  // Rejecting it also means every accepted sheet is valid UTF-8, so sha256(text) equals the file's hash.
  if (sheetText.includes("\uFFFD")) {
    const lines = sheetText.split(/\r\n|\n|\r/).flatMap((l, i) => (l.includes("\uFFFD") ? [i + 1] : []));
    throw new ImportError([
      `sheet is not valid UTF-8 (unreadable characters on line(s) ${lines.slice(0, 20).join(", ")}${lines.length > 20 ? ", …" : ""}). ` +
        "Re-save it as CSV UTF-8 (comma delimited) and import again.",
    ]);
  }
  let rows: string[][];
  try {
    rows = parseCsv(sheetText);
  } catch (e) {
    throw new ImportError([`not valid CSV: ${(e as Error).message}`]);
  }
  const [header, ...body] = rows;
  if (!header || header.length !== HEADER.length || header.some((h, i) => h !== HEADER[i])) {
    throw new ImportError([
      `header must be exactly ${HEADER.length} comma-separated columns: ${HEADER.join(",")}. ` +
        "If it was saved with ';' as the separator, re-save as CSV UTF-8 (comma delimited).",
    ]);
  }
  const col = Object.fromEntries(HEADER.map((h, i) => [h, i])) as Record<(typeof HEADER)[number], number>;

  const byId = new Map<string, Item>();
  for (const [i, x] of items.entries()) {
    const r = Item.safeParse(x);
    if (!r.success) throw new Error(`item on line ${i + 1} of items.jsonl is not a valid Item`);
    if (r.data.split === split) byId.set(r.data.id, r.data);
  }
  if (byId.size === 0) throw new Error(`no ${split} items in items.jsonl`);

  const labels: Label[] = [];
  const seen = new Set<string>();
  for (const [i, cells] of body.entries()) {
    const at = `row ${i + 2}`;
    if (cells.length === 1 && cells[0] === "") continue; // a blank line some editors append
    if (cells.length !== HEADER.length) {
      problems.push(`${at}: has ${cells.length} cells, expected ${HEADER.length}`);
      continue;
    }
    const cell = (h: (typeof HEADER)[number]) => cells[col[h]]!;
    const id = cell("id");
    const item = byId.get(id);
    if (!item) {
      problems.push(`${at}, column id: does not match any ${split} item`);
      continue;
    }
    if (seen.has(id)) {
      problems.push(`${at}, column id: ${id} appears more than once`);
      continue;
    }
    seen.add(id);

    const source = { context: renderContext(item.context), customerMessage: item.customerMessage, reply: item.reply };
    for (const k of ["context", "customerMessage", "reply"] as const) {
      if (lf(cell(k)) !== lf(source[k])) problems.push(`${at} (${id}), column ${k}: differs from items.jsonl`);
    }

    const results: Partial<Record<CriterionId, "pass" | "fail">> = {};
    for (const c of CRITERIA) {
      const v = cell(c).trim();
      if (v === "pass" || v === "fail") results[c] = v;
      else problems.push(`${at} (${id}), column ${c}: must be pass or fail${v === "" ? " (blank)" : ""}`);
    }
    if (Object.keys(results).length !== CRITERIA.length) continue;
    const full = results as Results;

    const derived = deriveSeverity(full);
    const given = cell("severity").trim();
    if (given !== "") {
      if (!["critical", "major", "minor"].includes(given)) {
        problems.push(`${at} (${id}), column severity: must be critical, major, minor or blank`);
        continue;
      }
      if (given !== derived) {
        problems.push(`${at} (${id}), column severity: does not match the failed criteria (expected ${derived ?? "blank"}); leave it blank to derive it`);
        continue;
      }
    }

    const { tags, unknown } = parseTags(cell("tags"));
    if (unknown > 0) {
      problems.push(`${at} (${id}), column tags: ${unknown} unknown tag(s); allowed: ${KNOWN_TAGS.join(", ")}`);
      continue;
    }

    const parsed = Label.safeParse({ itemId: id, results: full, severity: derived, tags, note: cell("note").trim() });
    if (!parsed.success) {
      problems.push(`${at} (${id}): not a valid Label (${parsed.error.issues.map((e) => e.path.join(".")).join(", ")})`);
      continue;
    }
    labels.push(parsed.data);
  }

  const missing = [...byId.keys()].filter((id) => !seen.has(id)).sort();
  if (missing.length > 0) problems.push(`${missing.length} ${split} item(s) missing from the sheet: ${missing.slice(0, 20).join(", ")}${missing.length > 20 ? ", …" : ""}`);
  if (problems.length > 0) throw new ImportError(problems);

  return labels.sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
}

/** The freeze record written next to the labels: which sheet, how many labels, when. */
export function freezeRecord(split: Split, sheetText: string, count: number, frozenAt: string) {
  return { split, count, sheetSha256: sha256(sheetText), frozenAt };
}
