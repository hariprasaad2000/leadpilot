# LeadPilot

**An AI agent that qualifies property enquiries the moment they arrive, even when the office is asleep.** Built on Cloudflare Workers with the Claude SDK, optional Gemini support and a remote MCP server.

**[See an example](https://leadpilot.hariprasaad2018.workers.dev/?example)** (a made-up customer with a real AI reply, no sign-in needed)

Many Dubai brokerages sell to clients who live abroad. Someone filling in a contact form from Toronto at 8 pm is doing it at 5 am in Dubai. By the time the office opens, that person is asleep. LeadPilot uses the gap: it reads the enquiry, scores it, finds matching projects, works out when both sides are awake, and drafts a reply in English, Hindi or Punjabi. A person approves it with one click.

```
website form ──signed webhook──► Worker ──► D1 ──► Queue
                                                    │
                                        AI agent (Claude or Gemini)
                                        save_qualification · search_projects
                                        find_call_times · save_draft_reply
                                                    │
                                    dashboard: a person approves or edits
                                                    │
                              Queue ──► Bitrix24 CRM · n8n · Google Calendar

Claude or any MCP client ──OAuth 2.1──► /mcp ──► the same leads and inventory
Cron, every 15 minutes ──► reminder when a good lead waits over 30 minutes
```

## Design decisions

- **The model reads and writes. Code decides.** It turns a free-text message into facts. Scoring, currency conversion and time zones are ordinary tested code, so the same facts always give the same score.
- **The agent cannot contact anyone.** Enquiries come from strangers and may contain hostile instructions. Each tool is built for one lead, the model never supplies a lead ID, and no tool sends anything.
- **Drafts are checked before a person sees them.** Promised returns, yields, and prices that are not in the inventory are refused, and the agent has to rewrite.
- **Approval is not available over MCP.** A connected AI client can read leads and add notes. Only a signed-in person can approve a reply.
- **Retries are safe.** Repeated webhooks are recognised by `external_id`, a lead is claimed by one worker at a time, and each delivery is recorded so completed ones are not repeated.

## What is used where

| Skill | Where |
|---|---|
| LLM API, function calling, agents | [`src/agent.ts`](src/agent.ts): Claude SDK tool runner with four tools. [`src/gemini.ts`](src/gemini.ts): the same tools with a hand-written loop for Gemini |
| MCP server | [`src/mcp.ts`](src/mcp.ts): remote server, tools depend on the granted scope |
| OAuth, as a server | [`src/index.ts`](src/index.ts), [`src/routes.ts`](src/routes.ts): client registration, PKCE, consent page |
| OAuth, as a client | [`src/integrations/google.ts`](src/integrations/google.ts): PKCE, encrypted refresh token |
| REST API and webhooks | [`src/routes.ts`](src/routes.ts), [`src/security.ts`](src/security.ts): HMAC signatures with replay protection |
| Cloudflare | Workers, D1, KV, Queues, Cron Triggers, static assets: [`wrangler.jsonc`](wrangler.jsonc) |
| Claude Agent SDK | [`ops-agent/index.ts`](ops-agent/index.ts): terminal assistant whose only tools come from the MCP server |
| Bitrix24, n8n, Google Calendar | [`src/integrations/deliver.ts`](src/integrations/deliver.ts) |

## Run it

```bash
npm install
npm run setup        # creates .dev.vars with random secrets; add GEMINI_API_KEY or ANTHROPIC_API_KEY
npm run types
npm run db:local
npm run dev          # http://localhost:8787, password is ADMIN_PASSWORD in .dev.vars
```

In a second terminal:

```bash
npm run demo                                             # sends a signed example enquiry
npm run ops -- "Which leads should we call first today?" # Claude Agent SDK over MCP, needs a Claude key
```

To connect Claude Code: `claude mcp add --transport http leadpilot http://localhost:8787/mcp`, then sign in when asked.

Bitrix24, n8n and Google Calendar stay in **dry-run** mode until their settings are in `.dev.vars`. n8n receives a signed `lead.approved` event containing the reply, and its workflow does the actual sending.

## Tests

```bash
npm test             # scoring, time zones, draft rules, signatures
npm run test:e2e     # real Worker, D1, queue, OAuth and MCP, with scripted stand-ins for Claude, Bitrix24 and n8n
npm run test:e2e:gemini   # the same tests with a stand-in for Gemini
npm run eval         # six example enquiries against the real model (uses API credit; needs `npm run dev`)
```

On 23 December 2026, Gemini 3.5 Flash-Lite got 42 of 42 facts right on the six examples. That is a small set, so treat it as a check, not a benchmark.

The evals compare every extracted fact with the expected one. They include a Punjabi enquiry, a budget in crore rupees, spam, and a prompt-injection attempt.

## Deploy

```bash
npx wrangler d1 create leadpilot
npx wrangler kv namespace create OAUTH_KV
npx wrangler queues create leadpilot-jobs
# put the two ids and your public address (PUBLIC_URL) in wrangler.jsonc
npm run db:remote
npx wrangler secret put GEMINI_API_KEY   # or ANTHROPIC_API_KEY; repeat for each name in .dev.vars.example that you use
npm run deploy
```

Put Cloudflare Access in front of the dashboard paths (`/` and `/api/*`) for real use. Leave `/webhooks/*`, `/mcp`, `/oauth/*`, `/authorize` and `/.well-known/*` reachable.

## Limits

- There is one shared dashboard password. A real team needs individual accounts and a login rate limit.
- With both keys set, Gemini is used. Google may use free-tier content to improve its products, so use the free tier only with made-up enquiries.
- Exchange rates are fixed, indicative values used only for sorting leads.
- Deliveries are at-least-once: if a system accepts a request and the connection drops before it answers, the retry can create a duplicate.
- The Bitrix24 and Google Calendar code has not been run against live accounts.
- All projects, clients and prices are fictional. This is an independent portfolio project, not affiliated with any brokerage.
