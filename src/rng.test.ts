// Seeds here are invented test values; none is the real seed.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MIN_SEED_LENGTH, createRng, parseSeed, seedHash } from "./rng";

const SEED = "a".repeat(MIN_SEED_LENGTH);
const OTHER = "b".repeat(MIN_SEED_LENGTH);

describe("parseSeed", () => {
  it("reads the value from a single SPOTCHECK_SEED line", () => {
    expect(parseSeed(`ANTHROPIC_API_KEY=x\nSPOTCHECK_SEED=${SEED}\n`, undefined)).toBe(SEED);
  });

  it("accepts export, spaces around =, quotes and CRLF line endings", () => {
    expect(parseSeed(`export SPOTCHECK_SEED = ${SEED}`, undefined)).toBe(SEED);
    expect(parseSeed(`SPOTCHECK_SEED="${SEED}"\r\nX=1`, undefined)).toBe(SEED);
    expect(parseSeed(`SPOTCHECK_SEED='${SEED}'`, undefined)).toBe(SEED);
  });

  it("fails when .env is missing", () => {
    expect(() => parseSeed(null, undefined)).toThrow(/\.env not found/);
  });

  it("fails when the variable is missing; a commented-out line does not count", () => {
    expect(() => parseSeed("ANTHROPIC_API_KEY=x\n", undefined)).toThrow(/missing from \.env/);
    expect(() => parseSeed(`# SPOTCHECK_SEED=${SEED}`, undefined)).toThrow(/missing from \.env/);
  });

  it("fails when the variable appears more than once, even with the same value", () => {
    expect(() => parseSeed(`SPOTCHECK_SEED=${SEED}\nSPOTCHECK_SEED=${SEED}`, undefined)).toThrow(/appears 2 times/);
    expect(() => parseSeed(`SPOTCHECK_SEED=${SEED}\nexport SPOTCHECK_SEED=${OTHER}`, undefined)).toThrow(
      /appears 2 times/,
    );
  });

  it("fails when the variable is also set in the shell, even to the same value", () => {
    expect(() => parseSeed(`SPOTCHECK_SEED=${SEED}`, SEED)).toThrow(/set in the shell/);
  });

  it("fails when the value is too short, or has a space in it", () => {
    expect(() => parseSeed(`SPOTCHECK_SEED=${"a".repeat(MIN_SEED_LENGTH - 1)}`, undefined)).toThrow(/at least 32/);
    expect(() => parseSeed(`SPOTCHECK_SEED=${SEED} ${SEED}`, undefined)).toThrow(/single token/);
  });

  it("never puts the value in an error message", () => {
    const secret = "s3cr3t";
    const cases: [string | null, string | undefined][] = [
      [`SPOTCHECK_SEED=${secret}`, undefined], // too short
      [`SPOTCHECK_SEED=${secret} x`, undefined], // space
      [`SPOTCHECK_SEED=${secret}\nSPOTCHECK_SEED=${secret}`, undefined], // twice
      [`SPOTCHECK_SEED=${secret}`, secret], // shell
    ];
    for (const [text, shell] of cases) {
      let message = "";
      try {
        parseSeed(text, shell);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).not.toBe("");
      expect(message).not.toContain(secret);
    }
  });
});

describe("seedHash", () => {
  it("is 16 hex characters, the same for the same seed and different for another", () => {
    expect(seedHash(SEED)).toMatch(/^[0-9a-f]{16}$/);
    expect(seedHash(SEED)).toBe(seedHash(SEED));
    expect(seedHash(SEED)).not.toBe(seedHash(OTHER));
  });

  it("is not a plain SHA-256 of the seed", () => {
    const plain = createHash("sha256").update(SEED).digest("hex");
    expect(plain.startsWith(seedHash(SEED))).toBe(false);
  });
});

describe("createRng", () => {
  const draw = (seed: string, stream: string, n = 20) => {
    const rng = createRng(seed, stream);
    return Array.from({ length: n }, () => rng.next());
  };

  it("same seed and stream give the same sequence", () => {
    expect(draw(SEED, "dev")).toEqual(draw(SEED, "dev"));
  });

  it("a different stream or a different seed gives a different sequence", () => {
    expect(draw(SEED, "dev")).not.toEqual(draw(SEED, "holdout"));
    expect(draw(SEED, "dev")).not.toEqual(draw(OTHER, "dev"));
  });

  it("next stays in [0, 1) and int(n) covers 0..n-1 roughly evenly", () => {
    const rng = createRng(SEED, "dev");
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < 40_000; i++) {
      const x = rng.next();
      expect(x >= 0 && x < 1).toBe(true);
      counts[rng.int(4)]!++;
    }
    for (const c of counts) expect(Math.abs(c - 10_000)).toBeLessThan(500); // ~5.8 standard deviations
  });

  it("shuffle returns a permutation and leaves its input alone", () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const out = createRng(SEED, "dev").shuffle(input);
    expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...out].sort()).toEqual(input);
  });

  it("int and pick reject bad input", () => {
    const rng = createRng(SEED, "dev");
    expect(() => rng.int(0)).toThrow();
    expect(() => rng.int(2.5)).toThrow();
    expect(() => rng.pick([])).toThrow(/empty/);
  });
});
