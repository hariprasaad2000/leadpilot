const $ = (id) => document.getElementById(id);
const STATUS = { new: "Queued", processing: "Agent working", awaiting_approval: "Needs approval", approved: "Approved", rejected: "Rejected", spam: "Spam", failed: "Failed" };
const TARGET = { bitrix24: "Bitrix24", n8n: "n8n", google_calendar: "Google Calendar" };
const DELIVERY = { sending: "sending", sent: "sent", dry_run: "dry run", failed: "failed" };
let selected = null, shown = "";

// /?example shows one saved lead without signing in. It never calls the API, so visitors cannot reach real leads.
const EXAMPLE = new URLSearchParams(location.search).has("example");
let saved;
async function exampleApi(path, body) {
  saved ??= await (await fetch("/example.json")).json();
  if (body) {
    const status = body.decision;
    saved.lead.status = saved.list.leads[0].status = saved.list.summary.by_status[0].status = status;
    saved.lead.draft = { ...saved.lead.draft, subject: body.subject, body: body.body };
    if (status === "approved") saved.lead.deliveries = Object.keys(TARGET).map((target) => ({ target, status: "dry_run", detail: "Example only, nothing was sent" }));
  }
  return structuredClone(path === "/leads" ? saved.list : saved.lead);
}

/** Builds elements with textContent only. Lead text is typed by strangers, so it must never become HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c != null));
  return node;
}

async function api(path, body) {
  if (EXAMPLE) return exampleApi(path, body);
  const res = await fetch(`/api${path}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await res.json();
  if (res.status === 401 && path !== "/login") { showLogin(); throw new Error("Sign in first"); }
  if (!res.ok) throw new Error(data.details ? Object.entries(data.details).map(([k, v]) => `${k}: ${v}`).join(". ") : data.error);
  return data;
}

function showLogin() { $("app").hidden = true; $("login").hidden = false; }

async function refresh() {
  const { leads, summary } = await api("/leads");
  $("login").hidden = true; $("app").hidden = false;
  const count = (s) => summary.by_status.find((r) => r.status === s)?.count ?? 0;
  $("summary").textContent = `${count("awaiting_approval")} waiting for approval, ${leads.length} leads in total`;
  if (!leads.some((l) => l.id === selected)) selected = (leads.find((l) => l.status === "awaiting_approval") ?? leads[0])?.id ?? null;
  $("leads").replaceChildren(...leads.map((l) => {
    const b = el("button", { onclick: () => { selected = l.id; shown = ""; refresh(); } },
      el("span", { className: "name", textContent: l.name }),
      el("span", { className: `score ${l.tier ?? ""}`, textContent: l.score ?? "" }),
      el("span", { className: "muted", textContent: l.enquiry_type }),
      el("span", { className: "muted", textContent: STATUS[l.status] }));
    b.setAttribute("aria-current", String(l.id === selected));
    return el("li", {}, b);
  }));
  if (selected) await showLead(selected);
  else $("detail").replaceChildren(el("h2", { textContent: "No enquiries yet" }), el("p", { className: "muted", textContent: "Add a test enquiry, or send one to the webhook." }));
}

const fact = (name, value) => el("div", {}, el("dt", { textContent: name }), el("dd", { textContent: value ?? "Not given" }));
const words = (s) => (s ?? "unknown").replaceAll("_", " ");
const money = (n, c) => n == null ? null : `${c} ${Number(n).toLocaleString("en")}`;

function hourIn(tz, date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date).map((x) => [x.type, x.value]));
  return Number(p.hour) + p.minute / 60;
}

/** One 24-hour Dubai day. Shaded: hours when each side can talk. Line: the first suggested call. */
function clock(slot, tz) {
  const at = new Date(slot.startsAt), dubai = hourIn("Asia/Dubai", at), shift = hourIn(tz, at) - dubai;
  const track = (from, to) => {
    const t = el("div", { className: "track" });
    for (const day of [-24, 0, 24]) {
      const a = Math.max(0, from + day), b = Math.min(24, to + day);
      if (b > a) t.append(el("i", { style: `left:${a / .24}%;width:${(b - a) / .24}%` }));
    }
    t.append(el("b", { style: `left:${dubai / .24}%` }));
    return t;
  };
  const box = el("div", { className: "clock" }, "Office", track(10, 18), "Client", track(8 - shift, 21 - shift));
  box.setAttribute("role", "img");
  box.setAttribute("aria-label", `Office hours and the client's waking hours across one Dubai day. First call: ${slot.dubai} Dubai.`);
  return box;
}

async function showLead(id) {
  const lead = await api(`/leads/${id}`);
  const key = JSON.stringify([lead.id, lead.status, lead.deliveries, lead.run?.id, lead.notes]);
  if (key === shown || id !== selected) return; // keep edits in progress when nothing changed
  shown = key;
  const q = lead.qualification, parts = [];

  parts.push(el("section", {}, el("h2", { textContent: lead.name }),
    el("p", { className: "muted", textContent: `${STATUS[lead.status]}. ${lead.phone}, ${lead.email}` }),
    el("blockquote", { textContent: lead.requirement })));

  if (lead.status === "failed") parts.push(el("section", {}, el("p", { className: "error", textContent: lead.error }),
    el("div", {}, el("button", { textContent: "Try again", onclick: async (e) => { e.target.disabled = true; await api(`/leads/${id}/retry`, {}); } }))));

  if (q) parts.push(el("section", {},
    el("h3", { textContent: q.is_spam ? "Marked as spam" : `Score ${lead.score}, ${lead.tier}` }), el("p", { textContent: q.summary }),
    el("dl", {}, fact("Goal", words(q.goal)), fact("Budget", money(q.budget_amount, q.budget_currency ?? "AED")), fact("Budget in AED", money(q.budget_aed, "AED")),
      fact("Timeline", words(q.timeline)), fact("Funds ready", q.funding_ready ? "Yes" : "Not stated"), fact("Time zone", q.timezone)),
    el("details", {}, el("summary", { textContent: "How the score was calculated" }), el("ul", { className: "plain" }, q.score_reasons.map((r) => el("li", { textContent: r }))))));

  if (lead.call_slots.length) parts.push(el("section", {}, el("h3", { textContent: "Suggested call times" }),
    q?.timezone ? clock(lead.call_slots[0], q.timezone) : null,
    lead.call_slots[0].outsideOfficeHours ? el("p", { className: "warm", textContent: "Office hours never overlap with this client's day, so these are early or late calls." }) : null,
    el("ul", { className: "slots" }, lead.call_slots.map((s) => el("li", { textContent: `${s.dubai} Dubai, ${s.client} for the client` })))));

  if (lead.draft) {
    const open = lead.status === "awaiting_approval";
    const subject = el("input", { value: lead.draft.subject, readOnly: !open }), body = el("textarea", { value: lead.draft.body, rows: 12, readOnly: !open });
    const error = el("p", { className: "error" });
    error.setAttribute("role", "alert");
    const act = (decision) => async () => {
      try { await api(`/leads/${id}/decision`, { decision, subject: subject.value, body: body.value }); shown = ""; await refresh(); }
      catch (e) { error.textContent = e.message; }
    };
    parts.push(el("section", {}, el("h3", { textContent: open ? "Draft reply" : "Reply" }), el("label", {}, "Subject", subject), el("label", {}, "Message", body), error,
      open ? el("div", { className: "row" }, el("button", { textContent: "Approve", onclick: act("approved") }), el("button", { className: "quiet", textContent: "Reject", onclick: act("rejected") })) : null));
  }

  if (lead.deliveries.length) parts.push(el("section", {}, el("h3", { textContent: "Sent to" }),
    el("dl", {}, lead.deliveries.map((d) => fact(TARGET[d.target], `${DELIVERY[d.status]}. ${d.detail}`)))));
  if (lead.notes.length) parts.push(el("section", {}, el("h3", { textContent: "Notes" }), lead.notes.map((n) => el("p", { textContent: `${n.text} (${n.author})` }))));
  if (lead.run) parts.push(el("details", {}, el("summary", { textContent: `What the agent did: ${lead.run.trace.length} tool calls in ${(lead.run.duration_ms / 1000).toFixed(1)} s` }),
    lead.run.trace.map((s) => el("pre", { textContent: `${s.tool}\n${JSON.stringify(s.input, null, 2)}\n\nResult\n${JSON.stringify(s.output, null, 2)}` }))));
  $("detail").replaceChildren(...parts);
}

$("login-form").onsubmit = async (e) => {
  e.preventDefault();
  try { await api("/login", { password: new FormData(e.target).get("password") }); $("login-error").textContent = ""; await refresh(); }
  catch (error) { $("login-error").textContent = error.message; }
};
$("new-lead").onclick = () => $("lead-dialog").showModal();
$("lead-cancel").onclick = () => $("lead-dialog").close();
$("lead-form").onsubmit = async (e) => {
  e.preventDefault();
  try { selected = (await api("/leads", Object.fromEntries(new FormData(e.target)))).id; shown = ""; $("lead-dialog").close(); await refresh(); }
  catch (error) { $("lead-error").textContent = error.message; }
};

$("notice").hidden = !EXAMPLE;
$("new-lead").hidden = EXAMPLE;
refresh().catch(() => {});
setInterval(() => { if (!$("app").hidden && !document.hidden) refresh().catch(() => {}); }, 3000);
