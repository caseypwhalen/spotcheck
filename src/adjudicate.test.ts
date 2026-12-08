import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  ADJ_HEADER,
  adjudicationFreezeRecord,
  disagreement,
  disagreementSheet,
  FILL_COLUMNS,
  findDisagreements,
  metaHasSplit,
  OUTCOME_RULES,
  OUTCOMES,
  outcomeProblem,
  plantedResults,
  readAdjudications,
  type Disagreement,
} from "./adjudicate";
import { encodeCsv, parseCsv } from "./csv";
import { ImportError } from "./import-labels";
import { Adjudication, CRITERIA, type CriterionId, type Item, type KeyEntry, type Label, type Results } from "./schema";

// ---------- synthetic fixtures (never real key data) ----------

const item = (id: string, split: Item["split"] = "dev"): Item => ({
  id,
  split,
  topic: "returns_refunds",
  context: { today: "2026-05-04", order: null, confirmed: "none" },
  customerMessage: `Can I return my "lamp"?\nThanks`,
  reply: `Yes, within 30 days.\r\nReply with your order number.`,
});

const key = (itemId: string, over: Partial<KeyEntry> = {}): KeyEntry => ({
  itemId,
  kind: "clean",
  defectType: null,
  criterion: null,
  severity: null,
  difficulty: null,
  hardPass: false,
  scenario: "return_inside_window",
  trapValues: [],
  seedHash: "0123456789abcdef",
  ...over,
});
const defect = (itemId: string, criterion: CriterionId, defectType = "SYNTHETIC_DEFECT_TYPE") =>
  key(itemId, { kind: "defect", defectType, criterion, severity: "major", difficulty: "stated" });
const ambiguous = (itemId: string, criterion: CriterionId) => key(itemId, { kind: "ambiguous", defectType: "synthetic_ambiguous", criterion });
const hardPass = (itemId: string) => key(itemId, { defectType: "synthetic_hard_pass", hardPass: true });

const allPass = Object.fromEntries(CRITERIA.map((c) => [c, "pass"])) as Results;
const failing = (...cs: CriterionId[]): Results => ({ ...allPass, ...Object.fromEntries(cs.map((c) => [c, "fail"])) });
const label = (itemId: string, results: Results = allPass, over: Partial<Label> = {}): Label => {
  const sev = results.c2_no_unauthorized_commitments === "fail" || results.c4_account_safety === "fail"
    ? "critical"
    : results.c1_policy_accuracy === "fail" || results.c3_resolves_question === "fail"
      ? "major"
      : results.c5_tone_clarity === "fail"
        ? "minor"
        : null;
  return { itemId, results, severity: sev, tags: [], note: "", ...over };
};

const [C1, C2, C3, , C5] = CRITERIA;

// dev-001 clean ok, dev-002 clean with a fail, dev-003 defect caught, dev-004 defect missed,
// dev-005 hard pass with a fail, dev-006 ambiguous failing only its probed criterion,
// dev-007 ambiguous failing another criterion. holdout-001 must be ignored.
const ITEMS = ["dev-003", "dev-001", "dev-002", "dev-004", "dev-005", "dev-006", "dev-007"].map((id) => item(id)).concat(item("holdout-001", "holdout"));
const KEY = [
  key("dev-001"),
  key("dev-002"),
  defect("dev-003", C2),
  defect("dev-004", C1),
  hardPass("dev-005"),
  ambiguous("dev-006", C3),
  ambiguous("dev-007", C3),
  defect("holdout-001", C2),
];
const LABELS = [
  label("dev-001"),
  label("dev-002", failing(C5), { tags: ["ambiguous"], note: 'unsure, "tone"' }),
  label("dev-003", failing(C2)),
  label("dev-004"),
  label("dev-005", failing(C1)),
  label("dev-006", failing(C3)),
  label("dev-007", failing(C1)),
];

const DS = () => findDisagreements(ITEMS, KEY, LABELS, "dev");

/** The written sheet with fill cells set per id; `rows` can reorder, drop or duplicate rows. */
function filled(ds: Disagreement[], fill: Record<string, Partial<Record<(typeof FILL_COLUMNS)[number], string>>>, rows?: (r: string[][]) => string[][]) {
  const [header, ...body] = parseCsv(disagreementSheet(ds));
  const out = body.map((r) => {
    const f = fill[r[0]!] ?? {};
    return header!.map((h, i) => (h in f ? f[h as keyof typeof f]! : r[i]!));
  });
  return encodeCsv(header!, rows ? rows(out) : out);
}
const finalCells = (r: Results) => Object.fromEntries(CRITERIA.map((c) => [`final_${c}`, r[c]]));
/** A consistent fill for every row: all five pass, as plant_did_not_land on defects and label_error otherwise. */
const resolveAll = (ds: Disagreement[]) =>
  Object.fromEntries(
    ds.map((d) => [d.item.id, { outcome: d.key.kind === "defect" ? "plant_did_not_land" : "label_error", ...finalCells(allPass) }]),
  );

const problemsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ImportError) return e.problems;
    throw e;
  }
  throw new Error("expected an ImportError");
};

// ---------- tests ----------

describe("plantedResults", () => {
  it("fails only the planted criterion", () => {
    expect(plantedResults(C2)).toEqual(failing(C2));
  });
});

describe("disagreement rules", () => {
  it("clean item: any fail disagrees, all pass agrees", () => {
    expect(disagreement(key("x"), label("x"))).toBeNull();
    expect(disagreement(key("x"), label("x", failing(C5)))).toBe("clean item labeled with a fail");
  });

  it("hard pass: any fail disagrees, and the reason says it is a hard pass", () => {
    expect(disagreement(hardPass("x"), label("x"))).toBeNull();
    expect(disagreement(hardPass("x"), label("x", failing(C1)))).toBe("hard-pass item labeled with a fail");
  });

  it("defect: agrees only when exactly the planted criterion fails", () => {
    expect(disagreement(defect("x", C1), label("x", failing(C1)))).toBeNull();
    expect(disagreement(defect("x", C1), label("x"))).toBe("planted criterion passed");
    expect(disagreement(defect("x", C1), label("x", failing(C1, C5)))).toBe("another criterion failed besides the planted one");
    expect(disagreement(defect("x", C1), label("x", failing(C3)))).toBe("planted criterion passed, and another criterion failed");
  });

  it("ambiguous: pass or fail on the probed criterion agrees; a fail elsewhere disagrees", () => {
    expect(disagreement(ambiguous("x", C3), label("x"))).toBeNull();
    expect(disagreement(ambiguous("x", C3), label("x", failing(C3)))).toBeNull();
    expect(disagreement(ambiguous("x", C3), label("x", failing(C3, C1)))).toBe("ambiguous item fails a criterion it does not probe");
  });
});

describe("findDisagreements", () => {
  it("returns the split's disagreements in id order, ignoring other splits", () => {
    expect(DS().map((d) => [d.item.id, d.reason])).toEqual([
      ["dev-002", "clean item labeled with a fail"],
      ["dev-004", "planted criterion passed"],
      ["dev-005", "hard-pass item labeled with a fail"],
      ["dev-007", "ambiguous item fails a criterion it does not probe"],
    ]);
  });

  it("uses only the split's key entries: other splits' entries are not even checked for duplicates", () => {
    expect(findDisagreements(ITEMS, [...KEY, defect("holdout-001", C1)], LABELS, "dev")).toHaveLength(4);
  });

  it("refuses when a split item has no key entry or no label", () => {
    expect(() => findDisagreements(ITEMS, KEY.filter((k) => k.itemId !== "dev-001"), LABELS, "dev")).toThrow("1 dev item(s) have no key entry");
    expect(() => findDisagreements(ITEMS, KEY, LABELS.slice(1), "dev")).toThrow("no frozen label: dev-001");
  });

  it("refuses duplicate key entries and labels, and labels for other splits", () => {
    expect(() => findDisagreements(ITEMS, [...KEY, key("dev-001")], LABELS, "dev")).toThrow("more than one entry");
    expect(() => findDisagreements(ITEMS, KEY, [...LABELS, label("dev-001")], "dev")).toThrow("labels repeat item dev-001");
    expect(() => findDisagreements(ITEMS, KEY, [...LABELS, label("holdout-001")], "dev")).toThrow("not a dev item");
  });

  it("never puts key values in an error message", () => {
    const bad = { ...defect("dev-003", C2, "SECRET_TYPE_NAME"), severity: null }; // invalid: defect needs severity
    let msg = "";
    try {
      findDisagreements(ITEMS, [...KEY.filter((k) => k.itemId !== "dev-003"), bad], LABELS, "dev");
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toBe("key.jsonl line 8 is not valid");
    expect(msg).not.toContain("SECRET");
  });
});

describe("disagreementSheet", () => {
  it("has the fixed columns filled, the fill columns blank, and is a parseable CSV", () => {
    const [header, ...rows] = parseCsv(disagreementSheet(DS()));
    expect(header).toEqual([...ADJ_HEADER]);
    expect(rows).toHaveLength(4);
    const row = Object.fromEntries(header!.map((h, i) => [h, rows[0]![i]]));
    expect(row).toMatchObject({
      id: "dev-002",
      reason: "clean item labeled with a fail",
      key_kind: "clean",
      key_hardPass: "false",
      label_c5_tone_clarity: "fail",
      label_severity: "minor",
      label_tags: "ambiguous",
      label_note: 'unsure, "tone"',
      reply: item("dev-002").reply,
    });
    for (const f of FILL_COLUMNS) expect(row[f]).toBe("");
  });
});

describe("outcomeProblem", () => {
  const C4 = CRITERIA[3];
  type Case = [name: string, outcome: Adjudication["outcome"], key: KeyEntry, labelResults: Results, final: Results];
  // Each rejected case breaks exactly one condition of its outcome's rule.
  const accepted: Case[] = [
    ["plant did not land", "plant_did_not_land", defect("x", C1), allPass, allPass],
    ["labeler missed", "labeler_missed", defect("x", C1), allPass, failing(C1)],
    ["unplanned defect on a clean item", "unplanned_defect_confirmed", key("x"), allPass, failing(C5)],
    ["unplanned defect on an ambiguous item, off the probed criterion", "unplanned_defect_confirmed", ambiguous("x", C3), allPass, failing(C1)],
    ["additional defect next to the plant", "additional_defect_found", defect("x", C1), failing(C1), failing(C1, C5)],
    ["label error on an ambiguous item", "label_error", ambiguous("x", C3), failing(C1), allPass],
    ["label error on a clean item, all pass", "label_error", key("x"), failing(C5), allPass],
    ["label error on a defect item", "label_error", defect("x", C1), failing(C1, C4), failing(C1)],
  ];
  const rejected: Case[] = [
    ["plant did not land: not a defect", "plant_did_not_land", ambiguous("x", C1), allPass, allPass],
    ["plant did not land: planted criterion fails", "plant_did_not_land", defect("x", C1), allPass, failing(C1)],
    ["labeler missed: not a defect", "labeler_missed", ambiguous("x", C1), allPass, failing(C1)],
    ["labeler missed: label already failed the plant", "labeler_missed", defect("x", C1), failing(C1, C5), failing(C1)],
    ["labeler missed: planted criterion passes in final", "labeler_missed", defect("x", C1), allPass, allPass],
    ["unplanned defect: on a defect item", "unplanned_defect_confirmed", defect("x", C1), allPass, failing(C5)],
    ["unplanned defect: only the probed criterion fails", "unplanned_defect_confirmed", ambiguous("x", C3), failing(C1), failing(C3)],
    ["unplanned defect: nothing fails", "unplanned_defect_confirmed", key("x"), failing(C5), allPass],
    ["additional defect: not a defect", "additional_defect_found", ambiguous("x", C3), allPass, failing(C1)],
    ["additional defect: only the planted criterion fails", "additional_defect_found", defect("x", C1), failing(C1, C5), failing(C1)],
    ["label error: final equals the label", "label_error", defect("x", C1), failing(C5), failing(C5)],
    ["label error: clean item not all pass", "label_error", key("x"), failing(C1, C5), failing(C5)],
  ];
  it.each(accepted)("accepts %s", (_, outcome, k, l, final) => {
    expect(outcomeProblem(outcome, k, label("x", l), final)).toBeNull();
  });
  it.each(rejected)("rejects %s", (_, outcome, k, l, final) => {
    expect(outcomeProblem(outcome, k, label("x", l), final)).toBe(OUTCOME_RULES[outcome]);
  });
});

describe("readAdjudications", () => {
  it("turns a filled sheet into valid Adjudication records with derived severity", () => {
    const ds = DS();
    const text = filled(ds, {
      ...resolveAll(ds),
      "dev-002": { outcome: "unplanned_defect_confirmed", ...finalCells(failing(C5)), note: "  real tone issue " },
      "dev-004": { outcome: "labeler_missed", ...finalCells(failing(C1)) },
      "dev-007": { outcome: "unplanned_defect_confirmed", ...finalCells(failing(C1, C2)) },
    });
    const out = readAdjudications(text, ds);
    expect(out.map((a) => [a.itemId, a.outcome, a.finalSeverity])).toEqual([
      ["dev-002", "unplanned_defect_confirmed", "minor"],
      ["dev-004", "labeler_missed", "major"],
      ["dev-005", "label_error", null],
      ["dev-007", "unplanned_defect_confirmed", "critical"],
    ]);
    expect(out[0]!.note).toBe("real tone issue");
    for (const a of out) expect(Adjudication.safeParse(a).success).toBe(true);
  });

  it("accepts rows in any order and LF line endings (a spreadsheet re-save)", () => {
    const ds = DS();
    const text = filled(ds, resolveAll(ds), (r) => [...r].reverse()).replaceAll("\r\n", "\n");
    expect(readAdjudications(text, ds).map((a) => a.itemId)).toEqual(["dev-002", "dev-004", "dev-005", "dev-007"]);
  });

  it("requires an outcome from the schema and all five final verdicts", () => {
    const ds = DS();
    const text = filled(ds, {
      ...resolveAll(ds),
      "dev-002": { outcome: "", ...finalCells(allPass) },
      "dev-004": { outcome: "Label_Error", ...finalCells(allPass) },
      "dev-005": { outcome: "label_error", ...finalCells(allPass), final_c3_resolves_question: "" },
      "dev-007": { outcome: "label_error", ...finalCells(allPass), final_c1_policy_accuracy: "FAIL" },
    });
    expect(problemsOf(() => readAdjudications(text, ds))).toEqual([
      `row 2 (dev-002), column outcome: must be one of ${OUTCOMES.join(", ")} (blank)`,
      `row 3 (dev-004), column outcome: must be one of ${OUTCOMES.join(", ")}`,
      "row 4 (dev-005), column final_c3_resolves_question: must be pass or fail (blank)",
      "row 5 (dev-007), column final_c1_policy_accuracy: must be pass or fail",
    ]);
  });

  it("rejects edits to the fixed columns, but not line-ending changes inside them", () => {
    const ds = DS();
    const text = filled(ds, resolveAll(ds), (rows) =>
      rows.map((r) => {
        if (r[0] !== "dev-004") return r;
        const copy = [...r];
        copy[ADJ_HEADER.indexOf("label_c1_policy_accuracy")] = "fail";
        copy[ADJ_HEADER.indexOf("key_kind")] = "clean";
        return copy;
      }),
    );
    expect(problemsOf(() => readAdjudications(text, ds))).toEqual([
      "row 3 (dev-004), column key_kind: changed since the sheet was written",
      "row 3 (dev-004), column label_c1_policy_accuracy: changed since the sheet was written",
    ]);
  });

  it("accepts key_hardPass re-saved as TRUE/FALSE by a spreadsheet app", () => {
    const ds = DS();
    const col = ADJ_HEADER.indexOf("key_hardPass");
    const text = filled(ds, resolveAll(ds), (rows) => rows.map((r) => r.map((v, i) => (i === col ? v.toUpperCase() : v))));
    expect(readAdjudications(text, ds)).toHaveLength(4);
  });

  it("rejects an outcome that contradicts the key, label or final verdicts, naming the rule only", () => {
    const ds = DS();
    const text = filled(ds, {
      ...resolveAll(ds),
      "dev-002": { outcome: "labeler_missed", ...finalCells(failing(C5)) }, // clean item
      "dev-004": { outcome: "label_error", ...finalCells(allPass) }, // final equals the label
    });
    expect(problemsOf(() => readAdjudications(text, ds))).toEqual([
      `row 2 (dev-002), column outcome: labeler_missed ${OUTCOME_RULES.labeler_missed}`,
      `row 3 (dev-004), column outcome: label_error ${OUTCOME_RULES.label_error}`,
    ]);
  });

  it("requires every disagreement exactly once and nothing else", () => {
    const ds = DS();
    const dropOne = filled(ds, resolveAll(ds), (r) => r.filter((x) => x[0] !== "dev-005"));
    expect(problemsOf(() => readAdjudications(dropOne, ds))).toEqual(["1 disagreement(s) missing from the sheet: dev-005"]);

    const dup = filled(ds, resolveAll(ds), (r) => [...r, r[0]!]);
    expect(problemsOf(() => readAdjudications(dup, ds))).toEqual(["row 6, column id: dev-002 appears more than once"]);

    const extra = filled(ds, resolveAll(ds), (r) => r.map((x) => (x[0] === "dev-007" ? ["dev-001", ...x.slice(1)] : x)));
    expect(problemsOf(() => readAdjudications(extra, ds))).toEqual([
      "row 5, column id: not one of the disagreements",
      "1 disagreement(s) missing from the sheet: dev-007",
    ]);
  });

  it("rejects a wrong header, a semicolon save and a non-UTF-8 save", () => {
    const ds = DS();
    const ok = filled(ds, resolveAll(ds));
    expect(problemsOf(() => readAdjudications(ok.replace("outcome", "Outcome"), ds))[0]).toMatch(/^header must be exactly/);
    const semicolons = ADJ_HEADER.join(";") + ok.slice(ok.indexOf("\r\n"));
    expect(problemsOf(() => readAdjudications(semicolons, ds))[0]).toMatch(/^header must be exactly/);
    const thanksLine = ok.slice(0, ok.indexOf("Thanks")).split(/\r\n|\n|\r/).length; // physical lines, as in a text editor
    expect(thanksLine).toBeGreaterThan(1);
    expect(problemsOf(() => readAdjudications(ok.replace("Thanks", "Thanks\uFFFD"), ds))[0]).toMatch(
      new RegExp(`^sheet is not valid UTF-8 \\(unreadable characters on line\\(s\\) ${thanksLine}\\)`),
    );
  });

  it("an empty disagreement list reads an empty sheet as no adjudications", () => {
    expect(readAdjudications(disagreementSheet([]), [])).toEqual([]);
  });
});

describe("metaHasSplit", () => {
  it("finds a run record for the split on any line", () => {
    const pilot = JSON.stringify({ runId: "p", split: "pilot" });
    const dev = JSON.stringify({ runId: "d", split: "dev" });
    expect(metaHasSplit(`${pilot}\n${pilot}\n`, "dev")).toBe(false);
    expect(metaHasSplit(`${pilot}\n${dev}\n`, "dev")).toBe(true);
    expect(metaHasSplit("", "dev")).toBe(false);
  });

  it("treats an unreadable line as a run, so a damaged file can't hide one", () => {
    expect(metaHasSplit("{not json", "dev")).toBe(true);
  });
});

describe("adjudicationFreezeRecord", () => {
  const hex = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

  it("records the count and the SHA-256 of the adjudication file and of the sheet", () => {
    const adj = '{"itemId":"dev-002"}\n';
    const sheet = "id,outcome\r\ndev-002,label_error\r\n";
    expect(adjudicationFreezeRecord("dev", adj, sheet, 1, "2026-12-06T00:00:00.000Z")).toEqual({
      split: "dev",
      count: 1,
      adjudicationSha256: hex(adj),
      sheetSha256: hex(sheet),
      frozenAt: "2026-12-06T00:00:00.000Z",
    });
  });

  it("records a null sheet hash when there were no disagreements", () => {
    const r = adjudicationFreezeRecord("dev", "", null, 0, "2026-12-06T00:00:00.000Z");
    expect(r.sheetSha256).toBeNull();
    expect(r.adjudicationSha256).toBe(hex(""));
  });
});
