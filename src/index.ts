/** Worker entry point: HTTP requests, queue messages and the scheduled check. */
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { qualifyLead } from "./agent.ts";
import type { Env, Job } from "./env.ts";
import { deliver, notifyN8n } from "./integrations/deliver.ts";
import { handleMcp, type McpProps } from "./mcp.ts";
import { app } from "./routes.ts";
import { safeEqual } from "./security.ts";

const SCOPES = ["leads:read", "leads:write"];
let provider: OAuthProvider<Env> | undefined;

/** OAuth 2.1 in front of /mcp: discovery, client registration, tokens and refresh. */
function oauth(env: Env) {
  return (provider ??= new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: { fetch: (request, env, ctx) => handleMcp(request as Request, env, (ctx as unknown as { props: McpProps }).props) },
    defaultHandler: { fetch: (request, env, ctx) => app.fetch(request as Request, env, ctx) },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: SCOPES,
    requiredScopes: ["leads:read"],
    resourceMetadata: { resource: `${env.PUBLIC_URL}/mcp`, authorization_servers: [env.PUBLIC_URL] },
    // A long random token for our own scripts, such as the ops agent, which cannot open a browser.
    resolveExternalToken: async ({ token, env }) =>
      env.MCP_SERVICE_TOKEN && (await safeEqual(token, env.MCP_SERVICE_TOKEN))
        ? { props: { user: "ops-agent", scope: SCOPES } satisfies McpProps, audience: `${env.PUBLIC_URL}/mcp` }
        : null,
  }));
}

export default {
  fetch: (request, env, ctx) => oauth(env).fetch(request, env, ctx),

  async queue(batch, env) {
    for (const message of batch.messages) {
      const job = message.body;
      try {
        if (job.type === "qualify") await qualifyLead(env, job.leadId);
        else await deliver(env, job.leadId, job.target);
        message.ack();
      } catch (error) {
        console.error(job, error);
        message.retry();
      }
    }
  },

  /** Every 15 minutes: remind the team about good leads whose reply has waited over 30 minutes. */
  async scheduled(_event, env) {
    const cutoff = new Date(Date.now() - 30 * 60_000).toISOString();
    const { results } = await env.DB.prepare(
      "SELECT id, name, tier, score FROM leads WHERE status='awaiting_approval' AND tier IN ('hot','warm') AND alerted_at IS NULL AND created_at < ? LIMIT 20",
    ).bind(cutoff).all<{ id: string }>();
    for (const lead of results) {
      if (await notifyN8n(env, "lead.approval_overdue", lead)) {
        await env.DB.prepare("UPDATE leads SET alerted_at=? WHERE id=?").bind(new Date().toISOString(), lead.id).run();
      }
    }
  },
} satisfies ExportedHandler<Env, Job>;
