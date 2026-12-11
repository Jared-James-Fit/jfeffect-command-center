import { createFileRoute } from "@tanstack/react-router";

/**
 * One-off: copy this server's secrets to the Cloudflare Workers, or report
 * keyed fingerprints to compare hosts (src/lib/secret-transfer.ts). Only this
 * repository's .github/workflows/secret-transfer.yml, hand-started on main on a
 * GitHub-hosted runner, gets in (GitHub OIDC, worker-oidc.ts). The Cloudflare
 * token comes from that workflow's secret for the one request. Nothing returned
 * or logged is a value. DELETE with the rest after the copy is confirmed.
 */
const MAX_BODY = 2_000;

export const Route = createFileRoute("/api/public/hooks/secret-transfer")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeWorkflow } = await import("@/lib/lift-analysis/worker-oidc.server");
        const { SECRET_TRANSFER_WORKFLOW, nonceProblem, tokenProblem } =
          await import("@/lib/secret-transfer");
        let auth: Awaited<ReturnType<typeof authorizeWorkflow>>;
        try {
          auth = await authorizeWorkflow(request, SECRET_TRANSFER_WORKFLOW);
        } catch {
          return Response.json({ error: "auth_unavailable" }, { status: 503 });
        }
        if (!auth.ok)
          return Response.json({ error: "unauthorized", why: auth.why }, { status: 401 });

        const text = await request.text();
        if (text.length > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
        let body: { action?: unknown; nonce?: unknown };
        try {
          body = JSON.parse(text || "{}");
        } catch {
          return Response.json({ error: "bad_json" }, { status: 400 });
        }
        const nonce = typeof body.nonce === "string" ? body.nonce : "";
        const nonceIssue = nonceProblem(nonce);
        if (nonceIssue) return Response.json({ error: nonceIssue }, { status: 400 });
        const action = body.action;
        if (action !== "copy" && action !== "fingerprints" && action !== "preserve-link-key")
          return Response.json({ error: "unknown_action" }, { status: 400 });

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { rateOk } = await import("@/lib/public-rate-limit.server");
        const perHour = action === "fingerprints" ? 20 : 3;
        if (
          !(await rateOk(
            supabaseAdmin as unknown as Parameters<typeof rateOk>[0],
            `secret-transfer:${action}`,
            perHour,
            "1 hour",
          ))
        )
          return Response.json({ error: "rate_limited" }, { status: 429 });

        const { copySecrets, fingerprintsFor, preserveLinkKey, preserveLinkKeyProblem } =
          await import("@/lib/secret-transfer.server");
        if (action === "fingerprints") return Response.json(await fingerprintsFor(nonce));

        if (action === "preserve-link-key") {
          // Before the backend move: keep the old service key as the link-signing key on both
          // Workers, so links already sent keep working (src/lib/link-signing-key.server.ts).
          const problem = preserveLinkKeyProblem(process.env);
          if (problem) return Response.json({ error: problem }, { status: 409 });
          const token = (request.headers.get("x-cloudflare-token") ?? "").trim();
          const tokenIssue = tokenProblem(token);
          if (tokenIssue) return Response.json({ error: tokenIssue }, { status: 400 });
          const result = await preserveLinkKey(token);
          console.info("[secret-transfer] preserve-link-key", {
            run: auth.claims.run_id,
            ok: result.ok,
          });
          return Response.json(result, { status: result.ok ? 200 : 502 });
        }

        // Copy only from the original host (Lovable), never from a Worker that is itself a copy.
        if (process.env.JF_DEPLOY_ENV)
          return Response.json({ error: "copy_only_from_source" }, { status: 409 });
        const token = (request.headers.get("x-cloudflare-token") ?? "").trim();
        const tokenIssue = tokenProblem(token);
        if (tokenIssue) return Response.json({ error: tokenIssue }, { status: 400 });
        const result = await copySecrets(token);
        console.info("[secret-transfer] copy", {
          run: auth.claims.run_id,
          ok: result.ok,
          workers: result.ok
            ? result.workers.map((w) => ({
                script: w.script,
                copied: w.copied.length,
                failed: w.failed.length,
              }))
            : undefined,
        });
        return Response.json(result, { status: result.ok ? 200 : 502 });
      },
    },
  },
});
