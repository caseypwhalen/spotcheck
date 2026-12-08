// Fixtures only; nothing here reads data/ or runs/.
import { describe, expect, it } from "vitest";
import { sha256 } from "./import-labels";
import { Label, type Run } from "./schema";
import { checkAdjudicationFreeze, checkLabelFreeze, checkRubricVersion, parseJsonl, parseScoreArgs, requiredFiles, selectRuns, type MetaFile } from "./score-inputs";

describe("parseScoreArgs", () => {
  it("accepts --split dev", () => {
    expect(parseScoreArgs(["--split", "dev"])).toBe("dev");
  });
  it("refuses holdout, citing rule 7", () => {
    expect(() => parseScoreArgs(["--split", "holdout"])).toThrow(/sealed.*rule 7/);
  });
  it("refuses the pilot", () => {
    expect(() => parseScoreArgs(["--split", "pilot"])).toThrow(/never scored/);
  });
  it("refuses anything else with the usage line", () => {
    expect(() => parseScoreArgs([])).toThrow(/usage/);
    expect(() => parseScoreArgs(["--split", "train"])).toThrow(/usage/);
    expect(() => parseScoreArgs(["--split", "dev", "--force"])).toThrow(/usage/);
  });
});

describe("requiredFiles", () => {
  it("needs the frozen labels, the frozen adjudication and the key", () => {
    const fs = requiredFiles("dev", { labelsDir: "labels", adjudication: "data/key/adjudication.jsonl", key: "data/key/key.jsonl", items: "i", defectPlan: "p", rubric: "r" });
    expect(fs).toEqual(
      expect.arrayContaining(["labels/dev.jsonl", "labels/dev.freeze.json", "data/key/adjudication.jsonl", "labels/dev.adjudication.freeze.json", "data/key/key.jsonl"]),
    );
  });
});

describe("parseJsonl", () => {
  const good = JSON.stringify({ itemId: "dev-001", results: { c1_policy_accuracy: "pass", c2_no_unauthorized_commitments: "pass", c3_resolves_question: "pass", c4_account_safety: "pass", c5_tone_clarity: "pass" }, severity: null, tags: [], note: "" });

  it("parses every non-blank line", () => {
    expect(parseJsonl(`${good}\n\n${good}\n`, Label, "labels/dev.jsonl")).toHaveLength(2);
  });
  it("names the line of invalid JSON", () => {
    expect(() => parseJsonl(`${good}\n{nope`, Label, "f.jsonl")).toThrow("f.jsonl line 2 is not valid JSON");
  });
  it("names the line and field of a schema mismatch, never the value", () => {
    const bad = good.replace('"note":""', '"note":"SECRET-VALUE","extra":"SECRET-EXTRA"');
    let msg = "";
    try {
      parseJsonl(`${good}\n${good}\n${bad}`, Label, "f.jsonl");
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/^f\.jsonl line 3 does not match its schema/);
    expect(msg).not.toContain("SECRET");
  });
});

describe("freeze checks", () => {
  const adjText = '{"itemId":"dev-001"}\n';
  const freeze = (over: object = {}) => JSON.stringify({ split: "dev", count: 1, adjudicationSha256: sha256(adjText), sheetSha256: null, frozenAt: "x", ...over });

  it("accepts the adjudication file that was frozen", () => {
    expect(() => checkAdjudicationFreeze(freeze(), adjText, 1, "dev", "fz")).not.toThrow();
  });
  it("refuses an adjudication file changed after the freeze", () => {
    expect(() => checkAdjudicationFreeze(freeze(), adjText + '{"itemId":"dev-002"}\n', 1, "dev", "fz")).toThrow(/SHA-256 does not match fz/);
  });
  it("refuses a count that differs from the freeze", () => {
    expect(() => checkAdjudicationFreeze(freeze({ count: 2 }), adjText, 1, "dev", "fz")).toThrow(/records 2 adjudications/);
  });
  it("refuses a freeze record for another split", () => {
    expect(() => checkAdjudicationFreeze(freeze({ split: "holdout" }), adjText, 1, "dev", "fz")).toThrow(/not dev/);
  });
  it("refuses labels whose count differs from labels/<split>.freeze.json", () => {
    const lf = JSON.stringify({ split: "dev", count: 98, sheetSha256: "x", frozenAt: "x" });
    expect(() => checkLabelFreeze(lf, 98, "dev", "lf")).not.toThrow();
    expect(() => checkLabelFreeze(lf, 97, "dev", "lf")).toThrow(/records 98 labels but the label file has 97/);
  });
  it("refuses a freeze file that is not a JSON object", () => {
    expect(() => checkLabelFreeze("[]", 1, "dev", "lf")).toThrow("lf is not a JSON object");
  });
});

describe("selectRuns", () => {
  const run = (runId: string, runNumber: 1 | 2 | 3, over: Partial<Run> = {}): Run => ({
    runId,
    model: "m",
    rubricVersion: "2.2",
    promptVersion: "j1",
    runNumber,
    split: "dev",
    settings: {},
    inputTokens: 1,
    outputTokens: 1,
    costUsd: 0,
    createdAt: "2026-12-08T00:00:00.000Z",
    ...over,
  });
  const meta = (runId: string, over: Partial<Run> = {}): MetaFile => ({ file: `runs/${runId}.meta.jsonl`, runs: [1, 2, 3].map((n) => run(runId, n as 1 | 2 | 3, over)) });
  const A = meta("dev-judgeA-j1-aaaa");
  const B = meta("dev-judgeB-j1-bbbb");

  it("picks the one j1 runId per judge", () => {
    expect(selectRuns([B, A], "dev")).toEqual({
      headline: [
        { label: "Judge A", runId: "dev-judgeA-j1-aaaa" },
        { label: "Judge B", runId: "dev-judgeB-j1-bbbb" },
      ],
      exploratory: [],
    });
  });
  it("refuses a judge with no j1 run", () => {
    expect(() => selectRuns([A], "dev")).toThrow("Judge B: no dev run with prompt j1");
  });
  it("refuses a judge with two j1 runIds", () => {
    expect(() => selectRuns([A, B, meta("dev-judgeA-j1-cccc")], "dev")).toThrow(/Judge A: 2 dev runIds with prompt j1 \(dev-judgeA-j1-aaaa, dev-judgeA-j1-cccc\)/);
  });
  it("lists runs on another prompt as exploratory, not headline", () => {
    const j2 = meta("dev-judgeA-j2-dddd", { promptVersion: "j2" });
    expect(selectRuns([A, B, j2], "dev")).toEqual(expect.objectContaining({ exploratory: ["dev-judgeA-j2-dddd"] }));
    expect(selectRuns([A, B, j2], "dev").headline.map((h) => h.runId)).not.toContain("dev-judgeA-j2-dddd");
  });
  it("ignores runs on other splits", () => {
    const pilot = meta("pilot-judgeA-j1-eeee", { split: "pilot" });
    expect(selectRuns([A, B, pilot], "dev").exploratory).toEqual([]);
  });
  it("refuses a meta file without exactly 3 Run records", () => {
    expect(() => selectRuns([{ ...A, runs: A.runs.slice(0, 2) }, B], "dev")).toThrow(/has 2 Run records, expected 3/);
  });
  it("refuses a meta file holding two runIds", () => {
    expect(() => selectRuns([{ ...A, runs: [...A.runs.slice(0, 2), run("dev-judgeA-j1-zzzz", 3)] }, B], "dev")).toThrow(/more than one runId/);
  });
  it("refuses a runId whose records mix splits", () => {
    expect(() => selectRuns([{ ...A, runs: [...A.runs.slice(0, 2), run("dev-judgeA-j1-aaaa", 3, { split: "pilot" })] }, B], "dev")).toThrow(/mixes splits/);
  });
});

describe("checkRubricVersion", () => {
  it("refuses runs on another rubric version", () => {
    const r = { rubricVersion: "2.1" } as Run;
    expect(() => checkRubricVersion([r], "2.2", "Judge A")).toThrow("Judge A: runs are on rubric 2.1, but spec/rubric.json is 2.2");
    expect(() => checkRubricVersion([{ rubricVersion: "2.2" } as Run], "2.2", "Judge A")).not.toThrow();
  });
});
