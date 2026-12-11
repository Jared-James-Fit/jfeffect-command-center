// One-off copy of the server's secrets into the Cloudflare Workers, server to
// server, so no value is ever shown to a person, a chat, a file or Git
// (docs/migration-ledger.md, docs/runbooks/deploy-and-rollback.md). Pure
// rules only; the server functions are secret-transfer.functions.ts.
//
// Safety:
// - The destination is fixed here: one Cloudflare account and two Worker
//   names. A token for any other account can't receive anything, so even a
//   stolen admin session can't send the secrets elsewhere.
// - Only the names below are read or sent.
// - A fingerprint is HMAC-SHA256 keyed with a one-time nonce the admin types
//   on both sides; without the nonce it can't be checked against a guess, so
//   short values (VAPID_SUBJECT, SIGNNOW_USERNAME, model names) are safe.
// The caller is only this repository's secret-transfer workflow on main
// (GitHub OIDC). DELETE this file, secret-transfer.server.ts, the hook route
// and the workflow in the PR that confirms the copy.

/** The Cloudflare account the Workers live in. Set once the account exists; empty = refused. */
export const CLOUDFLARE_ACCOUNT_ID = "e10958b17e19c8651d2257cab987c666";

/** The only caller: this repository's secret-transfer workflow, hand-started on main (GitHub OIDC, worker-oidc.ts). */
export const SECRET_TRANSFER_WORKFLOW = {
  audience: "jfeffect-secret-transfer",
  workflow: ".github/workflows/secret-transfer.yml",
  events: ["workflow_dispatch"],
} as const;

/** The only Workers that may receive secrets. */
export const TARGET_SCRIPTS = ["jfeffect-staging", "jfeffect"] as const;

/** Every name the app reads as a server secret or server-only setting (deploy/cloudflare/secrets.env.example). */
export const SECRET_NAMES = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "LINK_SIGNING_KEY",
  "LOVABLE_API_KEY",
  "LOVABLE_SEND_URL",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_SECRET_KEY_TEST",
  "STRIPE_WEBHOOK_SECRET_TEST",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "ELEVENLABS_API_KEY",
  "TWILIO_API_KEY",
  "RESEND_API_KEY",
  "SEND_EMAIL_HOOK_SECRET",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BACKUP_BUCKET",
  "GOOGLE_MAIL_API_KEY",
  "GOOGLE_CALENDAR_API_KEY",
  "GOOGLE_DRIVE_API_KEY",
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GOOGLE_OAUTH_STATE_SECRET",
  "SETUP_INVITE_SECRET",
  "BOOKING_INVITE_SECRET",
  "HANDLING_INVITE_SECRET",
  "INTEL_LINK_SECRET",
  "IMPORT_SECRET",
  "SCHEDULED_WORKER_SECRET",
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "VAPID_SUBJECT",
  "MUX_TOKEN_ID",
  "MUX_TOKEN_SECRET",
  "OURA_CLIENT_ID",
  "OURA_CLIENT_SECRET",
  "WEARABLES_OAUTH_STATE_SECRET",
  "KLIPY_API_KEY",
  "FILLOUT_API_KEY",
  "FILLOUT_WEBHOOK_SECRET",
  "SIGNNOW_CLIENT_ID",
  "SIGNNOW_CLIENT_SECRET",
  "SIGNNOW_USERNAME",
  "SIGNNOW_PASSWORD",
  "SIGNNOW_API_TOKEN",
  "SIGNNOW_WEBHOOK_SECRET",
  "OPENAI_TEXT_MODEL",
  "OPENAI_IMAGE_MODEL",
  "PROGRAM_AI_MODEL",
  "POST_PICTURE_MODEL",
  "ELEVENLABS_VOICE_ID",
  "ELEVENLABS_MODEL",
] as const;

export type SecretName = (typeof SECRET_NAMES)[number];

export const NONCE_MIN_LENGTH = 32;
export const FINGERPRINT_HEX = 16;

/** Why a nonce can't be used, or null. Long and random: it's what keeps short values unguessable. */
export function nonceProblem(nonce: string): string | null {
  if (typeof nonce !== "string" || nonce.length < NONCE_MIN_LENGTH)
    return `Use a random nonce of at least ${NONCE_MIN_LENGTH} characters.`;
  if (new Set(nonce).size < 12) return "The nonce isn't random enough.";
  return null;
}

/** Why a Cloudflare API token can't be used, or null (shape only; Cloudflare decides the rest). */
export function tokenProblem(token: string): string | null {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{30,80}$/.test(token.trim()))
    return "That doesn't look like a Cloudflare API token.";
  return null;
}

/** Keyed fingerprint of one value: HMAC-SHA256(nonce, name NUL value), first 16 hex. */
export async function fingerprint(nonce: string, name: string, value: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(nonce),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(`${name}\u0000${value}`)),
  );
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, FINGERPRINT_HEX);
}

const API = "https://api.cloudflare.com/client/v4";

function target(script: string): string {
  if (!CLOUDFLARE_ACCOUNT_ID) throw new Error("The Cloudflare account isn't set in the code yet.");
  if (!(TARGET_SCRIPTS as readonly string[]).includes(script))
    throw new Error(`Not an allowed Worker: ${script}`);
  return `${API}/accounts/${CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${script}`;
}

/** The request that checks a Worker exists (Cloudflare only accepts secrets for existing Workers). */
export function scriptCheckRequest(
  script: string,
  token: string,
): { url: string; init: RequestInit } {
  return {
    url: `${target(script)}/settings`,
    init: { method: "GET", headers: { Authorization: `Bearer ${token.trim()}` } },
  };
}

/** The request that stores one secret on one Worker. */
export function putSecretRequest(
  script: string,
  token: string,
  name: SecretName,
  value: string,
): { url: string; init: RequestInit } {
  if (!(SECRET_NAMES as readonly string[]).includes(name))
    throw new Error(`Not an allowed name: ${name}`);
  return {
    url: `${target(script)}/secrets`,
    init: {
      method: "PUT",
      headers: { Authorization: `Bearer ${token.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name, text: value, type: "secret_text" }),
    },
  };
}

/** The present (non-empty) allowed values from an environment. */
export function presentSecrets(
  env: Record<string, string | undefined>,
): Array<{ name: SecretName; value: string }> {
  const out: Array<{ name: SecretName; value: string }> = [];
  for (const name of SECRET_NAMES) {
    const v = env[name];
    if (typeof v === "string" && v.length > 0) out.push({ name, value: v });
  }
  return out;
}

/**
 * Cloudflare answers some secret writes with a transient 5xx (code 10013): each
 * write deploys a new Worker version and back-to-back deploys collide. Retry
 * 429/5xx with backoff; any other status is final.
 */
export async function withRetry(
  attempt: () => Promise<Response>,
  opts: { tries?: number; baseMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<Response> {
  const tries = opts.tries ?? 5;
  const baseMs = opts.baseMs ?? 500;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let res = await attempt();
  for (let i = 1; i < tries && (res.status === 429 || res.status >= 500); i++) {
    await sleep(baseMs * 2 ** (i - 1));
    res = await attempt();
  }
  return res;
}

/** Pause between secret writes so successive Worker deploys don't collide. */
export const WRITE_SPACING_MS = 300;
