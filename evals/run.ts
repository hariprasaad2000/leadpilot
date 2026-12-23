/**
 * Sends each example through the running app and compares the result with the expected facts.
 * Uses your Gemini quota or Claude credit.   npm run eval   (with `npm run dev` running)
 *   npm run eval -- 2 4      runs only examples 2 and 4
 */
import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

process.loadEnvFile(".dev.vars");
const base = process.env.LEADPILOT_URL ?? "http://localhost:8787";
const only = process.argv.slice(2).map(Number);
const cases = (JSON.parse(readFileSync("evals/leads.json", "utf8")) as { lead: Record<string, string>; expect: Record<string, unknown> }[])
  .filter((_, i) => !only.length || only.includes(i + 1));

const login = await fetch(`${base}/api/login`, { method: "POST", body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }) });
const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";

async function run({ lead, expect }: (typeof cases)[number], index: number) {
  const body = JSON.stringify({ ...lead, external_id: `eval-${Date.now()}-${index}` });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", process.env.WEBHOOK_SECRET!).update(`${timestamp}.${body}`).digest("hex");
  const { id } = await (await fetch(`${base}/webhooks/lead`, { method: "POST", headers: { "x-timestamp": timestamp, "x-signature": signature }, body })).json() as { id: string };
  let result: any;
  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    result = await (await fetch(`${base}/api/leads/${id}`, { headers: { cookie } })).json();
    if (!["new", "processing"].includes(result.status)) break;
  }
  const actual = { ...result.qualification, tier: result.tier };
  const misses = Object.entries(expect).filter(([k, v]) => actual[k] !== v).map(([field, expected]) => ({ field, expected, got: actual[field] }));
  return { name: lead.name, status: result.status, checks: Object.keys(expect).length, misses, seconds: (result.run?.duration_ms ?? 0) / 1000, input_tokens: result.run?.input_tokens, output_tokens: result.run?.output_tokens, draft: result.draft };
}

const results = await Promise.all(cases.map(run));
const checks = results.reduce((n, r) => n + r.checks, 0), misses = results.reduce((n, r) => n + r.misses.length, 0);
console.table(results.map((r) => ({ lead: r.name, status: r.status, correct: `${r.checks - r.misses.length}/${r.checks}`, seconds: r.seconds.toFixed(1), tokens: `${r.input_tokens}/${r.output_tokens}` })));
console.log(`Facts correct: ${checks - misses}/${checks}`);
for (const r of results) for (const m of r.misses) console.log(`  ${r.name}: ${m.field} expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.got)}`);
mkdirSync("evals/results", { recursive: true });
writeFileSync(`evals/results/${new Date().toISOString().replaceAll(":", "-")}.json`, JSON.stringify(results, null, 2));
