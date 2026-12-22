// Sends a signed enquiry to the webhook, the way a website form would.
//   npm run demo                 sends the first example
//   npm run demo -- 3            sends example 3 from evals/leads.json
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
process.loadEnvFile(".dev.vars");
const examples = JSON.parse(readFileSync("evals/leads.json", "utf8"));
const { lead } = examples[Number(process.argv[2] ?? 1) - 1] ?? examples[0];
const body = JSON.stringify({ ...lead, external_id: `demo-${Date.now()}` });
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = createHmac("sha256", process.env.WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest("hex");
const res = await fetch(`${process.env.LEADPILOT_URL ?? "http://localhost:8787"}/webhooks/lead`, {
  method: "POST", headers: { "content-type": "application/json", "x-timestamp": timestamp, "x-signature": signature }, body,
});
console.log(res.status, await res.json());
