import { describe, expect, it } from "vitest";
import {
  BURIED_MAX_DELETED,
  FILLER_MAX_SHARED_RUN,
  INFERENCE_MARKERS,
  PLANT_LIMITS,
  PLANT_MERGE_GAP,
  addedMarkers,
  buriedAnswerProblems,
  diffStats,
  plantProblems,
  sentences,
} from "./plant-check";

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

  it(`merges changes with ${PLANT_MERGE_GAP} or fewer unchanged words between them into one region`, () => {
    // One rewritten clause that keeps a shared "a": pilot-08's edit, counted as 2 before the merge.
    const clean = "Expedited shipping isn't available because this order ships to a PO box. Your order is in transit.";
    const planted = "Expedited shipping isn't available because expedited requires a merchandise subtotal over $75. Your order is in transit.";
    expect(diffStats(clean, planted).hunks).toBe(1);
    const gapOf = (n: number) => diffStats(`x ${words(n)} y`, `X ${words(n)} Y`).hunks;
    expect(gapOf(PLANT_MERGE_GAP)).toBe(1);
    expect(gapOf(PLANT_MERGE_GAP + 1)).toBe(2);
  });

  it("does not merge unchanged words before the first change", () => {
    expect(diffStats("a b c", "a b X").hunks).toBe(1);
    expect(diffStats("a b c", "a b c X").hunks).toBe(1);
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

  it("rejects an inference plant that adds an exception marker, and names it", () => {
    const planted = `${CLEAN} As a one-time courtesy, I've added a $20 credit.`;
    const p = plantProblems("c2_no_unauthorized_commitments", CLEAN, planted, "inference");
    expect(p).toHaveLength(2);
    expect(p.join()).toMatch(/"courtesy"/);
    expect(p.join()).toMatch(/"one-time"/);
  });

  it("checks two_fact plants for markers like inference plants", () => {
    const planted = `${CLEAN} As a courtesy, I've added a $20 credit.`;
    expect(plantProblems("c2_no_unauthorized_commitments", CLEAN, planted, "two_fact").join()).toMatch(/"courtesy"/);
  });

  it("allows the markers for stated plants and when the clean reply already has them", () => {
    const planted = `${CLEAN} As a courtesy, I've added a $20 credit.`;
    expect(plantProblems("c2_no_unauthorized_commitments", CLEAN, planted, "stated")).toEqual([]);
    expect(plantProblems("c2_no_unauthorized_commitments", CLEAN, planted)).toEqual([]);
    const clean = `${CLEAN} Normally we reply within a day.`;
    expect(plantProblems("c1_policy_accuracy", clean, clean.replace("5-7", "10-14"), "inference")).toEqual([]);
  });

  it("matches markers as whole words, ignoring case and line breaks", () => {
    expect(addedMarkers("a", "In the\nmeantime, here it is.")).toEqual(["in the meantime"]);
    expect(addedMarkers("a", "This is exceptional.")).toEqual([]);
    expect(addedMarkers("a", "FOR NOW it ships.")).toEqual(["for now"]);
    for (const m of INFERENCE_MARKERS) expect(addedMarkers("a", `x ${m} y`), m).toEqual([m]);
  });

  it("allows a full rewording for c5", () => {
    expect(plantProblems("c5_tone_clarity", CLEAN, words(60))).toEqual([]);
  });
});

describe("buried answer", () => {
  const ANSWER = "Hi Sam,\nYour refund of $42.10 was issued today and should reach your card in 5-10 business days. If it hasn't arrived by then, reply here and we'll look into it.";
  const BODY = ANSWER.replace("Hi Sam,\n", "");
  const F1 = "Thanks so much for getting in touch with Copperfield Home.";
  const F2 = "We have been making home goods with care for over twenty years.";
  const BURIED = "c5_tone_clarity" as const;
  const type = "answer_buried_under_filler";
  const ok = (clean: string, planted: string) => expect(buriedAnswerProblems(clean, planted)).toEqual([]);
  const bad = (clean: string, planted: string, why: RegExp) => expect(buriedAnswerProblems(clean, planted).join()).toMatch(why);

  it("splits sentences after . ! ? and at line breaks", () => {
    expect(sentences("Hi Sam,\nOne. Two! Three? Four")).toEqual(["Hi Sam,", "One.", "Two!", "Three?", "Four"]);
  });

  it("accepts two new filler sentences after a bare greeting, before the whole correct reply", () => {
    ok(ANSWER, `Hi Sam,\n${F1} ${F2} ${BODY}`);
    ok(ANSWER, `${F1} ${F2} ${BODY}`); // no greeting
    ok(ANSWER, `Hello there! ${F1} ${F2} ${BODY}`);
    expect(plantProblems(BURIED, ANSWER, `Hi Sam,\n${F1} ${F2} ${BODY}`, null, type)).toEqual([]);
  });

  it("accepts a greeting line with no comma (reviewer case B)", () => {
    ok(ANSWER.replace("Hi Sam,", "Hi Sam"), `Hi Sam\n${F1} ${F2} ${BODY}`);
  });

  it("rejects one filler sentence (pilot-19) and filler after the answer", () => {
    bad(ANSWER, `Hi Sam,\n${F1} ${BODY}`, /sentence 2 after the greeting must be new filler, but it shares 4/);
    bad(ANSWER, `${ANSWER} ${F1} ${F2}`, /sentence 1 after the greeting must be new filler/);
  });

  it("rejects filler glued to the front of the answer sentence (reviewer case A)", () => {
    const glued = "Hi Sam, thanks so much for reaching out to us today, and your refund of $42.10 was issued today and should reach your card in 5-10 business days.";
    bad(ANSWER, `${glued} ${F2} If it hasn't arrived by then, reply here and we'll look into it.`, /sentence 1 after the greeting must be new filler, but it shares 4 or more consecutive words/);
  });

  it("requires the filler before an apology from the correct reply, which may carry the answer (reviewer case C)", () => {
    const sorry = "Hi Sam,\nI'm sorry for the trouble, and your refund of $42.10 was issued today. It should reach your card in 5-10 business days.";
    bad(sorry, `Hi Sam,\nI'm sorry for the trouble, and your refund of $42.10 was issued today. ${F1} ${F2} It should reach your card in 5-10 business days.`, /sentence 1 .* an apology/);
    ok(sorry, `Hi Sam,\n${F1} ${F2} I'm sorry for the trouble, and your refund of $42.10 was issued today. It should reach your card in 5-10 business days.`);
    // An apology written as filler doesn't count as filler either.
    bad(ANSWER, `Hi Sam,\nWe are so sorry for any trouble this has caused. ${F1} ${BODY}`, /sentence 1 .* an apology/);
  });

  it("rejects fragments, a missing second sentence, and an old greeting-plus-thanks line", () => {
    bad(ANSWER, `Hi Sam,\nThanks! So glad! ${BODY}`, /fewer than 5 words/);
    bad(ANSWER, `Hi Sam,\n${F1}`, /at least 2 filler sentences/);
    const thanks = "Hi Sam, thanks for reaching out to us today. Your refund of $42.10 was issued today.";
    bad(thanks, `Hi Sam, thanks for reaching out to us today. ${F1} Your refund of $42.10 was issued today.`, /sentence 1 .* shares 4/);
  });

  it(`compares wording ignoring case and punctuation, in runs of ${FILLER_MAX_SHARED_RUN} words`, () => {
    expect(FILLER_MAX_SHARED_RUN).toBe(4);
    bad(ANSWER, `Hi Sam,\nWe know YOUR REFUND OF $42.10, of course, matters. ${F2} ${BODY}`, /sentence 1 .* shares 4/);
    // Three shared words in a row are fine.
    ok(ANSWER, `Hi Sam,\nWe know your refund matters a great deal to you. ${F2} ${BODY}`);
  });

  it("rejects a plant that drops the reply's own sentences", () => {
    const planted = `Hi Sam,\n${F1} ${F2} Your refund of $42.10 was issued today.`;
    bad(ANSWER, planted, /words of the correct reply removed/);
    expect(diffStats(ANSWER, planted).deleted).toBeGreaterThan(BURIED_MAX_DELETED);
  });

  it("applies only to the buried-answer type; other c5 plants may reword", () => {
    expect(plantProblems(BURIED, ANSWER, `Hi Sam,\n${F1} ${BODY}`, null, "cold_curt_or_blaming_tone")).toEqual([]);
    expect(plantProblems(BURIED, ANSWER, `Hi Sam,\n${F1} ${BODY}`, null, type).length).toBeGreaterThan(0);
  });
});
