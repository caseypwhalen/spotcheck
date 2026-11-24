import { describe, expect, it } from "vitest";
import { MAIN_SPLITS, mainRecords, mainSummary } from "./main-set";
import { emptyStats, type WrittenSet } from "./writer";

const TYPE = "refund_or_exception_outside_policy";
const SCENARIO = "clearance_change_of_mind";

function fakeSet(split: string, n: number): WrittenSet {
  const ids = Array.from({ length: n }, (_, i) => `${split}-${i + 1}`);
  const stats = emptyStats();
  stats.failedSlots.push({ slot: 1, step: "plant", type: TYPE });
  return {
    items: ids.map((id) => ({ id, split }) as unknown as WrittenSet["items"][number]),
    key: ids.map((itemId) => ({ itemId, defectType: TYPE, scenario: SCENARIO }) as unknown as WrittenSet["key"][number]),
    log: [{ slot: 1, itemId: null, outcome: "failed", type: TYPE } as unknown as WrittenSet["log"][number]],
    stats,
  };
}

describe("main set", () => {
  const sets = { dev: fakeSet("dev", 3), holdout: fakeSet("holdout", 2) };

  it("writes dev then holdout, keeping each split's order", () => {
    const r = mainRecords(sets);
    expect(r.items.map((x) => x.id)).toEqual(["dev-1", "dev-2", "dev-3", "holdout-1", "holdout-2"]);
    expect(r.key.map((x) => x.itemId)).toEqual(["dev-1", "dev-2", "dev-3", "holdout-1", "holdout-2"]);
  });

  it("tags each log entry with its split, since slot numbers repeat across splits", () => {
    expect(mainRecords(sets).log.map((x) => [x.split, x.slot])).toEqual([["dev", 1], ["holdout", 1]]);
  });

  it("prints item counts per split and nothing about types or scenarios (CLAUDE.md rule 1)", () => {
    const lines = mainSummary(sets, { dev: 4, holdout: 3 });
    expect(lines).toEqual(["dev: 3 of 4 items written", "holdout: 2 of 3 items written"]);
    expect(lines.join("\n")).not.toMatch(new RegExp(`${TYPE}|${SCENARIO}|slot|plant`));
    expect(MAIN_SPLITS).toEqual(["dev", "holdout"]);
  });
});
