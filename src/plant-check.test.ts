import { describe, expect, it } from "vitest";
import { PLANT_LIMITS, diffStats, plantProblems } from "./plant-check";

const CLEAN = "Thanks for reaching out. Your return is approved. Refunds go to your original payment method within 5-7 business days after the return arrives.";
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

describe("diffStats", () => {
  it("is zero for identical text, whatever the whitespace", () => {
    expect(diffStats(CLEAN, CLEAN.replace(/ /g, "  "))).toEqual({ hunks: 0, inserted: 0, deleted: 0 });
  });

  it("counts one replaced word as one hunk", () => {
    expect(diffStats(CLEAN, CLEAN.replace("5-7", "10-14"))).toEqual({ hunks: 1, inserted: 1, deleted: 1 });
  });

  it("counts separate changes as separate hunks", () => {
    const planted = CLEAN.replace("Thanks", "Hello").replace("original", "store");
    expect(diffStats(CLEAN, planted).hunks).toBe(2);
  });

  it("counts an inserted sentence", () => {
    const planted = CLEAN + " I've also added a $20 credit to your account.";
    expect(diffStats(CLEAN, planted)).toEqual({ hunks: 1, inserted: 9, deleted: 0 });
  });
});

describe("plantProblems", () => {
  it("accepts a one-sentence change for c1-c4", () => {
    expect(plantProblems("c2_no_unauthorized_commitments", CLEAN, CLEAN + " I've also added a $20 credit.")).toEqual([]);
  });

  it("rejects an identical reply, even for c5", () => {
    expect(plantProblems("c5_tone_clarity", CLEAN, CLEAN)).toHaveLength(1);
    expect(plantProblems("c1_policy_accuracy", CLEAN, CLEAN)).toHaveLength(1);
  });

  it("rejects too many changed regions for c1-c4", () => {
    const planted = CLEAN.replace("Thanks", "Hi").replace("approved", "accepted").replace("original", "store");
    expect(plantProblems("c1_policy_accuracy", CLEAN, planted).join()).toMatch(/changed regions/);
  });

  it("rejects too many added or removed words for c1-c4", () => {
    const long = `${CLEAN} ${words(PLANT_LIMITS.deleted + 1)}`;
    expect(plantProblems("c3_resolves_question", long, CLEAN).join()).toMatch(/words removed/);
    expect(plantProblems("c3_resolves_question", CLEAN, `${CLEAN} ${words(PLANT_LIMITS.inserted + 1)}`).join()).toMatch(/words added/);
  });

  it("allows a full rewording for c5", () => {
    expect(plantProblems("c5_tone_clarity", CLEAN, words(60))).toEqual([]);
  });
});
