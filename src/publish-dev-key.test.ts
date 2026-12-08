// Fixtures only; nothing here reads data/ or runs/.
import { describe, expect, it } from "vitest";
import { sha256 } from "./import-labels";
import { checkSameDevRows, chooseKeySources, devLines, PUBLISHED, publishDev, type PublishInput } from "./publish-dev-key";
import type { Run } from "./schema";
import type { MetaFile } from "./score-inputs";

const row = (itemId: string, extra = "") => JSON.stringify({ itemId, kind: "clean", note: extra });
const devIds = new Set(["dev-001", "dev-002"]);
const keyText = [row("dev-001"), row("holdout-001"), row("dev-002"), row("holdout-002")].join("\n") + "\n";
const adjText = row("dev-002", "adj") + "\n";
const freeze = (text = adjText, count = 1) => JSON.stringify({ split: "dev", count, adjudicationSha256: sha256(text), sheetSha256: null, frozenAt: "x" });

const meta = (runId: string): MetaFile => ({
  file: `runs/${runId}.meta.jsonl`,
  runs: [1, 2, 3].map(
    (n) =>
      ({ runId, model: "m", rubricVersion: "2.2", promptVersion: "j1", runNumber: n, split: "dev", settings: {}, inputTokens: 1, outputTokens: 1, costUsd: 0, createdAt: "2026-12-08T00:00:00.000Z" }) as Run,
  ),
});
const judged = [meta("dev-judgeA-j1-aaaa"), meta("dev-judgeB-j1-bbbb")];

const input = (over: Partial<PublishInput> = {}): PublishInput => ({
  devIds,
  keyText,
  adjudicationText: adjText,
  adjudicationFreezeText: freeze(),
  labelsFrozen: true,
  metas: judged,
  alreadyPublished: false,
  ...over,
});

describe("devLines", () => {
  it("keeps only the dev rows, unchanged and in file order", () => {
    expect(devLines(keyText, devIds, "k")).toBe(`${row("dev-001")}\n${row("dev-002")}\n`);
  });
  it("names the line of a row without an itemId, not its content", () => {
    expect(() => devLines(`${row("dev-001")}\n{"secret":"x"}\n`, devIds, "k")).toThrow(/^k line 2 has no itemId$/);
  });
  it("names the line of a row that is not JSON, not its content", () => {
    expect(() => devLines(`${row("dev-001")}\n{"itemId":"dev-002",secret\n`, devIds, "k")).toThrow(/^k line 2 is not valid JSON$/);
  });
});

describe("publishDev", () => {
  it("writes the dev key rows and copies the adjudication byte for byte", () => {
    const out = publishDev(input());
    expect(out.key).toBe(`${row("dev-001")}\n${row("dev-002")}\n`);
    expect(out.key).not.toContain("holdout");
    expect(out.adjudication).toBe(adjText);
  });
  it("refuses before both headline j1 runs exist (judging not done)", () => {
    expect(() => publishDev(input({ metas: [judged[0]!] }))).toThrow(/Judge B: no dev run/);
  });
  it("refuses unfrozen labels", () => {
    expect(() => publishDev(input({ labelsFrozen: false }))).toThrow(/not frozen/);
  });
  it("refuses to overwrite a published file", () => {
    expect(() => publishDev(input({ alreadyPublished: true }))).toThrow(/never overwritten/);
  });
  it("refuses an adjudication changed after its freeze", () => {
    expect(() => publishDev(input({ adjudicationFreezeText: freeze(row("dev-001") + "\n") }))).toThrow(/SHA-256 does not match/);
  });
  it("refuses an adjudication that holds a holdout row", () => {
    const mixed = adjText + row("holdout-001") + "\n";
    expect(() => publishDev(input({ adjudicationText: mixed, adjudicationFreezeText: freeze(mixed, 2) }))).toThrow(/rows for items outside dev/);
  });
  it("refuses a key missing a dev item", () => {
    expect(() => publishDev(input({ keyText: row("dev-001") + "\n" }))).toThrow(/1 entries for the 2 dev items/);
  });
  it("refuses a key with two entries for one dev item", () => {
    expect(() => publishDev(input({ keyText: [row("dev-001"), row("dev-001")].join("\n") }))).toThrow(/more than one entry/);
  });
});

describe("chooseKeySources", () => {
  const priv = { key: "data/key/key.jsonl", adjudication: "data/key/adjudication.jsonl" };
  it("reads the published copies on a fresh clone", () => {
    const has = new Set<string>([PUBLISHED.key, PUBLISHED.adjudication]);
    expect(chooseKeySources((p) => has.has(p), priv)).toEqual({ key: PUBLISHED.key, adjudication: PUBLISHED.adjudication, crossCheck: [] });
  });
  it("reads data/key/ before publishing", () => {
    const has = new Set<string>([priv.key, priv.adjudication]);
    expect(chooseKeySources((p) => has.has(p), priv)).toEqual({ ...priv, crossCheck: [] });
  });
  it("prefers the published copies and cross-checks each file that exists in both places", () => {
    const has = new Set<string>([priv.key, priv.adjudication, PUBLISHED.key, PUBLISHED.adjudication]);
    const src = chooseKeySources((p) => has.has(p), priv);
    expect([src.key, src.adjudication]).toEqual([PUBLISHED.key, PUBLISHED.adjudication]);
    expect(src.crossCheck).toEqual([
      { private: priv.key, published: PUBLISHED.key },
      { private: priv.adjudication, published: PUBLISHED.adjudication },
    ]);
  });
});

describe("checkSameDevRows", () => {
  const published = devLines(keyText, devIds, "k");
  it("accepts a private file whose dev rows match, holdout rows and all", () => {
    expect(() => checkSameDevRows(keyText, published, devIds, "priv", "pub")).not.toThrow();
  });
  it("refuses when a dev row differs", () => {
    const edited = keyText.replace(row("dev-002"), row("dev-002", "changed"));
    expect(() => checkSameDevRows(edited, published, devIds, "priv", "pub")).toThrow("priv and pub disagree on the dev rows");
  });
});
