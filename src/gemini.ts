/**
 * The same agent loop as the Claude version, written by hand for Gemini.
 * Ask the model, run the tools it picks, send back the results, repeat until it stops.
 */
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import type { Env } from "./env.ts";

type Step = { type: string; id?: string; name?: string; arguments?: unknown; [key: string]: unknown };
interface Reply { status: string; steps?: Step[]; usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number } }

/** Gemini wants an optional value as type ["string", "null"]. Zod writes anyOf [string, null], and may move parts into $defs. */
export function forGemini(schema: any, defs = schema.$defs ?? {}): any {
  if (Array.isArray(schema)) return schema.map((s) => forGemini(s, defs));
  if (!schema || typeof schema !== "object") return schema;
  const { $schema: _, $defs: __, $ref, ...own } = schema;
  if ($ref) return { ...forGemini(defs[$ref.replace("#/$defs/", "")], defs), ...forGemini(own, defs) };
  const { anyOf, ...rest } = own;
  if (anyOf?.length === 2 && anyOf[1].type === "null") {
    const value = forGemini(anyOf[0], defs);
    return { ...value, ...rest, type: [value.type, "null"], ...(value.enum && { enum: [...value.enum, null] }) };
  }
  return Object.fromEntries(Object.entries(own).map(([k, v]) => [k, forGemini(v, defs)]));
}

/** The free tier allows few requests a minute, so wait and try again when Google says it is busy. */
async function ask(env: Env, body: string): Promise<Reply> {
  for (const wait of [10, 20, 40, 0]) {
    const res = await fetch(`${env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com"}/v1beta/interactions`, {
      method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY! }, body, signal: AbortSignal.timeout(120_000),
    });
    if (res.ok) return res.json();
    const error = (await res.text()).slice(0, 300);
    // Waiting helps with a limit per minute, but not with one per day.
    if (!wait || ![429, 503].includes(res.status) || error.includes("per day")) throw new Error(`Gemini answered ${res.status}: ${error}`);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
  throw new Error("unreachable");
}

/** Bad arguments go back to the model as an error, so it can correct itself. Database errors still stop the run. */
async function runTool(tools: BetaRunnableTool<any>[], call: Step) {
  const tool = tools.find((t) => "name" in t && t.name === call.name);
  if (!tool) return { text: `Unknown tool: ${call.name}`, is_error: true };
  let input: unknown;
  try { input = tool.parse(call.arguments ?? {}); } catch (error) { return { text: `Invalid arguments: ${String(error)}`, is_error: true }; }
  return { text: String(await tool.run(input)), is_error: false };
}

export async function runGemini(env: Env, system: string, message: string, tools: BetaRunnableTool<any>[], count: (input: number, output: number) => void) {
  const history: Step[] = [{ type: "user_input", content: [{ type: "text", text: message }] }];
  const declarations = tools.map((t) => {
    const { name, description, input_schema } = t as unknown as { name: string; description: string; input_schema: Record<string, unknown> };
    return { type: "function", name, description, parameters: forGemini(input_schema) };
  });

  for (let turn = 0; turn < 12; turn++) {
    // store: false asks Google not to save the conversation for later, so each request carries the full history.
    const reply = await ask(env, JSON.stringify({
      model: env.GEMINI_MODEL, store: false, system_instruction: system, input: history, tools: declarations,
      generation_config: { thinking_level: env.EFFORT, max_output_tokens: 16000 },
    }));
    count(reply.usage?.total_input_tokens ?? 0, (reply.usage?.total_output_tokens ?? 0) + (reply.usage?.total_thought_tokens ?? 0));

    const steps = reply.steps ?? [], calls = steps.filter((s) => s.type === "function_call");
    if (!calls.length) {
      if (reply.status !== "completed") throw new Error(`Gemini stopped early: ${reply.status}`);
      return;
    }
    history.push(...steps); // sent back unchanged, including the model's thinking steps
    for (const call of calls) {
      const { text, is_error } = await runTool(tools, call);
      history.push({ type: "function_result", name: call.name, call_id: call.id, is_error, result: [{ type: "text", text }] });
    }
  }
  throw new Error("The agent used too many steps.");
}
