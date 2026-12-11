import { createFileRoute } from "@tanstack/react-router";

/**
 * Database backups into R2 (src/lib/backup/db-backup.server.ts): 15-minute
 * links to write today's dump or read one back. Only this repository's
 * db-backup workflow on main gets in (GitHub OIDC).
 */
export const Route = createFileRoute("/api/public/hooks/db-backup")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeWorkflow } = await import("@/lib/lift-analysis/worker-oidc.server");
        const { DB_BACKUP_WORKFLOW, dbBackupAccess } =
          await import("@/lib/backup/db-backup.server");
        let auth: Awaited<ReturnType<typeof authorizeWorkflow>>;
        try {
          auth = await authorizeWorkflow(request, DB_BACKUP_WORKFLOW);
        } catch {
          return Response.json({ error: "auth_unavailable" }, { status: 503 });
        }
        if (!auth.ok)
          return Response.json({ error: "unauthorized", why: auth.why }, { status: 401 });
        const { r2Config, r2List, r2PresignGet, r2PresignPut } = await import("@/lib/r2.server");
        const cfg = r2Config();
        if (!cfg) return Response.json({ error: "not_configured" }, { status: 503 });
        const body = await request.json().catch(() => ({}));
        const result = await dbBackupAccess(cfg, body, {
          list: (c, p) => r2List(c, p),
          presignGet: (c, k, s) => r2PresignGet(c, k, s),
          presignPut: (c, k, s) => r2PresignPut(c, k, s),
        });
        const status = !result.error
          ? 200
          : result.error === "exists"
            ? 409
            : result.error === "not_found"
              ? 404
              : 400;
        return Response.json(result, { status });
      },
    },
  },
});
