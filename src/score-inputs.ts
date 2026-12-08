// Loading and gates for scripts/score.ts (docs/finish-line.md, PR 5). Pure functions on file
// text, so every refusal is unit-tested; the script only reads files and passes the text in.
//
// Refuse, never warn. Error messages name files, line numbers, schema paths and runIds, never
// record contents: key lines are secret (CLAUDE.md rule 1).
import type { z } from "zod";
import { sha256 } from "./import-labels";
import { RUNS_PER_ITEM } from "./config";
import type { Run } from "./schema";

/** v1 scores dev only: holdout is sealed (rule 7) and the pilot has no labels. */
export const SCORABLE_SPLITS = ["dev"] as const;
export type ScorableSplit = (typeof SCORABLE_SPLITS)[number];

/** The judge prompt frozen before any dev run (CLAUDE.md "Current phase"). Its runs are the headline. */
export const FROZEN_PROMPT_VERSION = "j1";

/** Judges in the v1 evaluation, by the name judge.ts puts in the runId (`<split>-<name>-<prompt>-<hash>`). */
export const HEADLINE_JUDGES = [
  { label: "Judge A", name: "judgeA" },
  { label: "Judge B", name: "judgeB" },
] as const;

export const SCORE_USAGE = "usage: npm run score -- --split dev";

export function parseScoreArgs(argv: readonly string[]): ScorableSplit {
  if (argv.length !== 2 || argv[0] !== "--split") throw new Error(SCORE_USAGE);
  const split = argv[1]!;
  if (split === "holdout") throw new Error("holdout is sealed in v1: not labeled, judged, read or scored (CLAUDE.md rule 7).");
  if (split === "pilot") throw new Error("pilot items are throwaway and are never scored (compare them with npm run pilot-compare).");
  if (!(SCORABLE_SPLITS as readonly string[]).includes(split)) throw new Error(SCORE_USAGE);
  return split as ScorableSplit;
}

/** Files that must exist before scoring a split (rules 1 and 2: the key is read only for a frozen, adjudicated split). */
export function requiredFiles(split: ScorableSplit, paths: { labelsDir: string; adjudication: string; key: string; items: string; defectPlan: string; rubric: string }): string[] {
  return [
    `${paths.labelsDir}/${split}.jsonl`,
    `${paths.labelsDir}/${split}.freeze.json`,
    paths.adjudication,
    `${paths.labelsDir}/${split}.adjudication.freeze.json`,
    paths.key,
    paths.items,
    paths.defectPlan,
    paths.rubric,
  ];
}

/** Every non-blank line parsed with the schema. Errors give the file, line number and schema paths, never the content. */
export function parseJsonl<S extends z.ZodType>(text: string, schema: S, file: string): z.infer<S>[] {
  const out: z.infer<S>[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error(`${file} line ${i + 1} is not valid JSON`);
    }
    const r = schema.safeParse(raw);
    if (!r.success) {
      const paths = [...new Set(r.error.issues.map((x) => x.path.join(".") || "(record)"))].join(", ");
      throw new Error(`${file} line ${i + 1} does not match its schema (at ${paths})`);
    }
    out.push(r.data);
  });
  return out;
}

/** The labels must be the frozen set: same count as labels/<split>.freeze.json. */
export function checkLabelFreeze(freezeText: string, labelCount: number, split: ScorableSplit, file: string): void {
  const f = parseFreeze(freezeText, file);
  if (f.split !== split) throw new Error(`${file} is for split ${String(f.split)}, not ${split}`);
  if (f.count !== labelCount) throw new Error(`${file} records ${String(f.count)} labels but the label file has ${labelCount}`);
}

/** adjudication.jsonl must be byte-for-byte the file frozen in labels/<split>.adjudication.freeze.json. */
export function checkAdjudicationFreeze(freezeText: string, adjudicationText: string, count: number, split: ScorableSplit, file: string): void {
  const f = parseFreeze(freezeText, file);
  if (f.split !== split) throw new Error(`${file} is for split ${String(f.split)}, not ${split}`);
  if (f.adjudicationSha256 !== sha256(adjudicationText)) {
    throw new Error(`the adjudication file's SHA-256 does not match ${file}: it changed after the freeze (later changes go in labels/changes.jsonl)`);
  }
  if (f.count !== count) throw new Error(`${file} records ${String(f.count)} adjudications but the file has ${count}`);
}

function parseFreeze(text: string, file: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new Error(`${file} is not a JSON object`);
}

// ---------- choosing the runs ----------

/** One runs/<runId>.meta.jsonl file, parsed. */
export type MetaFile = { file: string; runs: Run[] };

export type RunSelection = {
  headline: { label: string; runId: string }[];
  /** Other runIds on this split (another prompt, or a judge outside v1). Not scored in v1; listed in the report. */
  exploratory: string[];
};

/**
 * Picks the headline run for each v1 judge: exactly one runId on this split whose runs used the
 * frozen prompt. Zero or more than one is refused, so the headline can never be a rerun or a pick.
 */
export function selectRuns(metas: readonly MetaFile[], split: ScorableSplit): RunSelection {
  const runIds = new Map<string, Run[]>();
  for (const m of metas) {
    if (m.runs.length === 0) throw new Error(`${m.file} has no Run records`);
    const ids = new Set(m.runs.map((r) => r.runId));
    if (ids.size !== 1) throw new Error(`${m.file} holds Run records for more than one runId`);
    const id = m.runs[0]!.runId;
    if (runIds.has(id)) throw new Error(`runId ${id} appears in more than one meta file`);
    if (m.runs.length !== RUNS_PER_ITEM) throw new Error(`${m.file} has ${m.runs.length} Run records, expected ${RUNS_PER_ITEM}`);
    runIds.set(id, m.runs);
  }
  const onSplit = [...runIds.entries()].filter(([, rs]) => rs.every((r) => r.split === split));
  const mixed = [...runIds.entries()].filter(([, rs]) => rs.some((r) => r.split === split) && !rs.every((r) => r.split === split));
  if (mixed.length) throw new Error(`runId ${mixed[0]![0]} mixes splits in its Run records`);

  const headline = HEADLINE_JUDGES.map(({ label, name }) => {
    const ids = onSplit
      .filter(([id, rs]) => id.startsWith(`${split}-${name}-`) && rs.every((r) => r.promptVersion === FROZEN_PROMPT_VERSION))
      .map(([id]) => id)
      .sort();
    if (ids.length === 0) throw new Error(`${label}: no ${split} run with prompt ${FROZEN_PROMPT_VERSION} found in runs/`);
    if (ids.length > 1) {
      throw new Error(`${label}: ${ids.length} ${split} runIds with prompt ${FROZEN_PROMPT_VERSION} (${ids.join(", ")}); the frozen evaluation must be exactly one`);
    }
    return { label, runId: ids[0]! };
  });
  const chosen = new Set(headline.map((h) => h.runId));
  return { headline, exploratory: onSplit.map(([id]) => id).filter((id) => !chosen.has(id)).sort() };
}

/** The headline runs must be on the frozen rubric version. */
export function checkRubricVersion(runs: readonly Run[], rubricVersion: string, label: string): void {
  if (runs.some((r) => r.rubricVersion !== rubricVersion)) {
    throw new Error(`${label}: runs are on rubric ${runs[0]?.rubricVersion}, but spec/rubric.json is ${rubricVersion}`);
  }
}

