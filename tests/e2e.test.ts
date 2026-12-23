/**
 * Runs the real Worker, D1 database, queue, OAuth server and MCP server locally.
 * Only the outside world is faked: a scripted stand-in answers as Claude, Bitrix24 and n8n.
 * AI=gemini runs the same tests with a stand-in for Gemini.
 * This proves the plumbing. The evals (npm run eval) measure the real model.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, expect, it } from "vitest";

const GEMINI = process.env.AI === "gemini";
const PORT = GEMINI ? 8797 : 8799, FAKE = PORT - 1 - (GEMINI ? 1 : 0), BASE = `http://localhost:${PORT}`;
const SECRET = "test-webhook-secret", PASSWORD = "test-password", SERVICE = "test-service-token";
const state = mkdtempSync(join(tmpdir(), "leadpilot-"));
let worker: ChildProcess, fake: Server, log = "";
const claude: any[] = [], gemini: any[] = [], bitrix: any[] = [], n8n: { headers: any; raw: string }[] = [];
const threads = new Map<string, { spam: boolean; turn: number }>();
let bitrixFailures = 1; // the first call fails, to prove the queue retries

const qualification = { is_spam: false, goal: "off_plan", budget_amount: 700000, budget_currency: "CAD", timeline: "now", purpose: "investment", funding_ready: true, timezone: "America/Toronto", language: "en", summary: "Funded investor in Toronto." };
const script = [
  ["save_qualification", qualification],
  ["search_projects", { kind: "off_plan", area: null, max_price_aed: 1855000, bedrooms: 2 }],
  ["find_call_times", { timezone: "America/Toronto" }],
  ["save_draft_reply", { language: "en", subject: "Your search", body: "Guaranteed 9% returns from AED 1!" }],
  ["save_draft_reply", { language: "en", subject: "Your Dubai search", body: "Marasi Pearl Residences starts from AED 1,650,000." }],
] as const;

beforeAll(async () => {
  fake = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const send = (data: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.url!.startsWith("/v1/messages")) {
      const body = JSON.parse(raw);
      claude.push(body);
      // The SDK uses message threads: follow-up requests carry only the new messages and the previous id.
      const previous = threads.get(body.thread?.previous_message_id);
      const spam = previous?.spam ?? JSON.stringify(body.messages).includes("backlinks"), turn = previous ? previous.turn + 1 : 0;
      threads.set(`msg_${claude.length}`, { spam, turn });
      const steps: readonly (readonly [string, unknown])[] = spam ? [["save_qualification", { ...qualification, is_spam: true }]] : script;
      const step = steps[turn];
      return send({
        id: `msg_${claude.length}`, type: "message", role: "assistant", model: body.model, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20 },
        stop_reason: step ? "tool_use" : "end_turn",
        content: step ? [{ type: "tool_use", id: `toolu_${claude.length}`, name: step[0], input: step[1] }] : [{ type: "text", text: "Done." }],
      });
    }
    if (req.url === "/v1beta/interactions") {
      const body = JSON.parse(raw), turn = body.input.filter((s: any) => s.type === "function_result").length;
      gemini.push(body);
      const spam = JSON.stringify(body.input[0]).includes("backlinks");
      const step = spam ? [["save_qualification", { ...qualification, is_spam: true }] as const][turn] : script[turn];
      return send({
        id: `i${gemini.length}`, status: step ? "requires_action" : "completed", usage: { total_input_tokens: 100, total_output_tokens: 15, total_thought_tokens: 5 },
        steps: [{ type: "thought", signature: `sig-${turn}` }, step ? { type: "function_call", id: `call-${turn}`, name: step[0], arguments: step[1] } : { type: "model_output", content: [{ type: "text", text: "Done." }] }],
      });
    }
    if (req.url === "/bitrix/crm.lead.add.json") {
      if (bitrixFailures-- > 0) return send({}, 503);
      bitrix.push(JSON.parse(raw));
      return send({ result: 42 });
    }
    n8n.push({ headers: req.headers, raw });
    send({ ok: true });
  }).listen(FAKE);

  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "leadpilot", "--local", "--persist-to", state], { stdio: "pipe", env: { ...process.env, CI: "1" } });
  const vars = {
    PUBLIC_URL: BASE, ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://localhost:${FAKE}`, WEBHOOK_SECRET: SECRET, ADMIN_PASSWORD: PASSWORD,
    SESSION_SECRET: "test-session-secret", MCP_SERVICE_TOKEN: SERVICE, BITRIX24_WEBHOOK_URL: `http://localhost:${FAKE}/bitrix/`, N8N_WEBHOOK_URL: `http://localhost:${FAKE}/n8n`,
    GEMINI_API_KEY: GEMINI ? "test-gemini" : "", GEMINI_BASE_URL: `http://localhost:${FAKE}`,
    GOOGLE_CLIENT_ID: "", // stays unconfigured, so it must be a dry run
  };
  worker = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--persist-to", state, "--test-scheduled", "--show-interactive-dev-session=false",
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { detached: true });
  worker.stdout!.on("data", (d) => (log += d)); worker.stderr!.on("data", (d) => (log += d));
  await until(async () => (await fetch(BASE).catch(() => null))?.ok, 40_000);
}, 60_000);

afterAll(() => {
  if (process.env.SHOW_LOG) console.log(log);
  try { process.kill(-worker.pid!); } catch {}
  fake.close();
  rmSync(state, { recursive: true, force: true });
});

async function until<T>(check: () => Promise<T>, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    const value = await check();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`Timed out.\n${log.slice(-3000)}`);
}

const lead = { external_id: "form-1", name: "Simran Gill", email: "simran@example.com", phone: "+1 416 555 0142", enquiry_type: "Buying", requirement: "700k CAD, off-plan." };
function webhook(data: object, secret = SECRET) {
  const body = JSON.stringify(data), t = String(Math.floor(Date.now() / 1000));
  return fetch(`${BASE}/webhooks/lead`, { method: "POST", body, headers: { "x-timestamp": t, "x-signature": createHmac("sha256", secret).update(`${t}.${body}`).digest("hex") } });
}
let cookie = "", leadId = "";
const json = { "content-type": "application/json" };
const get = async (path: string): Promise<any> => (await fetch(BASE + path, { headers: { cookie } })).json();

it("rejects unsigned, badly signed and invalid leads", async () => {
  expect((await fetch(`${BASE}/webhooks/lead`, { method: "POST", body: JSON.stringify(lead) })).status).toBe(401);
  expect((await webhook(lead, "wrong")).status).toBe(401);
  expect((await webhook({ ...lead, email: "nope" })).status).toBe(400);
});

it("keeps the dashboard private", async () => {
  expect((await fetch(`${BASE}/api/leads`)).status).toBe(401);
  expect((await fetch(`${BASE}/api/login`, { method: "POST", body: JSON.stringify({ password: "wrong" }) })).status).toBe(401);
  const res = await fetch(`${BASE}/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  expect(res.status).toBe(200);
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
});

it("accepts a lead once and qualifies it in the background", async () => {
  const first = await webhook(lead);
  expect(first.status).toBe(202);
  leadId = (await first.json() as any).id;
  const again = await webhook(lead);
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ id: leadId, duplicate: true });

  const done = await until(async () => { const l = await get(`/api/leads/${leadId}`); expect(l.status, JSON.stringify([l.error, l.run?.trace])).not.toBe("failed"); return l.status === "awaiting_approval" && l; });
  expect(done).toMatchObject({ score: 90, tier: "hot", draft: { body: "Marasi Pearl Residences starts from AED 1,650,000." } });
  expect(done.qualification.budget_aed).toBe(1_855_000);
  expect(done.call_slots.length).toBeGreaterThan(0);
  expect(done.run.trace.map((s: any) => s.tool)).toEqual(script.map(([name]) => name));
  expect(done.run.trace[3].output).toMatchObject({ saved: false }); // the bad draft was refused
  const [used, unused] = GEMINI ? [gemini, claude] : [claude, gemini];
  expect(used).toHaveLength(6); // one run only, despite the duplicate
  expect(unused).toHaveLength(0);
  expect(done.run.model).toBe(GEMINI ? "gemini-3.5-flash-lite" : "claude-opus-5-5");
  if (GEMINI) {
    expect(gemini[0]).toMatchObject({ model: "gemini-3.5-flash-lite", store: false });
    // The last request holds the whole conversation, with the model's thinking steps unchanged.
    expect(gemini[5].input.filter((s: any) => s.type === "thought").map((s: any) => s.signature)).toEqual(["sig-0", "sig-1", "sig-2", "sig-3", "sig-4"]);
    expect(gemini[5].input.at(-1)).toMatchObject({ type: "function_result", call_id: "call-4", is_error: false });
  } else expect(claude[0].fallbacks).toBe("default");
  expect(bitrix).toHaveLength(0); // nothing leaves before approval
  expect(n8n).toHaveLength(0);
});

it("sends an approved reply to each system once, retrying failures", async () => {
  const approve = (body: string) => fetch(`${BASE}/api/leads/${leadId}/decision`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ decision: "approved", subject: "Your Dubai search", body }) });
  expect((await approve("Edited by a person.")).status).toBe(200);
  expect((await approve("Second click.")).status).toBe(409);
  const done = await until(async () => {
    const l = await get(`/api/leads/${leadId}`);
    return l.deliveries.length === 3 && l.deliveries.every((d: any) => ["sent", "dry_run"].includes(d.status)) && l;
  }, 40_000);
  expect(Object.fromEntries(done.deliveries.map((d: any) => [d.target, d.status]))).toEqual({ bitrix24: "sent", n8n: "sent", google_calendar: "dry_run" });
  expect(bitrix).toHaveLength(1);
  expect(bitrix[0].fields).toMatchObject({ NAME: "Simran", LAST_NAME: "Gill", OPPORTUNITY: 1_855_000 });
  expect(n8n).toHaveLength(1);
  expect(JSON.parse(n8n[0]!.raw).data.reply.body).toBe("Edited by a person.");
  expect(n8n[0]!.headers["x-signature"]).toBe(createHmac("sha256", SECRET).update(`${n8n[0]!.headers["x-timestamp"]}.${n8n[0]!.raw}`).digest("hex"));
}, 50_000);

it("files spam without drafting a reply", async () => {
  const { id } = await (await webhook({ ...lead, external_id: "spam-1", requirement: "Buy 5000 backlinks" })).json() as any;
  const done = await until(async () => { const l = await get(`/api/leads/${id}`); return l.status === "spam" && l; });
  expect(done.draft).toBeNull();
});

async function mcp(token: string) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const { tools } = await client.listTools();
  const call = async (name: string, args = {}) => JSON.parse(((await client.callTool({ name, arguments: args })) as any).content[0].text);
  return { names: tools.map((t) => t.name), call };
}

it("lets an MCP client sign in with OAuth and read, but not write or approve", async () => {
  const challenge = await fetch(`${BASE}/mcp`, { method: "POST" });
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get("www-authenticate")).toContain("resource_metadata");

  const redirect_uri = "http://localhost:9999/callback";
  const { client_id } = await (await fetch(`${BASE}/oauth/register`, { method: "POST", headers: json, body: JSON.stringify({ client_name: "<b>Test</b>", redirect_uris: [redirect_uri], token_endpoint_auth_method: "none" }) })).json() as any;
  const code_verifier = randomBytes(32).toString("base64url");
  const url = `${BASE}/authorize?${new URLSearchParams({ client_id, redirect_uri, response_type: "code", state: "xyz", scope: "leads:read leads:write", code_challenge_method: "S256", code_challenge: createHash("sha256").update(code_verifier).digest("base64url") })}`;
  const open = async () => {
    const res = await fetch(url), html = await res.text();
    return { html, handle: html.match(/name="handle" value="([^"]+)"/)![1]!, jar: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") };
  };
  const submit = (p: { handle: string; jar: string }, password: string) => fetch(url, {
    method: "POST", redirect: "manual", headers: { cookie: p.jar, origin: BASE },
    body: new URLSearchParams({ handle: p.handle, decision: "approve", scope: "leads:read", password }), // write access left unticked
  });

  const consent = await open();
  expect(consent.html).not.toContain("<b>Test</b>"); // client names are escaped
  expect((await submit(consent, "wrong")).status).toBe(401);
  const allowed = await submit(await open(), PASSWORD);
  expect(allowed.status).toBe(302);
  const back = new URL(allowed.headers.get("location")!);
  expect(back.searchParams.get("state")).toBe("xyz");

  const token = await (await fetch(`${BASE}/oauth/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code")!, client_id, redirect_uri, code_verifier }) })).json() as any;
  const { names, call } = await mcp(token.access_token);
  expect(names).toEqual(["pipeline_summary", "search_leads", "get_lead", "search_projects", "find_call_times"]);
  expect((await call("search_leads", { tier: "hot" }))[0].name).toBe("Simran Gill");
});

it("accepts the service token, and saves notes with it", async () => {
  await expect(mcp("wrong-token")).rejects.toThrow();
  const { names, call } = await mcp(SERVICE);
  expect(names).toContain("add_note");
  expect(await call("add_note", { lead_id: leadId, text: "Prefers WhatsApp" })).toEqual({ saved: true });
  expect((await get(`/api/leads/${leadId}`)).notes[0]).toMatchObject({ text: "Prefers WhatsApp", author: "ops-agent via MCP" });
});
