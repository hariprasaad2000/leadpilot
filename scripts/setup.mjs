// Creates .dev.vars with random local secrets. Never overwrites an existing file.
import { existsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
if (existsSync(".dev.vars")) { console.log(".dev.vars already exists, leaving it alone."); process.exit(); }
const secret = () => randomBytes(24).toString("base64url");
writeFileSync(".dev.vars", `# Add one key: Gemini (aistudio.google.com) or Claude (platform.claude.com). If both are set, Gemini is used.
GEMINI_API_KEY=
ANTHROPIC_API_KEY=
# wrangler.jsonc holds the live address; this one is for local use.
PUBLIC_URL=http://localhost:8787
WEBHOOK_SECRET=${secret()}
ADMIN_PASSWORD=${secret()}
SESSION_SECRET=${secret()}
MCP_SERVICE_TOKEN=${secret()}
# Optional. Until these are set, deliveries are recorded as dry runs.
BITRIX24_WEBHOOK_URL=
N8N_WEBHOOK_URL=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
`, { mode: 0o600 });
console.log("Wrote .dev.vars. Add your GEMINI_API_KEY or ANTHROPIC_API_KEY; the dashboard password is ADMIN_PASSWORD.");
