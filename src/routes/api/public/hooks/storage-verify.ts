import { createFileRoute } from "@tanstack/react-router";

/**
 * One pass of the Storage → R2 backup check (src/lib/storage-verify.server.ts):
 * per bucket, file count, bytes and checksums against the R2 copies. Same caller
 * as the mirror: this repository's storage-backup workflow on main (GitHub OIDC).
 * Answers counts only.
 */
export const Route = createFileRoute("/api/public/hooks/storage-verify")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeWorkflow } = await import("@/lib/lift-analysis/worker-oidc.server");
        const { STORAGE_BACKUP_WORKFLOW } = await import("@/lib/storage-mirror.server");
        let auth: Awaited<ReturnType<typeof authorizeWorkflow>>;
        try {
          auth = await authorizeWorkflow(request, STORAGE_BACKUP_WORKFLOW);
        } catch {
          return Response.json({ error: "auth_unavailable" }, { status: 503 });
        }
        if (!auth.ok)
          return Response.json({ error: "unauthorized", why: auth.why }, { status: 401 });

        const { r2Config } = await import("@/lib/r2.server");
        const cfg = r2Config();
        const supabaseUrl = process.env.SUPABASE_URL;
        const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!cfg || !supabaseUrl || !serviceKey)
          return Response.json({ error: "not_configured", r2: !!cfg }, { status: 503 });

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { verifyBatch, workerMd5 } = await import("@/lib/storage-verify.server");
        try {
          const result = await verifyBatch({
            cfg,
            storage: supabaseAdmin.storage as unknown as Parameters<typeof verifyBatch>[0]["storage"],
            supabaseUrl,
            serviceKey,
            md5Stream: workerMd5,
          });
          console.info("[storage-verify]", { run: auth.claims.run_id, ok: result.ok, hashed: result.hashed, remaining: result.remainingToHash });
          return Response.json(result);
        } catch (err) {
          console.error("[storage-verify] failed", String((err as Error)?.message ?? err).slice(0, 300));
          return Response.json({ error: "verify_failed" }, { status: 502 });
        }
      },
    },
  },
});
