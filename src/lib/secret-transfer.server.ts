// Server half of the one-off secret copy to Cloudflare (rules: secret-transfer.ts;
// caller: /api/public/hooks/secret-transfer, GitHub OIDC only). Never logs or
// returns a value or the token. DELETE with the rest after the copy is confirmed.
import {
  SECRET_NAMES,
  TARGET_SCRIPTS,
  fingerprint,
  presentSecrets,
  putSecretRequest,
  scriptCheckRequest,
  withRetry,
  WRITE_SPACING_MS,
} from "@/lib/secret-transfer";

function serverEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const name of SECRET_NAMES) env[name] = process.env[name];
  return env;
}

export async function fingerprintsFor(nonce: string) {
  const present = presentSecrets(serverEnv());
  const have = new Set(present.map((p) => p.name));
  return {
    host: process.env.JF_DEPLOY_ENV ?? "lovable",
    fingerprints: Object.fromEntries(
      await Promise.all(
        present.map(async (p) => [p.name, await fingerprint(nonce, p.name, p.value)] as const),
      ),
    ),
    missing: SECRET_NAMES.filter((n) => !have.has(n)),
    linkKey: linkKeyState(),
  };
}

/** Whether links are signed with a preserved key, without revealing either value. */
export function linkKeyState(): "unset" | "same-as-service-key" | "differs-from-service-key" {
  const link = process.env.LINK_SIGNING_KEY;
  if (!link) return "unset";
  return link === process.env.SUPABASE_SERVICE_ROLE_KEY
    ? "same-as-service-key"
    : "differs-from-service-key";
}

/** The old Supabase project, whose service key must keep signing links after the move. */
export const OLD_BACKEND_HOST = "ojrsinmwkqfuukfmtryx.supabase.co";

/** Why this server may not preserve its service key as LINK_SIGNING_KEY, or null. */
export function preserveLinkKeyProblem(env: Record<string, string | undefined>): string | null {
  if (env.JF_DEPLOY_ENV !== "production") return "Run this on the production Worker only.";
  if (!(env.SUPABASE_URL ?? "").includes(OLD_BACKEND_HOST))
    return "This server no longer points at the old backend, so its service key isn't the one links were signed with.";
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return "This server has no service key.";
  if (env.LINK_SIGNING_KEY) return "LINK_SIGNING_KEY is already set; refusing to overwrite it.";
  return null;
}

/** Stores this server's service key as LINK_SIGNING_KEY on both Workers. Never returns or logs the value. */
export async function preserveLinkKey(token: string) {
  for (const script of TARGET_SCRIPTS) {
    const { url, init } = scriptCheckRequest(script, token);
    const res = await fetch(url, init);
    if (!res.ok)
      return {
        ok: false as const,
        error: `Worker ${script}: ${await cloudflareError(res)}. Nothing was written.`,
      };
  }
  const value = process.env.SUPABASE_SERVICE_ROLE_KEY as string;
  const workers: Array<{ script: string; ok: boolean; error?: string }> = [];
  for (const script of TARGET_SCRIPTS) {
    const { url, init } = putSecretRequest(script, token, "LINK_SIGNING_KEY", value);
    const res = await withRetry(() => fetch(url, init));
    await new Promise((r) => setTimeout(r, WRITE_SPACING_MS));
    workers.push(
      res.ok ? { script, ok: true } : { script, ok: false, error: await cloudflareError(res) },
    );
  }
  return { ok: workers.every((w) => w.ok), workers };
}

async function cloudflareError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { errors?: Array<{ code?: number }> };
    const codes = (body?.errors ?? []).map((e) => e?.code).filter(Boolean);
    return `HTTP ${res.status}${codes.length ? ` (Cloudflare ${codes.join(", ")})` : ""}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/** Copies every allowed secret this server has into both Workers; writes nothing unless both are reachable. */
export async function copySecrets(token: string) {
  for (const script of TARGET_SCRIPTS) {
    const { url, init } = scriptCheckRequest(script, token);
    const res = await fetch(url, init);
    if (!res.ok)
      return {
        ok: false as const,
        error: `Worker ${script}: ${await cloudflareError(res)}. Nothing was copied.`,
      };
  }
  const present = presentSecrets(serverEnv());
  const workers: Array<{
    script: string;
    copied: string[];
    failed: Array<{ name: string; error: string }>;
  }> = [];
  for (const script of TARGET_SCRIPTS) {
    const copied: string[] = [];
    const failed: Array<{ name: string; error: string }> = [];
    for (const { name, value } of present) {
      const { url, init } = putSecretRequest(script, token, name, value);
      const res = await withRetry(() => fetch(url, init));
      await new Promise((r) => setTimeout(r, WRITE_SPACING_MS));
      if (res.ok) copied.push(name);
      else failed.push({ name, error: await cloudflareError(res) });
    }
    workers.push({ script, copied, failed });
  }
  const have = new Set(present.map((p) => p.name));
  return { ok: true as const, workers, missing: SECRET_NAMES.filter((n) => !have.has(n)) };
}
