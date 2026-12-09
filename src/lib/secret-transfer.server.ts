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
  };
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
