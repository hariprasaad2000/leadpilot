/** Sends an approved lead to the outside systems. Unconfigured systems are recorded as a dry run. */
import { leadDetail, setDelivery } from "../db.ts";
import type { CallSlot } from "../domain/schedule.ts";
import type { Env, Target } from "../env.ts";
import { hmac } from "../security.ts";
import { googleAccessToken } from "./google.ts";

type Detail = NonNullable<Awaited<ReturnType<typeof leadDetail>>>;
/** Returns a short result, or null when the system is not configured. */
type Sender = (env: Env, lead: Detail) => Promise<string | null>;

async function post(url: string, body: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res;
}

const bitrix24: Sender = async (env, lead) => {
  if (!env.BITRIX24_WEBHOOK_URL) return null;
  const [first, ...rest] = lead.name.split(" ");
  const res = await post(`${env.BITRIX24_WEBHOOK_URL.replace(/\/$/, "")}/crm.lead.add.json`, JSON.stringify({
    fields: {
      TITLE: `[${lead.tier}] ${lead.name}: ${lead.enquiry_type}`,
      NAME: first, LAST_NAME: rest.join(" "),
      PHONE: [{ VALUE: lead.phone, VALUE_TYPE: "WORK" }],
      EMAIL: [{ VALUE: lead.email, VALUE_TYPE: "WORK" }],
      OPPORTUNITY: lead.qualification?.budget_aed ?? undefined, CURRENCY_ID: "AED",
      COMMENTS: `${lead.qualification?.summary ?? ""}\nScore: ${lead.score}`,
    },
  }));
  const data = await res.json<{ result?: number; error_description?: string }>();
  if (!data.result) throw new Error(`Bitrix24: ${data.error_description ?? "no lead id returned"}`);
  return `Bitrix24 lead ${data.result}`;
};

/** n8n receives the approved reply and does the sending (Gmail, WhatsApp, Sheets...). Signed like our own webhook. */
export async function notifyN8n(env: Env, event: string, data: unknown): Promise<boolean> {
  if (!env.N8N_WEBHOOK_URL) return false;
  const body = JSON.stringify({ event, data });
  const timestamp = String(Math.floor(Date.now() / 1000));
  await post(env.N8N_WEBHOOK_URL, body, { "x-timestamp": timestamp, "x-signature": await hmac(env.WEBHOOK_SECRET, `${timestamp}.${body}`) });
  return true;
}

const n8n: Sender = async (env, lead) => {
  const sent = await notifyN8n(env, "lead.approved", {
    id: lead.id, name: lead.name, email: lead.email, phone: lead.phone, tier: lead.tier, score: lead.score, reply: lead.draft, call_slots: lead.call_slots,
  });
  return sent ? "Reply handed to n8n" : null;
};

const google_calendar: Sender = async (env, lead) => {
  const token = await googleAccessToken(env);
  if (!token) return null;
  const slot = (lead.call_slots as CallSlot[])[0];
  if (!slot) return "No call time to book";
  const end = new Date(new Date(slot.startsAt).getTime() + 30 * 60_000).toISOString();
  await post("https://www.googleapis.com/calendar/v3/calendars/primary/events", JSON.stringify({
    summary: `Hold: call ${lead.name} (${lead.tier})`,
    description: `${lead.phone}\nClient's local time: ${slot.client}\n\n${lead.qualification?.summary ?? ""}`,
    start: { dateTime: slot.startsAt }, end: { dateTime: end },
  }), { authorization: `Bearer ${token}` });
  return `Call held for ${slot.dubai} (Dubai)`;
};

const senders: Record<Target, Sender> = { bitrix24, n8n, google_calendar };

export async function deliver(env: Env, leadId: string, target: Target): Promise<void> {
  const done = await env.DB.prepare("SELECT status FROM deliveries WHERE lead_id=? AND target=?").bind(leadId, target).first<{ status: string }>();
  if (done?.status === "sent" || done?.status === "dry_run") return;
  const lead = await leadDetail(env, leadId);
  if (lead?.status !== "approved") return; // nothing leaves the system without a person's approval
  await setDelivery(env, leadId, target, "sending");
  try {
    const result = await senders[target](env, lead);
    await setDelivery(env, leadId, target, result === null ? "dry_run" : "sent", result ?? "Not configured, nothing was sent");
  } catch (error) {
    await setDelivery(env, leadId, target, "failed", String(error).slice(0, 300));
    throw error; // retried by the queue
  }
}
