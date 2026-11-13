// The secret seed, the seeded random generator, and the seed hash recorded in the key.
//
// The seed decides which items get which planted defects, so knowing it is as good as
// reading the key. It lives only in .env (read-denied to Claude sessions in
// .claude/settings.json) and nothing here ever puts it in a message or a log.
import { createHash } from "node:crypto";

export const SEED_VAR = "SPOTCHECK_SEED";
export const MIN_SEED_LENGTH = 32;

const CREATE_SEED_HINT = `Create one with: echo "${SEED_VAR}=$(openssl rand -hex 32)" >> .env`;

/**
 * Reads the seed from the text of .env. Fails, without ever quoting the value, when:
 *  - .env is missing, or has no SPOTCHECK_SEED line;
 *  - SPOTCHECK_SEED appears more than once (e.g. after appending twice);
 *  - SPOTCHECK_SEED is also set in the shell, so a different seed could be used without noticing;
 *  - the value is shorter than MIN_SEED_LENGTH or contains whitespace.
 */
export function parseSeed(envFileText: string | null, shellValue: string | undefined): string {
  if (shellValue !== undefined) {
    throw new Error(`${SEED_VAR} is set in the shell environment. Unset it; the seed must come only from .env.`);
  }
  if (envFileText === null) {
    throw new Error(`.env not found. ${CREATE_SEED_HINT}`);
  }
  const line = new RegExp(`^\\s*(?:export\\s+)?${SEED_VAR}\\s*=(.*)$`);
  const matches = envFileText
    .split(/\r?\n/)
    .map((l) => line.exec(l))
    .filter((m) => m !== null);
  if (matches.length === 0) {
    throw new Error(`${SEED_VAR} is missing from .env. ${CREATE_SEED_HINT}`);
  }
  if (matches.length > 1) {
    throw new Error(`${SEED_VAR} appears ${matches.length} times in .env. Keep exactly one line.`);
  }
  let value = matches[0]![1]!.trim();
  const quoted = /^(["'])(.*)\1$/.exec(value);
  if (quoted) value = quoted[2]!;
  if (/\s/.test(value)) {
    throw new Error(`${SEED_VAR} in .env must be a single token with no spaces.`);
  }
  if (value.length < MIN_SEED_LENGTH) {
    throw new Error(`${SEED_VAR} in .env must be at least ${MIN_SEED_LENGTH} characters. ${CREATE_SEED_HINT}`);
  }
  return value;
}

/**
 * Identifies which seed produced a key, without revealing it: the first 16 hex characters of a
 * SHA-256 under its own prefix. The prefix differs from the generator's (createRng), so the
 * recorded hash can never be used as generator input.
 */
export function seedHash(seed: string): string {
  return createHash("sha256").update(`spotcheck-seed-id:v1:${seed}`).digest("hex").slice(0, 16);
}

export type Rng = {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [0, n). */
  int(n: number): number;
  pick<T>(xs: readonly T[]): T;
  /** A shuffled copy (Fisher-Yates). */
  shuffle<T>(xs: readonly T[]): T[];
};

/**
 * A deterministic generator for one named stream ("dev", "holdout", "pilot"). Each stream gets
 * its own state from SHA-256 of (stream, seed), so the streams are independent of each other.
 * The generator is sfc32, which is plenty for shuffling and picking. It is not a cryptographic generator.
 */
export function createRng(seed: string, stream: string): Rng {
  const digest = createHash("sha256").update(JSON.stringify(["spotcheck-rng:v1", stream, seed])).digest();
  let a = digest.readUInt32LE(0);
  let b = digest.readUInt32LE(4);
  let c = digest.readUInt32LE(8);
  let d = digest.readUInt32LE(12);

  const next = () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 15; i++) next(); // mix the initial state

  const int = (n: number) => {
    if (!Number.isInteger(n) || n <= 0) throw new Error(`rng.int: need a positive integer, got ${n}`);
    return Math.floor(next() * n);
  };

  return {
    next,
    int,
    pick: (xs) => {
      if (xs.length === 0) throw new Error("rng.pick: empty list");
      return xs[int(xs.length)]!;
    },
    shuffle: (xs) => {
      const out = [...xs];
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(i + 1);
        [out[i], out[j]] = [out[j]!, out[i]!];
      }
      return out;
    },
  };
}
