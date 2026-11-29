// The labeling sheet for Casey's blind labels (CLAUDE.md step 4). Pure functions; the script is
// scripts/export-labels.ts.
//
// Blindness (rule 1, rule 3): the sheet is built from Item records only. Item is a strict schema
// with no defect info, and every item is re-parsed here, so a stray field fails instead of
// reaching the sheet. The label columns start empty.
import { encodeCsv } from "./csv";
import { CRITERIA, Item, type Split } from "./schema";

/**
 * Columns copied from the item: the same fields the judge sees, plus the id. Split is left out (the
 * file is per split) and so is topic, which the judge never sees (rule 5), so the human baseline and
 * the judges read the same input.
 */
export const ITEM_COLUMNS = ["id", "context", "customerMessage", "reply"] as const;
/** Columns Casey fills in, matching the Label record (itemId is the id column). */
export const LABEL_COLUMNS = [...CRITERIA, "severity", "tags", "note"] as const;
export const HEADER = [...ITEM_COLUMNS, ...LABEL_COLUMNS] as const;

/** Splits that can be exported now. Holdout waits until the rubric and prompt are frozen (rule 7). */
export const EXPORTABLE_SPLITS = ["dev"] as const satisfies readonly Split[];

/** The context exactly as the judge prompt shows it (src/judge.ts), so Casey and the judges read the same text. */
export const renderContext = (context: Item["context"]) => JSON.stringify(context, null, 2);

/**
 * The labeling CSV for one split: that split's items in id order, label columns empty.
 * IDs were assigned after the shuffle, so id order carries no defect information.
 */
export function labelSheet(items: readonly unknown[], split: Split): { csv: string; count: number } {
  const parsed = items.map((x, i) => {
    const r = Item.safeParse(x);
    if (!r.success) throw new Error(`item on line ${i + 1} is not a valid Item: ${r.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ")}`);
    return r.data;
  });
  const chosen = parsed.filter((it) => it.split === split).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (chosen.length === 0) throw new Error(`no ${split} items`);
  const ids = new Set<string>();
  for (const it of chosen) {
    if (ids.has(it.id)) throw new Error(`duplicate item id ${it.id}`);
    ids.add(it.id);
  }
  const rows = chosen.map((it) => [
    it.id,
    renderContext(it.context),
    it.customerMessage,
    it.reply,
    ...LABEL_COLUMNS.map(() => ""),
  ]);
  return { csv: encodeCsv(HEADER, rows), count: chosen.length };
}
