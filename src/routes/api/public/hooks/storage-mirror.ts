import { createFileRoute } from "@tanstack/react-router";

/**
 * One batch of the Storage → R2 backup mirror (src/lib/storage-mirror.server.ts).
 * Only this repository's .github/workflows/storage-backup.yml on main, on a
 * GitHub-hosted runner, gets in (GitHub OIDC). Answers counts only.
 */
export const Route = createFileRoute("/api/public/hooks/storage-mirror")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeWorkflow } = await import("@/lib/lift-analysis/worker-oidc.server");
        const { STORAGE_BACKUP_WORKFLOW, mirrorBatch } =
          await import("@/lib/storage-mirror.server");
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
        try {
          const result = await mirrorBatch({
            cfg,
            storage: supabaseAdmin.storage as unknown as Parameters<
              typeof mirrorBatch
            >[0]["storage"],
            supabaseUrl,
            serviceKey,
          });
          console.info("[storage-mirror]", {
            run: auth.claims.run_id,
            ...result,
            errors: result.errors.length,
          });
          return Response.json(result);
        } catch (err) {
          console.error(
            "[storage-mirror] batch failed",
            String((err as Error)?.message ?? err).slice(0, 300),
          );
          return Response.json({ error: "batch_failed" }, { status: 502 });
        }
      },
    },
  },
});
