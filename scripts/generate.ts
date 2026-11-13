// generate.ts: SKELETON. Allocates planted types to scenarios for dev and holdout (or the
// pilot) and checks the allocation. No model calls and no writer yet, so it writes nothing.
//
//   npm run generate            dev + holdout: prints pass/fail and the number of tries only
//   npm run generate -- --pilot the 20-item pilot: prints the allocation (the pilot key may be shown)
//
// Guards (owner decisions, PR #6 thread):
//   - the seed comes only from .env, exactly once, and is never printed (src/rng.ts);
//   - refuses to run while the main set exists (data/items.jsonl or data/key/key.jsonl),
//     checking only that the files exist, never reading them;
//   - prints no per-scenario breakdown of the main allocation (CLAUDE.md rule 1).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  allocatePilot,
  allocateSplit,
  checkMatchesPlan,
  mainExpectation,
  pilotExpectation,
  type Slot,
} from "../src/allocate";
import { MAX_ALLOCATION_TRIES, PATHS, PILOT_PLAN } from "../src/config";
import { loadPlan } from "../src/plan";
import { SEED_VAR, createRng, parseSeed, seedHash } from "../src/rng";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const path = (p: string) => resolve(ROOT, p);
const USAGE = "usage: npm run generate [-- --pilot]";

function main(args: string[]): void {
  const unknown = args.filter((a) => a !== "--pilot");
  if (unknown.length > 0) throw new Error(`unknown argument: ${unknown.join(" ")}\n${USAGE}`);
  const pilot = args.includes("--pilot");

  if (!pilot) {
    for (const p of [PATHS.items, PATHS.key]) {
      if (existsSync(path(p))) throw new Error(`${p} already exists. generate.ts never overwrites the main set.`);
    }
  }

  const envPath = path(".env");
  const seed = parseSeed(existsSync(envPath) ? readFileSync(envPath, "utf8") : null, process.env[SEED_VAR]);
  const plan = loadPlan(path(PATHS.defectPlan));

  if (pilot) {
    const slots = allocatePilot(plan, PILOT_PLAN, createRng(seed, "pilot"));
    const ok = checkMatchesPlan(plan, slots, pilotExpectation(plan, PILOT_PLAN)).length === 0;
    if (!ok) throw new Error("pilot: fail (allocation does not match the plan)");
    console.log(`pilot: pass (plan ${plan.version}, seed ${seedHash(seed)})`);
    printPilot(slots);
  } else {
    for (const split of ["dev", "holdout"] as const) {
      const { slots, tries } = allocateSplit(plan, createRng(seed, split), MAX_ALLOCATION_TRIES);
      // allocateSplit only returns allocations that pass the scenario rules; this is the independent check.
      const ok = checkMatchesPlan(plan, slots, mainExpectation(plan)).length === 0;
      if (!ok) throw new Error(`${split}: fail (allocation does not match the plan)`);
      console.log(`${split}: pass (${tries} tries)`);
    }
  }
  console.log("Writer not implemented yet: nothing written.");
}

/** The pilot key may be printed and discussed (CLAUDE.md, step 2). Never call this for dev or holdout. */
function printPilot(slots: Slot[]): void {
  const rows = slots.map((s, i) => [
    String(i + 1),
    s.scenario,
    s.kind + (s.hardPass ? " (hard pass)" : ""),
    s.type ?? "-",
    s.difficulty ?? "-",
    s.trapValues.join("; ") || "-",
    s.twoPart ? "yes" : "no",
  ]);
  const header = ["#", "scenario", "kind", "type", "difficulty", "trap values", "two-part"];
  const widths = header.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c]!.length)));
  for (const r of [header, ...rows]) console.log(r.map((cell, c) => cell.padEnd(widths[c]!)).join("  ").trimEnd());
}

try {
  main(process.argv.slice(2));
} catch (e) {
  // Errors from the seed, plan and allocation code never contain the seed or a per-scenario breakdown.
  console.error(`generate: ${(e as Error).message}`);
  process.exit(1);
}
