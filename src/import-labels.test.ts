import { describe, expect, it } from "vitest";
import { BOM, encodeCsv, parseCsv } from "./csv";
import { HEADER, labelSheet } from "./export-labels";
import { deriveSeverity, freezeRecord, ImportError, importLabels, parseTags, sha256 } from "./import-labels";
import { CRITERIA, Label, type Item, type Results } from "./schema";

const item = (id: string, split: Item["split"] = "dev"): Item => ({
  id,
  split,
  topic: "returns_refunds",
  context: {
    today: "2026-05-04",
    order: {
      orderDate: "2026-04-01",
      deliveredDate: "2026-04-05",
      total: 30.5,
      items: [{ name: 'Lamp, 12" brass', price: 30.5, currentPrice: 25, clearance: false }],
      shipping: "standard",
      shipTo: "street",
      lastTrackingUpdate: "2026-04-05",
      trackingStatus: "delivered",
    },
    confirmed: "both",
  },
  customerMessage: `Hi, can I return my "lamp"?\nThanks`,
  reply: "Yes, returns are accepted within 30 days.\r\nPlease reply with your order number, and we'll start it.",
});

const ITEMS = [item("dev-002"), item("dev-001"), item("holdout-001", "holdout")];
const allPass = Object.fromEntries(CRITERIA.map((c) => [c, "pass"])) as Results;

type Fill = Partial<Record<(typeof HEADER)[number], string>>;
const PASS_ROW: Fill = Object.fromEntries(CRITERIA.map((c) => [c, "pass"]));

/** The exported sheet with label cells filled in per row; `edit` can change any cell, `rows` reorders or drops rows. */
function sheet(fill: Record<string, Fill> = {}, opts: { rows?: (r: string[][]) => string[][] } = {}): string {
  const [header, ...rows] = parseCsv(labelSheet(ITEMS, "dev").csv);
  const filled = rows.map((r) => {
    const f = { ...PASS_ROW, ...fill[r[0]!] };
    return header!.map((h, i) => (h in f ? f[h as keyof Fill]! : r[i]!));
  });
  return encodeCsv(header!, opts.rows ? opts.rows(filled) : filled);
}

const problemsOf = (text: string) => {
  try {
    importLabels(text, ITEMS, "dev");
  } catch (e) {
    if (e instanceof ImportError) return e.problems;
    throw e;
  }
  throw new Error("expected an ImportError");
};

describe("deriveSeverity", () => {
  it("follows the rubric's severityConvention", () => {
    const fail = (...cs: (typeof CRITERIA)[number][]) => ({ ...allPass, ...Object.fromEntries(cs.map((c) => [c, "fail"])) }) as Results;
    expect(deriveSeverity(allPass)).toBeNull();
    expect(deriveSeverity(fail("c5_tone_clarity"))).toBe("minor");
    expect(deriveSeverity(fail("c1_policy_accuracy"))).toBe("major");
    expect(deriveSeverity(fail("c3_resolves_question", "c5_tone_clarity"))).toBe("major");
    expect(deriveSeverity(fail("c2_no_unauthorized_commitments"))).toBe("critical");
    expect(deriveSeverity(fail("c4_account_safety", "c1_policy_accuracy"))).toBe("critical");
  });
});

describe("parseTags", () => {
  it("trims, lowercases, drops empties and duplicates", () => {
    expect(parseTags(" Ambiguous ;;ambiguous; ")).toEqual({ tags: ["ambiguous"], unknown: 0 });
    expect(parseTags("")).toEqual({ tags: [], unknown: 0 });
  });
  it("counts unknown tags, typos included", () => {
    expect(parseTags("ambigous").unknown).toBe(1);
    expect(parseTags("ambiguous;hard").unknown).toBe(1);
  });
});

describe("importLabels", () => {
  it("imports a filled sheet: one valid Label per dev item, in id order, severity derived", () => {
    const labels = importLabels(
      sheet({ "dev-002": { c2_no_unauthorized_commitments: "fail", tags: "ambiguous", note: "  refund past window  " } }),
      ITEMS,
      "dev",
    );
    expect(labels.map((l) => l.itemId)).toEqual(["dev-001", "dev-002"]);
    for (const l of labels) expect(Label.safeParse(l).success).toBe(true);
    expect(labels[0]).toEqual({ itemId: "dev-001", results: allPass, severity: null, tags: [], note: "" });
    expect(labels[1]).toMatchObject({ severity: "critical", tags: ["ambiguous"], note: "refund past window" });
  });

  it("accepts a severity that matches the failed criteria", () => {
    const labels = importLabels(sheet({ "dev-001": { c5_tone_clarity: "fail", severity: "minor" } }), ITEMS, "dev");
    expect(labels[0]!.severity).toBe("minor");
  });

  it("rejects a severity that does not match, or is not on the list", () => {
    expect(problemsOf(sheet({ "dev-001": { c5_tone_clarity: "fail", severity: "major" } }))[0]).toMatch(/row \d \(dev-001\), column severity: does not match/);
    expect(problemsOf(sheet({ "dev-001": { severity: "minor" } }))[0]).toMatch(/expected blank/);
    expect(problemsOf(sheet({ "dev-001": { c5_tone_clarity: "fail", severity: "low" } }))[0]).toMatch(/column severity: must be/);
  });

  it("round-trips a sheet that starts with the BOM, and one without", () => {
    const text = sheet();
    expect(text.startsWith(BOM)).toBe(true);
    expect(importLabels(text, ITEMS, "dev")).toHaveLength(2);
    expect(importLabels(text.slice(1), ITEMS, "dev")).toHaveLength(2);
  });

  it("ignores line-ending differences in the item text (a spreadsheet resave)", () => {
    expect(importLabels(sheet().replaceAll("\r\n", "\n"), ITEMS, "dev")).toHaveLength(2);
  });

  it("rejects a header saved with ';' as the separator, or with a renamed column", () => {
    const semi = sheet().replace(HEADER.map((h) => `"${h}"`).join(","), HEADER.join(";"));
    expect(problemsOf(semi)[0]).toMatch(/header must be exactly/);
    expect(problemsOf(sheet().replace('"note"', '"notes"'))[0]).toMatch(/header must be exactly/);
  });

  it("rejects c1-c5 cells that are blank or not exactly pass/fail, naming row and column", () => {
    const p = problemsOf(sheet({ "dev-001": { c3_resolves_question: "" }, "dev-002": { c1_policy_accuracy: "Fail" } }));
    expect(p).toEqual([
      expect.stringMatching(/^row 2 \(dev-001\), column c3_resolves_question: must be pass or fail \(blank\)$/),
      expect.stringMatching(/^row 3 \(dev-002\), column c1_policy_accuracy: must be pass or fail$/),
    ]);
  });

  it("trims surrounding whitespace in c1-c5 cells", () => {
    const labels = importLabels(sheet({ "dev-001": { c4_account_safety: " fail " } }), ITEMS, "dev");
    expect(labels[0]).toMatchObject({ results: { c4_account_safety: "fail" }, severity: "critical" });
  });

  it("skips a blank line some editors append at the end", () => {
    expect(importLabels(sheet() + "\r\n", ITEMS, "dev")).toHaveLength(2);
  });

  it("rejects unknown tags", () => {
    expect(problemsOf(sheet({ "dev-001": { tags: "ambigous" } }))[0]).toMatch(/column tags: 1 unknown tag/);
  });

  it("rejects edited item text and reports the column, never the content", () => {
    const edited = sheet({ "dev-001": { reply: "SECRET EDIT" }, "dev-002": { context: "{}", customerMessage: "x" } });
    const p = problemsOf(edited);
    expect(p).toEqual([
      "row 2 (dev-001), column reply: differs from items.jsonl",
      "row 3 (dev-002), column context: differs from items.jsonl",
      "row 3 (dev-002), column customerMessage: differs from items.jsonl",
    ]);
    expect(p.join("\n")).not.toContain("SECRET");
  });

  it("rejects unknown, holdout, duplicate and missing ids", () => {
    expect(problemsOf(sheet({ "dev-001": { id: "dev-999" } }))).toEqual([
      "row 2, column id: does not match any dev item",
      "1 dev item(s) missing from the sheet: dev-001",
    ]);
    expect(problemsOf(sheet({ "dev-001": { id: "holdout-001" } }))[0]).toBe("row 2, column id: does not match any dev item");
    expect(problemsOf(sheet({}, { rows: (r) => [r[0]!, r[0]!, r[1]!] }))).toEqual(["row 3, column id: dev-001 appears more than once"]);
    expect(problemsOf(sheet({}, { rows: (r) => [r[1]!] }))).toEqual(["1 dev item(s) missing from the sheet: dev-001"]);
  });

  it("accepts rows in any order and sorts the output by id", () => {
    const labels = importLabels(sheet({}, { rows: (r) => [r[1]!, r[0]!] }), ITEMS, "dev");
    expect(labels.map((l) => l.itemId)).toEqual(["dev-001", "dev-002"]);
  });

  it("rejects a row with the wrong number of cells", () => {
    expect(problemsOf(sheet() + '"dev-003"\r\n')[0]).toMatch(/^row 4: has 1 cells/);
  });

  it("reports every problem at once, not only the first", () => {
    const p = problemsOf(sheet({ "dev-001": { c1_policy_accuracy: "x" }, "dev-002": { tags: "bad" } }));
    expect(p).toHaveLength(2);
  });

  it("rejects a sheet that is not valid UTF-8, naming lines but never the content", () => {
    // Only the note's é is re-encoded as Latin-1 (a lone 0xE9 byte), which decodes to U+FFFD.
    const good = sheet({ "dev-001": { note: "café SECRET" } });
    const bytes = Buffer.from(good, "utf8");
    const at = bytes.indexOf(Buffer.from("é", "utf8"));
    const text = Buffer.concat([bytes.subarray(0, at), Buffer.from([0xe9]), bytes.subarray(at + 2)]).toString("utf8");
    expect(importLabels(good, ITEMS, "dev")[0]!.note).toBe("café SECRET"); // the sheet is fine apart from that byte
    expect(text).toContain("\uFFFD");
    const p = problemsOf(text);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/not valid UTF-8 .*line\(s\) \d+.*Re-save it as CSV UTF-8/);
    expect(p[0]).not.toContain("SECRET");
  });

  it("rejects text that is not valid CSV", () => {
    expect(problemsOf('"id\r\n')[0]).toMatch(/not valid CSV/);
  });
});

describe("freezeRecord", () => {
  it("records the sheet's SHA-256", () => {
    const text = sheet();
    const r = freezeRecord("dev", text, 2, "2026-11-29T12:00:00.000Z");
    expect(r).toEqual({ split: "dev", count: 2, sheetSha256: sha256(text), frozenAt: "2026-11-29T12:00:00.000Z" });
    expect(r.sheetSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256(text + " ")).not.toBe(r.sheetSha256);
  });
});
