// generate.ts: allocates planted types to scenarios, and for the pilot writes the items.
//
//   npm run generate                          dev + holdout: allocation check only, prints pass/fail and tries
//   npm run generate -- --pilot --dry-run     the 20-item pilot: prints the allocation and the first
//                                             item's context prompt; no model calls, nothing written
//   npm run generate -- --pilot [--max-usd N] the pilot: writes data/pilot/ (paid; needs ANTHROPIC_API_KEY)
//
// Writing the main set stays switched off until after the pilot.
//
// Guards (owner decisions, PR #6 thread):
//   - the seed comes only from .env, exactly once, and is never printed (src/rng.ts);
//   - refuses to run while the main set exists (data/items.jsonl or data/key/key.jsonl),
//     checking only that the files exist, never reading them;
//   - prints no per-scenario breakdown of the main allocation (CLAUDE.md rule 1);
//   - never overwrites data/pilot/.
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
import {
  MAX_ALLOCATION_TRIES,
  MODELS,
  PATHS,
  PILOT_PLAN,
  THINKING,
  WRITER_CONCURRENCY,
  WRITER_MAX_USD,
  WRITER_PROMPT_VERSION,
  WRITER_SETTINGS,
} from "../src/config";
import { anthropicCall, assertModelReady, costUsd, envValue, type Usage } from "../src/llm";
import { loadPlan, type Plan } from "../src/plan";
import { SEED_VAR, createRng, parseSeed, seedHash } from "../src/rng";
import { STEPS, contextPrompt, makeSetups, systemPrompt, writeSet, type Rubric, type Specs, type WriterStats } from "../src/writer";
import { messageNotes, requirements } from "../src/context-check";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const path = (p: string) => resolve(ROOT, p);
const USAGE = "usage: npm run generate [-- --pilot [--dry-run] [--max-usd N]]";

/** Rough per-call token counts for the up-front estimate (writer prompt ~2.5K in; adaptive thinking at high effort). */
const ESTIMATE = { inputTokens: 2_500, outputTokens: 3_000 };

type Args = { pilot: boolean; dryRun: boolean; maxUsd: number };

function parseArgs(args: string[]): Args {
  const out: Args = { pilot: false, dryRun: false, maxUsd: WRITER_MAX_USD };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--pilot") out.pilot = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--max-usd") {
      const n = Number(args[++i]);
      if (!(n > 0)) throw new Error(`--max-usd needs a positive number\n${USAGE}`);
      out.maxUsd = n;
    } else throw new Error(`unknown argument: ${a}\n${USAGE}`);
  }
  if (!out.pilot && (out.dryRun || args.includes("--max-usd"))) throw new Error(`--dry-run and --max-usd apply to --pilot only\n${USAGE}`);
  return out;
}

async function main(argv: string[]): Promise<void> {
  const args = parseArgs(argv);

  if (!args.pilot) {
    for (const p of [PATHS.items, PATHS.key]) {
      if (existsSync(path(p))) throw new Error(`${p} already exists. generate.ts never overwrites the main set.`);
    }
  }

  const envPath = path(".env");
  const envText = existsSync(envPath) ? readFileSync(envPath, "utf8") : null;
  const seed = parseSeed(envText, process.env[SEED_VAR]);
  const plan = loadPlan(path(PATHS.defectPlan));

  if (!args.pilot) {
    for (const split of ["dev", "holdout"] as const) {
      const { slots, tries } = allocateSplit(plan, createRng(seed, split), MAX_ALLOCATION_TRIES);
      // allocateSplit only returns allocations that pass the scenario rules; this is the independent check.
      const ok = checkMatchesPlan(plan, slots, mainExpectation(plan)).length === 0;
      if (!ok) throw new Error(`${split}: fail (allocation does not match the plan)`);
      console.log(`${split}: pass (${tries} tries)`);
    }
    console.log("Writing the main set is switched off until after the pilot: nothing written.");
    return;
  }

  const slots = allocatePilot(plan, PILOT_PLAN, createRng(seed, "pilot"));
  const ok = checkMatchesPlan(plan, slots, pilotExpectation(plan, PILOT_PLAN)).length === 0;
  if (!ok) throw new Error("pilot: fail (allocation does not match the plan)");
  const hash = seedHash(seed);
  console.log(`pilot: pass (plan ${plan.version}, seed ${hash})`);
  printPilot(slots);

  const specs = loadSpecs(plan);
  // The writer's draws (today, order presence, style, final shuffle) use their own stream, so the allocation above never changes.
  const writerRng = () => createRng(seed, "pilot-writer");

  if (args.dryRun) {
    const setup = makeSetups(slots, writerRng())[0]!;
    const scenario = plan.scenarios.find((s) => s.id === slots[0]!.scenario)!;
    console.log("\n--- system prompt ---\n" + systemPrompt(specs));
    console.log("\n--- context prompt, slot 1 ---\n" + contextPrompt(scenario, requirements(slots[0]!, setup).map((r) => r.text), messageNotes(slots[0]!)));
    console.log("\nDry run: no model calls, nothing written.");
    return;
  }

  for (const p of [PATHS.pilotItems, PATHS.pilotKey, PATHS.pilotWriterLog, PATHS.pilotMeta]) {
    if (existsSync(path(p))) throw new Error(`${p} already exists. Delete data/pilot/ yourself to regenerate the pilot.`);
  }
  assertModelReady("writer", MODELS.writer);
  const apiKey = envValue("ANTHROPIC_API_KEY", envText, process.env.ANTHROPIC_API_KEY);
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is missing from .env and the shell.");

  const calls = slots.length * 2 + slots.filter((s) => s.kind === "defect").length;
  const estimate = costUsd(MODELS.writer, { inputTokens: calls * ESTIMATE.inputTokens, outputTokens: calls * ESTIMATE.outputTokens });
  console.log(`\nWriter ${MODELS.writer.id}: ${calls} calls before retries, estimated $${estimate.toFixed(2)}; stops at $${args.maxUsd.toFixed(2)}.`);

  const total: Usage = { inputTokens: 0, outputTokens: 0 };
  const spent = () => costUsd(MODELS.writer, total);
  const call = anthropicCall(MODELS.writer, WRITER_SETTINGS, new Anthropic({ apiKey, maxRetries: 4 }));
  let set;
  try {
    set = await writeSet(specs, slots, "pilot", writerRng(), hash, {
      call,
      spend: (u) => {
        total.inputTokens += u.inputTokens;
        total.outputTokens += u.outputTokens;
        if (spent() > args.maxUsd) throw new Error(`spent $${spent().toFixed(2)}, over the $${args.maxUsd.toFixed(2)} cap`);
      },
      // Pilot only: the problems describe the item, which is fine for the throwaway pilot key.
      onRetry: (i, step, problems) => console.log(`  retry: slot ${i + 1} ${step}: ${problems.join("; ")}`),
    }, WRITER_CONCURRENCY);
  } catch (e) {
    throw new Error(`${(e as Error).message}. Nothing written; spent $${spent().toFixed(2)}.`);
  }

  mkdirSync(path(PATHS.pilotDir), { recursive: true });
  const jsonl = (xs: unknown[]) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";
  writeFileSync(path(PATHS.pilotItems), jsonl(set.items), { flag: "wx" });
  writeFileSync(path(PATHS.pilotKey), jsonl(set.key), { flag: "wx" });
  writeFileSync(path(PATHS.pilotWriterLog), jsonl(set.log), { flag: "wx" });
  const meta = {
    split: "pilot",
    model: MODELS.writer.id,
    settings: { ...WRITER_SETTINGS, thinking: THINKING },
    promptVersion: WRITER_PROMPT_VERSION,
    planVersion: plan.version,
    rubricVersion: (JSON.parse(readFileSync(path(PATHS.rubric), "utf8")) as { version: string }).version,
    seedHash: hash,
    slots: slots.length,
    items: set.items.length,
    // Per-step calls, retries, refusals, unusable responses and terminal failures, plus no-hook skips
    // and failed slots by type. Fine for the pilot; for the main set this names types, so it goes with the key.
    writerStats: set.stats,
    ...total,
    costUsd: Number(spent().toFixed(4)),
    createdAt: new Date().toISOString(),
  };
  writeFileSync(path(PATHS.pilotMeta), JSON.stringify(meta, null, 2) + "\n", { flag: "wx" });
  console.log(`Wrote ${set.items.length} of ${slots.length} items to ${PATHS.pilotDir}/ (${total.inputTokens} in, ${total.outputTokens} out tokens, $${spent().toFixed(2)}).`);
  printStats(set.stats);
}

/** Pilot only: the counts name planted types. */
function printStats(stats: WriterStats): void {
  for (const step of STEPS) {
    const s = stats.steps[step];
    const bad = Object.entries(s.badResponses).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
    console.log(`  ${step}: ${s.calls} calls, ${s.retries} retries, ${s.refusals} refusals, ${s.terminalFailures} terminal failures; unusable: ${bad}`);
  }
  const skips = Object.entries(stats.noHookSkips).map(([k, n]) => `${k} ${n}`).join(", ");
  console.log(`  no-hook skips: ${skips || "none"}`);
  for (const f of stats.failedSlots) console.log(`  dropped: slot ${f.slot} (${f.type ?? "clean"}) failed at ${f.step}`);
}

function loadSpecs(plan: Plan): Specs {
  const planJson = JSON.parse(readFileSync(path(PATHS.defectPlan), "utf8")) as { difficultyLevels: Specs["difficultyLevels"] };
  return {
    policy: readFileSync(path(PATHS.policy), "utf8"),
    rubric: JSON.parse(readFileSync(path(PATHS.rubric), "utf8")) as Rubric,
    plan,
    difficultyLevels: planJson.difficultyLevels,
  };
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

main(process.argv.slice(2)).catch((e) => {
  // Errors from the seed, plan and allocation code never contain the seed or a per-scenario breakdown.
  console.error(`generate: ${(e as Error).message}`);
  process.exit(1);
});
