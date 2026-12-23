import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export type Job = { type: "qualify"; leadId: string } | { type: "deliver"; leadId: string; target: Target };
export const TARGETS = ["bitrix24", "n8n", "google_calendar"] as const;
export type Target = (typeof TARGETS)[number];

export interface Env {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  JOBS: Queue<Job>;
  ASSETS: Fetcher;
  OAUTH_PROVIDER: OAuthHelpers;
  PUBLIC_URL: string;
  MODEL: string;
  GEMINI_MODEL: string;
  EFFORT: "low" | "medium" | "high";
  // Secrets (wrangler secret put ... / .dev.vars)
  ANTHROPIC_API_KEY: string;
  ANTHROPIC_BASE_URL?: string; // only used by the end-to-end test
  GEMINI_API_KEY?: string; // when set, Gemini is used and not Claude
  GEMINI_BASE_URL?: string; // only used by the end-to-end test
  WEBHOOK_SECRET: string;
  ADMIN_PASSWORD: string;
  SESSION_SECRET: string;
  MCP_SERVICE_TOKEN?: string;
  // Integrations. Each one runs in dry-run mode until it is configured.
  BITRIX24_WEBHOOK_URL?: string;
  N8N_WEBHOOK_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}
