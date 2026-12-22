import type { Env, Target } from "./env.ts";

export interface LeadInput { external_id?: string; name: string; email: string; phone: string; enquiry_type: string; requirement: string }
export interface Lead extends Required<LeadInput> {
  id: string; status: string; score: number | null; tier: string | null; qualification: string | null;
  call_slots: string | null; error: string | null; created_at: string;
}
export interface Project {
  id: string; name: string; area: string; kind: string; bedrooms_min: number | null; bedrooms_max: number | null;
  price_from_aed: number; payment_plan: string | null; handover: string | null; description: string;
}

const now = () => new Date().toISOString();

/** Returns created=false when this external_id was already received, so senders can retry safely. */
export async function createLead(env: Env, input: LeadInput): Promise<{ id: string; created: boolean }> {
  const id = crypto.randomUUID();
  const externalId = input.external_id ?? id;
  const res = await env.DB.prepare(
    `INSERT INTO leads (id, external_id, name, email, phone, enquiry_type, requirement, created_at)
     VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (external_id) DO NOTHING`,
  ).bind(id, externalId, input.name, input.email, input.phone, input.enquiry_type, input.requirement, now()).run();
  if (res.meta.changes) return { id, created: true };
  const existing = await env.DB.prepare("SELECT id FROM leads WHERE external_id = ?").bind(externalId).first<{ id: string }>();
  return { id: existing!.id, created: false };
}

export const getLead = (env: Env, id: string) => env.DB.prepare("SELECT * FROM leads WHERE id = ?").bind(id).first<Lead>();

/** Queues can deliver a message twice. Only one worker wins this update; a crashed run frees up after 10 minutes. */
export async function claimLead(env: Env, id: string): Promise<boolean> {
  const stale = new Date(Date.now() - 600_000).toISOString();
  const res = await env.DB.prepare(
    "UPDATE leads SET status='processing', claimed_at=?, error=NULL WHERE id=? AND (status IN ('new','failed') OR (status='processing' AND claimed_at < ?))",
  ).bind(now(), id, stale).run();
  return res.meta.changes === 1;
}

export async function searchLeads(env: Env, f: { status?: string; tier?: string; text?: string; limit?: number }) {
  const where: string[] = [], args: unknown[] = [];
  if (f.status) { where.push("status = ?"); args.push(f.status); }
  if (f.tier) { where.push("tier = ?"); args.push(f.tier); }
  if (f.text) { where.push("(instr(lower(name), lower(?)) OR instr(lower(requirement), lower(?)))"); args.push(f.text, f.text); }
  const { results } = await env.DB.prepare(
    `SELECT * FROM leads ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY score DESC, created_at DESC LIMIT ?`,
  ).bind(...args, Math.min(f.limit ?? 50, 100)).all<Lead>();
  return results;
}

export async function leadDetail(env: Env, id: string) {
  const lead = await getLead(env, id);
  if (!lead) return null;
  const [draft, runs, deliveries, notes] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM drafts WHERE lead_id=?").bind(id),
    env.DB.prepare("SELECT * FROM agent_runs WHERE lead_id=? ORDER BY id DESC LIMIT 1").bind(id),
    env.DB.prepare("SELECT target, status, detail, updated_at FROM deliveries WHERE lead_id=?").bind(id),
    env.DB.prepare("SELECT author, text, created_at FROM notes WHERE lead_id=? ORDER BY id").bind(id),
  ]);
  const run = runs!.results[0] as Record<string, unknown> | undefined;
  return {
    ...lead,
    qualification: lead.qualification ? JSON.parse(lead.qualification) : null,
    call_slots: lead.call_slots ? JSON.parse(lead.call_slots) : [],
    draft: (draft!.results[0] ?? null) as { language: string; subject: string; body: string; edited: number } | null,
    run: run ? { ...run, trace: JSON.parse(String(run.trace)) } : null,
    deliveries: deliveries!.results,
    notes: notes!.results,
  };
}

export async function pipelineSummary(env: Env) {
  const [byStatus, byTier, usage] = await env.DB.batch([
    env.DB.prepare("SELECT status, COUNT(*) AS count FROM leads GROUP BY status"),
    env.DB.prepare("SELECT tier, COUNT(*) AS count FROM leads WHERE tier IS NOT NULL AND status != 'spam' GROUP BY tier"),
    env.DB.prepare("SELECT COUNT(*) AS runs, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens FROM agent_runs"),
  ]);
  return { by_status: byStatus!.results, by_tier: byTier!.results, agent_usage: usage!.results[0] };
}

export async function findProjects(env: Env, f: { kind?: string | null; area?: string | null; max_price_aed?: number | null; bedrooms?: number | null }) {
  const where: string[] = [], args: unknown[] = [];
  if (f.kind) { where.push("kind = ?"); args.push(f.kind); }
  if (f.area) { where.push("instr(lower(area), lower(?))"); args.push(f.area); }
  if (f.max_price_aed != null) { where.push("price_from_aed <= ?"); args.push(f.max_price_aed); }
  if (f.bedrooms != null) { where.push("? BETWEEN bedrooms_min AND bedrooms_max"); args.push(f.bedrooms); }
  const { results } = await env.DB.prepare(
    `SELECT * FROM projects ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY price_from_aed DESC LIMIT 5`,
  ).bind(...args).all<Project>();
  return results;
}

export const addNote = (env: Env, leadId: string, author: string, text: string) =>
  env.DB.prepare("INSERT INTO notes (lead_id, author, text, created_at) VALUES (?,?,?,?)").bind(leadId, author, text, now()).run();

/** Approve or reject once. A second click finds no lead in 'awaiting_approval' and changes nothing. */
export async function decide(env: Env, id: string, decision: "approved" | "rejected", edit?: { subject: string; body: string }): Promise<boolean> {
  const res = await env.DB.prepare("UPDATE leads SET status=? WHERE id=? AND status='awaiting_approval'").bind(decision, id).run();
  if (res.meta.changes !== 1) return false;
  if (edit) await env.DB.prepare("UPDATE drafts SET subject=?, body=?, edited=1 WHERE lead_id=?").bind(edit.subject, edit.body, id).run();
  await env.DB.prepare("UPDATE drafts SET decided_at=? WHERE lead_id=?").bind(now(), id).run();
  return true;
}

export const setDelivery = (env: Env, leadId: string, target: Target, status: string, detail = "") =>
  env.DB.prepare(
    `INSERT INTO deliveries VALUES (?,?,?,?,?) ON CONFLICT (lead_id, target)
     DO UPDATE SET status=excluded.status, detail=excluded.detail, updated_at=excluded.updated_at`,
  ).bind(leadId, target, status, detail, now()).run();
