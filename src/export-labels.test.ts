import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv";
import { HEADER, LABEL_COLUMNS, labelSheet, renderContext } from "./export-labels";
import { judgeUserPrompt } from "./judge";
import { CRITERIA, KeyEntry, type Item } from "./schema";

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

const rowsOf = (csv: string) => {
  const [header, ...rows] = parseCsv(csv);
  return { header: header!, rows: rows.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i]!]))) };
};

describe("labelSheet", () => {
  it("has the item columns, then one column per rubric criterion, severity, tags and note", () => {
    const { header } = rowsOf(labelSheet([item("dev-001")], "dev").csv);
    expect(header).toEqual(["id", "context", "customerMessage", "reply", ...CRITERIA, "severity", "tags", "note"]);
  });

  it("carries no key-only field (rule 3)", () => {
    const keyOnly = Object.keys(KeyEntry.shape).filter((k) => k !== "itemId" && k !== "severity");
    expect(keyOnly.length).toBeGreaterThan(5);
    for (const k of [...keyOnly, "split"]) expect(HEADER).not.toContain(k);
  });

  it("leaves out topic, which the judge never sees (rule 5)", () => {
    expect(HEADER).not.toContain("topic");
    expect(judgeUserPrompt(item("dev-001"))).not.toContain(item("dev-001").topic);
  });

  it("leaves every label cell empty, severity included", () => {
    const { rows } = rowsOf(labelSheet([item("dev-001"), item("dev-002")], "dev").csv);
    for (const r of rows) for (const c of LABEL_COLUMNS) expect(r[c]).toBe("");
  });

  it("copies the item text exactly, through commas, quotes and newlines", () => {
    const it0 = item("dev-001");
    const { rows } = rowsOf(labelSheet([it0], "dev").csv);
    expect(rows[0]).toMatchObject({
      id: it0.id,
      context: renderContext(it0.context),
      customerMessage: it0.customerMessage,
      reply: it0.reply,
    });
    expect(JSON.parse(rows[0]!.context!)).toEqual(it0.context);
  });

  it("shows the context as the judge prompt does", () => {
    const it0 = item("dev-001");
    expect(judgeUserPrompt(it0)).toContain(renderContext(it0.context));
  });

  it("keeps only the requested split, sorted by id", () => {
    const items = [item("dev-003"), item("holdout-001", "holdout"), item("dev-001"), item("pilot-01", "pilot"), item("dev-002")];
    const { csv, count } = labelSheet(items, "dev");
    expect(count).toBe(3);
    expect(rowsOf(csv).rows.map((r) => r.id)).toEqual(["dev-001", "dev-002", "dev-003"]);
  });

  it("rejects an item with an extra field, so defect info can't ride along", () => {
    expect(() => labelSheet([{ ...item("dev-001"), kind: "defect" }], "dev")).toThrow("item on line 1 is not a valid Item");
  });

  it("rejects duplicate ids and a split with no items", () => {
    expect(() => labelSheet([item("dev-001"), item("dev-001")], "dev")).toThrow("duplicate item id dev-001");
    expect(() => labelSheet([item("holdout-001", "holdout")], "dev")).toThrow("no dev items");
  });
});
