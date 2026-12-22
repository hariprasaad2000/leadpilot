/** OAuth 2.0 client for Google Calendar: authorization code flow with PKCE and an encrypted refresh token. */
import type { Env } from "../env.ts";
import { decrypt, encrypt } from "../security.ts";

const TOKEN_KEY = "google:refresh_token";
const redirectUri = (env: Env) => `${env.PUBLIC_URL}/oauth/google/callback`;
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

export async function googleAuthUrl(env: Env): Promise<string | null> {
  if (!env.GOOGLE_CLIENT_ID) return null;
  const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  await env.OAUTH_KV.put(`google:state:${state}`, verifier, { expirationTtl: 600 });
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(env), response_type: "code",
    scope: "https://www.googleapis.com/auth/calendar.events", access_type: "offline", prompt: "consent",
    state, code_challenge: challenge, code_challenge_method: "S256",
  })}`;
}

async function tokenRequest(env: Env, params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, ...params }),
  });
  if (!res.ok) throw new Error(`Google sign-in failed (HTTP ${res.status})`);
  return res.json<{ access_token: string; refresh_token?: string }>();
}

export async function googleCallback(env: Env, code: string, state: string): Promise<void> {
  const verifier = await env.OAUTH_KV.get(`google:state:${state}`);
  if (!verifier) throw new Error("This sign-in link has expired. Start again from the dashboard.");
  await env.OAUTH_KV.delete(`google:state:${state}`);
  const tokens = await tokenRequest(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri(env), code_verifier: verifier });
  if (!tokens.refresh_token) throw new Error("Google did not return a refresh token.");
  await env.OAUTH_KV.put(TOKEN_KEY, await encrypt(env.SESSION_SECRET, tokens.refresh_token));
}

export async function googleAccessToken(env: Env): Promise<string | null> {
  const stored = await env.OAUTH_KV.get(TOKEN_KEY);
  if (!stored || !env.GOOGLE_CLIENT_ID) return null;
  return (await tokenRequest(env, { grant_type: "refresh_token", refresh_token: await decrypt(env.SESSION_SECRET, stored) })).access_token;
}
