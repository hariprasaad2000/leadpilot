import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { buildTools } from "../src/agent.ts";
import { forGemini, runGemini } from "../src/gemini.ts";

const env = { GEMINI_API_KEY: "k", GEMINI_MODEL: "gemini-helium", EFFORT: "medium" } as any;
const ran: unknown[] = [];
const tool = betaZodTool({
  name: "search", description: "Search.",
  inputSchema: z.object({ kind: z.enum(["land", "home"]).nullable(), max: z.number().nullable().describe("In AED.") }),
  run: async (input) => { ran.push(input); return "found"; },
});
const call = (id: string, name: string, args: unknown) => ({ type: "function_call", id, name, arguments: args });
const done = { status: "completed", steps: [{ type: "model_output" }] };

/** Answers each request with the next reply, and returns what was sent. */
function answer(...replies: object[]) {
  const sent: any[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => { sent.push(JSON.parse(init.body as string)); return Response.json(replies.shift()); });
  return sent;
}
afterEach(() => { vi.unstubAllGlobals(); ran.length = 0; });

it("writes optional values the way Gemini expects", () => {
  expect(forGemini((tool as any).input_schema).properties).toEqual({
    kind: { type: ["string", "null"], enum: ["land", "home", null] },
    max: { type: ["number", "null"], description: "In AED." },
  });
});

it("gives every real tool a plain schema with a type on each field", () => {
  const tools = buildTools({} as any, {} as any, {} as any, []).map((t) => forGemini((t as any).input_schema));
  expect(tools).toHaveLength(4);
  expect(JSON.stringify(tools)).not.toMatch(/\$ref|\$defs|\$schema|anyOf/);
  for (const t of tools) for (const field of Object.values<any>(t.properties)) expect([field.type].flat().every((x: unknown) => typeof x === "string")).toBe(true);
  expect(tools[0].properties.budget_amount).toEqual({ type: ["number", "null"], description: "The upper end if a range is given." });
});

it("runs several tools from one turn and adds up the tokens", async () => {
  const usage = { total_input_tokens: 10, total_output_tokens: 2, total_thought_tokens: 3 };
  const sent = answer({ status: "requires_action", usage, steps: [call("a", "search", { kind: "land", max: null }), call("b", "search", { kind: null, max: 5 })] }, { ...done, usage });
  let total = [0, 0];
  await runGemini(env, "s", "hi", [tool], (i, o) => { total = [total[0]! + i, total[1]! + o]; });
  expect(ran).toEqual([{ kind: "land", max: null }, { kind: null, max: 5 }]);
  expect(sent[1].input.slice(-2).map((s: any) => s.call_id)).toEqual(["a", "b"]);
  expect(total).toEqual([20, 10]);
});

it("tells the model about bad arguments and unknown tools without running anything", async () => {
  const sent = answer({ status: "requires_action", steps: [call("a", "search", { kind: "castle", max: 1 }), call("b", "send_email", {})] }, done);
  await runGemini(env, "s", "hi", [tool], () => {});
  expect(ran).toEqual([]);
  expect(sent[1].input.slice(-2).map((s: any) => s.is_error)).toEqual([true, true]);
});

it("waits and tries again when Gemini is busy", async () => {
  vi.useFakeTimers();
  try {
    const statuses = [429, 503, 200];
    vi.stubGlobal("fetch", async () => Response.json(done, { status: statuses.shift()! }));
    const run = runGemini(env, "s", "hi", [tool], () => {});
    await vi.advanceTimersByTimeAsync(9_000);
    expect(statuses).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(25_000);
    await run;
    expect(statuses).toHaveLength(0);
  } finally { vi.useRealTimers(); }
});

it("fails clearly when Gemini refuses the key, stops early or never finishes", async () => {
  vi.stubGlobal("fetch", async () => new Response("API key not valid", { status: 400 }));
  await expect(runGemini(env, "s", "hi", [tool], () => {})).rejects.toThrow("Gemini answered 400: API key not valid");
  const daily = vi.fn(async () => new Response("limit: 20 requests per day", { status: 429 }));
  vi.stubGlobal("fetch", daily);
  await expect(runGemini(env, "s", "hi", [tool], () => {})).rejects.toThrow("per day");
  expect(daily).toHaveBeenCalledTimes(1); // no pointless retries
  answer({ status: "incomplete", steps: [] });
  await expect(runGemini(env, "s", "hi", [tool], () => {})).rejects.toThrow("stopped early: incomplete");
  answer(...Array.from({ length: 12 }, () => ({ status: "requires_action", steps: [call("a", "search", { kind: null, max: null })] })));
  await expect(runGemini(env, "s", "hi", [tool], () => {})).rejects.toThrow("too many steps");
});
