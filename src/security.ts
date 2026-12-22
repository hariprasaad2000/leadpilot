const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

/** Compares hashes instead of the values, so timing reveals nothing about the secret. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))));
  let diff = 0;
  for (let i = 0; i < x!.length; i++) diff |= x![i]! ^ y![i]!;
  return diff === 0;
}

/** Webhook signature: HMAC of "<timestamp>.<body>". The timestamp stops old requests being replayed. */
export async function verifyWebhook(secret: string, body: string, timestamp?: string, signature?: string): Promise<boolean> {
  if (!secret || !timestamp || !signature) return false;
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!(age <= 300)) return false;
  return safeEqual(await hmac(secret, `${timestamp}.${body}`), signature);
}

const SESSION_SECONDS = 12 * 3600;

export async function createSession(secret: string): Promise<string> {
  const expires = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  return `${expires}.${await hmac(secret, `session.${expires}`)}`;
}

export async function validSession(secret: string, token?: string): Promise<boolean> {
  const [expires, sig] = (token ?? "").split(".");
  if (!secret || !expires || !sig || Number(expires) < Date.now() / 1000) return false;
  return safeEqual(await hmac(secret, `session.${expires}`), sig);
}

async function aesKey(secret: string) {
  return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", enc.encode(`encrypt.${secret}`)), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(secret: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), enc.encode(text)));
  return btoa(String.fromCharCode(...iv, ...data));
}

export async function decrypt(secret: string, value: string): Promise<string> {
  const raw = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, await aesKey(secret), raw.slice(12)));
}
