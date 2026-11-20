// A fake Anthropic client stands in for the API; nothing here reaches the network.
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MODELS, THINKING, type ModelConfig } from "./config";
import { BadResponseError, anthropicCall, assertModelReady, costUsd } from "./llm";

const Out = z.object({ reply: z.string() });
const SETTINGS = { max_tokens: 1000, effort: "high" } as const;
const REQ = { system: "s", user: "u", schema: Out };

type FakeResponse = {
  stop_reason: string;
  parsed_output: unknown;
  usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
};

function fakeClient(response: FakeResponse) {
  const requests: Record<string, unknown>[] = [];
  const client = {
    messages: {
      parse: async (body: Record<string, unknown>) => {
        requests.push(body);
        return response;
      },
    },
  } as unknown as Anthropic;
  return { client, requests };
}

const usage = { input_tokens: 100, output_tokens: 40, cache_creation_input_tokens: 5, cache_read_input_tokens: 3 };

describe("anthropicCall", () => {
  it("returns the validated output and counts cache tokens as input", async () => {
    const { client, requests } = fakeClient({ stop_reason: "end_turn", parsed_output: { reply: "hi" }, usage });
    const r = await anthropicCall(MODELS.writer, SETTINGS, client)(REQ);
    expect(r).toEqual({ output: { reply: "hi" }, usage: { inputTokens: 108, outputTokens: 40 } });
    expect(requests[0]).toMatchObject({ model: MODELS.writer.id, max_tokens: 1000, thinking: { type: "adaptive" }, output_config: { effort: "high" } });
    expect(requests[0]).not.toHaveProperty("temperature");
    // What the scripts record as settings.thinking is exactly what was sent.
    expect(requests[0]!.thinking).toEqual(THINKING);
  });

  it.each([
    ["refusal", { stop_reason: "refusal", parsed_output: null }],
    ["hit max_tokens", { stop_reason: "max_tokens", parsed_output: null }],
    ["no parsed output", { stop_reason: "end_turn", parsed_output: null }],
    ["output failed the schema", { stop_reason: "end_turn", parsed_output: { reply: 5 } }],
  ])("throws BadResponseError (%s) carrying the billed usage", async (message, r) => {
    const { client } = fakeClient({ ...r, usage });
    const err = await anthropicCall(MODELS.writer, SETTINGS, client)(REQ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadResponseError);
    expect((err as BadResponseError).message).toBe(message);
    expect((err as BadResponseError).usage).toEqual({ inputTokens: 108, outputTokens: 40 });
  });
});

describe("assertModelReady", () => {
  const ok: ModelConfig = { provider: "anthropic", id: "real-id", inputUsdPerMTok: 1, outputUsdPerMTok: 2 };

  it("accepts a real ID with both prices", () => {
    expect(() => assertModelReady("x", ok)).not.toThrow();
  });

  it("refuses a placeholder ID", () => {
    expect(() => assertModelReady("x", { ...ok, id: "VERIFY-something" })).toThrow(/placeholder/);
  });

  it("refuses a missing input or output price", () => {
    expect(() => assertModelReady("x", { ...ok, inputUsdPerMTok: null })).toThrow(/price missing/);
    expect(() => assertModelReady("x", { ...ok, outputUsdPerMTok: null })).toThrow(/price missing/);
  });

  it("matches config: Anthropic models are ready, Judge C is not yet", () => {
    for (const m of [MODELS.writer, MODELS.judgeA, MODELS.judgeB]) expect(() => assertModelReady(m.id, m)).not.toThrow();
    expect(() => assertModelReady("judgeC", MODELS.judgeC)).toThrow();
  });
});

describe("costUsd", () => {
  it("prices input and output per million tokens", () => {
    const m: ModelConfig = { provider: "anthropic", id: "m", inputUsdPerMTok: 2, outputUsdPerMTok: 10 };
    expect(costUsd(m, { inputTokens: 1_000_000, outputTokens: 0 })).toBe(2);
    expect(costUsd(m, { inputTokens: 0, outputTokens: 500_000 })).toBe(5);
    expect(costUsd(m, { inputTokens: 2_500, outputTokens: 3_000 })).toBeCloseTo(0.035, 10);
  });

  it("throws rather than reporting $0 for a missing price", () => {
    expect(() => costUsd(MODELS.judgeC, { inputTokens: 1, outputTokens: 1 })).toThrow(/no price/);
  });
});
