/** Webhook, dashboard API and OAuth pages. */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { createLead, decide, getLead, leadDetail, pipelineSummary, searchLeads } from "./db.ts";
import { TARGETS, type Env } from "./env.ts";
import { googleAuthUrl, googleCallback } from "./integrations/google.ts";
import { createSession, safeEqual, validSession, verifyWebhook } from "./security.ts";

type App = { Bindings: Env };
const COOKIE = "leadpilot_session";

// The same five fields a brokerage contact form asks for.
const LeadSchema = z.object({
  external_id: z.string().min(1).max(200).optional(),
  name: z.string().trim().min(1).max(200),
  email: z.email().max(200),
  phone: z.string().trim().min(5).max(40),
  enquiry_type: z.string().trim().min(1).max(100),
  requirement: z.string().trim().min(1).max(4000),
});

async function acceptLead(c: Context<App>, body: unknown) {
  const parsed = LeadSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid lead", details: z.flattenError(parsed.error).fieldErrors }, 400);
  const { id, created } = await createLead(c.env, parsed.data);
  // Answer straight away; the agent runs in the background from the queue.
  // Also re-queue an untouched duplicate, in case the first attempt died between saving and queueing.
  if (created || (await getLead(c.env, id))?.status === "new") await c.env.JOBS.send({ type: "qualify", leadId: id });
  return c.json({ id, duplicate: !created }, created ? 202 : 200);
}

const signedIn = (c: Context<App>) => validSession(c.env.SESSION_SECRET, getCookie(c, COOKIE));
const parseJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return null; } };

export const app = new Hono<App>();
app.use("*", bodyLimit({ maxSize: 64 * 1024 }));
app.onError((error, c) => { console.error(error); return c.json({ error: "Something went wrong" }, 500); });

app.post("/webhooks/lead", async (c) => {
  const raw = await c.req.text(); // the signature covers the exact bytes, so check it before parsing
  if (!(await verifyWebhook(c.env.WEBHOOK_SECRET, raw, c.req.header("x-timestamp"), c.req.header("x-signature")))) return c.json({ error: "Invalid signature" }, 401);
  return acceptLead(c, parseJson(raw));
});

async function login(c: Context<App>, password: string): Promise<boolean> {
  if (!c.env.ADMIN_PASSWORD || !(await safeEqual(password, c.env.ADMIN_PASSWORD))) return false;
  setCookie(c, COOKIE, await createSession(c.env.SESSION_SECRET), {
    httpOnly: true, sameSite: "Lax", secure: new URL(c.req.url).protocol === "https:", path: "/", maxAge: 12 * 3600,
  });
  return true;
}

// ---- dashboard API
app.post("/api/login", async (c) => {
  const body = parseJson(await c.req.text()) as { password?: unknown } | null;
  return (await login(c, String(body?.password ?? ""))) ? c.json({ ok: true }) : c.json({ error: "Wrong password" }, 401);
});

app.use("/api/*", async (c, next) => {
  if (!(await signedIn(c))) return c.json({ error: "Sign in first" }, 401);
  // Other sites cannot send JSON here without a CORS preflight, which we never allow.
  if (c.req.method !== "GET" && !c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "Send JSON" }, 415);
  await next();
});

app.get("/api/leads", async (c) => c.json({ leads: await searchLeads(c.env, {}), summary: await pipelineSummary(c.env) }));
app.get("/api/leads/:id", async (c) => {
  const lead = await leadDetail(c.env, c.req.param("id"));
  return lead ? c.json(lead) : c.json({ error: "Not found" }, 404);
});
app.post("/api/leads", async (c) => acceptLead(c, parseJson(await c.req.text())));

app.post("/api/leads/:id/decision", async (c) => {
  const body = z.object({
    decision: z.enum(["approved", "rejected"]), subject: z.string().min(1).max(300), body: z.string().min(1).max(5000),
  }).safeParse(parseJson(await c.req.text()));
  if (!body.success) return c.json({ error: "Invalid decision" }, 400);
  const id = c.req.param("id");
  const before = await leadDetail(c.env, id);
  if (!before) return c.json({ error: "Not found" }, 404);
  const { decision, subject, body: text } = body.data;
  const edited = before.draft?.subject !== subject || before.draft?.body !== text;
  if (!(await decide(c.env, id, decision, edited ? { subject, body: text } : undefined))) return c.json({ error: "This lead is not waiting for approval" }, 409);
  if (decision === "approved") await c.env.JOBS.sendBatch(TARGETS.map((target) => ({ body: { type: "deliver", leadId: id, target } })));
  return c.json({ ok: true });
});

app.post("/api/leads/:id/retry", async (c) => {
  if ((await getLead(c.env, c.req.param("id")))?.status !== "failed") return c.json({ error: "Only failed leads can be retried" }, 409);
  await c.env.JOBS.send({ type: "qualify", leadId: c.req.param("id") });
  return c.json({ ok: true });
});

// ---- Google Calendar connection (this app is the OAuth client)
app.get("/oauth/google/start", async (c) => {
  if (!(await signedIn(c))) return c.redirect("/");
  const url = await googleAuthUrl(c.env);
  return url ? c.redirect(url) : c.text("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET first.", 400);
});
app.get("/oauth/google/callback", async (c) => {
  if (!(await signedIn(c))) return c.redirect("/");
  try { await googleCallback(c.env, c.req.query("code") ?? "", c.req.query("state") ?? ""); }
  catch (error) { return c.text(error instanceof Error ? error.message : "Google sign-in failed", 400); }
  return c.redirect("/?google=connected");
});

// ---- Consent page for MCP clients (this app is the OAuth server)
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const SCOPE_TEXT: Record<string, string> = { "leads:read": "Read leads, drafts and inventory", "leads:write": "Add internal notes to leads" };

const page = (title: string, body: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(title)}</title><link rel="stylesheet" href="/style.css"><main class="auth"><h1>${esc(title)}</h1>${body}</main></html>`;

const consentPage = (d: ConsentDescription, handle: string, needPassword: boolean, error = "") => page(`Allow ${d.clientName} to use LeadPilot?`, `
<p>${d.clientDomain ? `Published by <strong>${esc(d.clientDomain)}</strong>.` : "This app registered itself, so its name is not verified."}
Access will be sent to <strong>${esc(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? "<p>That is an app on your own computer. Continue only if you just started connecting it.</p>" : ""}
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}
<form method="post"><input type="hidden" name="handle" value="${esc(handle)}">
${d.scope.map((s) => `<label class="check"><input type="checkbox" name="scope" value="${esc(s)}" checked> ${esc(SCOPE_TEXT[s] ?? s)}</label>`).join("")}
${needPassword ? '<label>Dashboard password<input type="password" name="password" autocomplete="current-password"></label>' : ""}
<div class="row"><button name="decision" value="approve">Allow</button><button class="quiet" name="decision" value="deny">Deny</button></div></form>`);

async function showConsent(c: Context<App>, error = "", status: 200 | 401 = 200) {
  const oauth = c.env.OAUTH_PROVIDER;
  // On a failed password the form posts back to the same URL, which still holds the original request.
  const request = await oauth.parseAuthRequest(new Request(c.req.url));
  const details = await oauth.describeConsent(request);
  const consent = await oauth.beginConsent(request);
  consent.headers.set("content-type", "text/html; charset=utf-8");
  return new Response(consentPage(details, consent.handle, !(await signedIn(c)), error), { status, headers: consent.headers });
}

app.get("/authorize", async (c) => {
  try { return await showConsent(c); } catch { return c.html(page("This sign-in link is not valid", "<p>Start again from the app you are connecting.</p>"), 400); }
});

app.post("/authorize", async (c) => {
  const oauth = c.env.OAUTH_PROVIDER;
  const form = await c.req.formData();
  const handle = String(form.get("handle") ?? "");
  try {
    if (form.get("decision") !== "approve") return new Response(null, { status: 302, headers: (await oauth.denyConsent(c.req.raw, handle)).headers });
    if (!(await signedIn(c)) && !(await login(c, String(form.get("password") ?? "")))) return await showConsent(c, "Wrong password", 401);
    const approved = await oauth.approveConsent(c.req.raw, handle, { scope: form.getAll("scope").map(String) });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, userId: "admin", metadata: {}, scope: approved.request.scope,
      props: { user: "admin", scope: approved.request.scope },
    });
    approved.headers.set("location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    console.error(error);
    return c.html(page("This sign-in could not be completed", "<p>Start again from the app you are connecting.</p>"), 400);
  }
});

app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));
