// Server half of the one-off secret copy to Cloudflare (rules: secret-transfer.ts).
// DELETE with secret-transfer.ts and the settings card in the PR that confirms the copy.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  SECRET_NAMES,
  TARGET_SCRIPTS,
  fingerprint,
  nonceProblem,
  presentSecrets,
  putSecretRequest,
  scriptCheckRequest,
  tokenProblem,
} from "@/lib/secret-transfer";

const COPY_PER_HOUR = 3;
const FINGERPRINTS_PER_HOUR = 20;

type AuthContext = {
  userId: string;
  claims?: { aal?: string; session_id?: string } | null;
  supabase: {
    rpc: (
      fn: string,
      args: Record<string, unknown>,
    ) => PromiseLike<{ data: unknown; error: unknown }>;
  };
};

/** An admin whose session was confirmed with two-step right now; anything else is refused. */
async function assertConfirmedAdmin(
  context: AuthContext,
  limitKey: string,
  perHour: number,
): Promise<void> {
  const { data: isAdmin, error } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  });
  if (error || isAdmin !== true) throw new Error("Admins only.");
  const claims = context.claims ?? {};
  let confirmed = claims.aal === "aal2";
  if (!confirmed) {
    const { sessionConfirmedLive } = await import("@/lib/mfa-guard.server");
    confirmed = await sessionConfirmedLive(context.userId, claims.session_id).catch(() => false);
  }
  if (!confirmed)
    throw new Error("Confirm this sign-in with two-step first (Account → Two-step sign-in).");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { rateOk } = await import("@/lib/public-rate-limit.server");
  if (
    !(await rateOk(
      supabaseAdmin as unknown as Parameters<typeof rateOk>[0],
      `${limitKey}:${context.userId}`,
      perHour,
      "1 hour",
    ))
  )
    throw new Error("Too many tries. Wait an hour.");
}

function serverEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const name of SECRET_NAMES) env[name] = process.env[name];
  return env;
}

async function fingerprintsFor(nonce: string) {
  const present = presentSecrets(serverEnv());
  const have = new Set(present.map((p) => p.name));
  return {
    fingerprints: await Promise.all(
      present.map(async (p) => ({ name: p.name, fp: await fingerprint(nonce, p.name, p.value) })),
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

/** Keyed fingerprints of this server's secrets (names and hashes only). Run here and on the new host to compare. */
export const secretFingerprintsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ nonce: z.string().max(200) }))
  .handler(async ({ data, context }) => {
    const problem = nonceProblem(data.nonce);
    if (problem) throw new Error(problem);
    await assertConfirmedAdmin(
      context as unknown as AuthContext,
      "secret-transfer:fp",
      FINGERPRINTS_PER_HOUR,
    );
    return {
      host: process.env.JF_DEPLOY_ENV ?? "lovable",
      ...(await fingerprintsFor(data.nonce)),
    };
  });

/** Copies every allowed secret this server has into both Workers. Nothing is written unless both exist. */
export const copySecretsToCloudflareFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ token: z.string().max(200), nonce: z.string().max(200) }))
  .handler(async ({ data, context }) => {
    const tokenIssue = tokenProblem(data.token);
    if (tokenIssue) throw new Error(tokenIssue);
    const nonceIssue = nonceProblem(data.nonce);
    if (nonceIssue) throw new Error(nonceIssue);
    await assertConfirmedAdmin(
      context as unknown as AuthContext,
      "secret-transfer:copy",
      COPY_PER_HOUR,
    );

    // Both Workers must exist (and the token must reach this account) before anything is written.
    for (const script of TARGET_SCRIPTS) {
      const { url, init } = scriptCheckRequest(script, data.token);
      const res = await fetch(url, init);
      if (!res.ok)
        throw new Error(
          `Worker ${script} isn't reachable with this token: ${await cloudflareError(res)}. Nothing was copied.`,
        );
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
        const { url, init } = putSecretRequest(script, data.token, name, value);
        const res = await fetch(url, init);
        if (res.ok) copied.push(name);
        else failed.push({ name, error: await cloudflareError(res) });
      }
      workers.push({ script, copied, failed });
    }
    console.info("[secret-transfer] copy", {
      by: context.userId,
      workers: workers.map((w) => ({
        script: w.script,
        copied: w.copied.length,
        failed: w.failed.length,
      })),
    });
    return { workers, ...(await fingerprintsFor(data.nonce)) };
  });
