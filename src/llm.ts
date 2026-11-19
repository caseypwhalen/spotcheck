// One structured call to a model, returning the Zod-validated output and the token counts.
// Scripts take a StructuredCall, so tests pass a fake and never reach the network.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import type { ModelConfig } from "./config";

export type Usage = { inputTokens: number; outputTokens: number };

export type StructuredRequest<T> = {
  system: string;
  user: string;
  /** A plain Zod object (no refinements): it is also sent to the API as the output JSON schema. */
  schema: z.ZodType<T>;
};

export type StructuredCall = <T>(req: StructuredRequest<T>) => Promise<{ output: T; usage: Usage }>;

/** Thrown for a response that is unusable but billed: a refusal, a cut-off, or output that fails the schema. */
export class BadResponseError extends Error {
  constructor(
    message: string,
    readonly usage: Usage,
  ) {
    super(message);
  }
}

/**
 * A variable from the shell, else from the text of .env. Only the named line is read, so other
 * .env values (the seed) never reach process.env.
 */
export function envValue(name: string, envFileText: string | null, shell: string | undefined): string | undefined {
  if (shell) return shell;
  const m = envFileText?.split(/\r?\n/).map((l) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=(.*)$`).exec(l)).find((x) => x);
  const v = m?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2");
  return v ? v : undefined;
}

/** Refuses placeholder IDs and missing prices (src/config.ts). */
export function assertModelReady(name: string, m: ModelConfig): void {
  if (m.id.startsWith("VERIFY")) throw new Error(`${name}: model ID is still a placeholder (${m.id})`);
  if (m.inputUsdPerMTok === null || m.outputUsdPerMTok === null) throw new Error(`${name}: price missing in src/config.ts`);
}

export function costUsd(m: ModelConfig, u: Usage): number {
  if (m.inputUsdPerMTok === null || m.outputUsdPerMTok === null) throw new Error(`no price for ${m.id}`);
  return (u.inputTokens * m.inputUsdPerMTok + u.outputTokens * m.outputUsdPerMTok) / 1e6;
}

/**
 * Settings sent with every call, recorded in the run's metadata. No sampling parameters: current
 * models reject non-default temperature. No refusal fallback: a fallback would silently switch
 * the model for some items, so a refusal is a bad response instead.
 */
export type AnthropicSettings = { max_tokens: number; effort: "low" | "medium" | "high" | "xhigh" | "max" };

export function anthropicCall(m: ModelConfig, settings: AnthropicSettings, client = new Anthropic({ maxRetries: 4 })): StructuredCall {
  return async <T>(req: StructuredRequest<T>) => {
    const response = await client.messages.parse({
      model: m.id,
      max_tokens: settings.max_tokens,
      thinking: { type: "adaptive" },
      output_config: { effort: settings.effort, format: zodOutputFormat(req.schema as z.ZodType<T> & z.ZodObject) },
      system: req.system,
      messages: [{ role: "user", content: req.user }],
    });
    const u = response.usage;
    const usage: Usage = {
      inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
      outputTokens: u.output_tokens,
    };
    if (response.stop_reason === "refusal") throw new BadResponseError("refusal", usage);
    if (response.stop_reason === "max_tokens") throw new BadResponseError("hit max_tokens", usage);
    if (response.parsed_output === null || response.parsed_output === undefined) throw new BadResponseError("no parsed output", usage);
    const checked = req.schema.safeParse(response.parsed_output);
    if (!checked.success) throw new BadResponseError("output failed the schema", usage);
    return { output: checked.data, usage };
  };
}
