import { createFileRoute } from "@tanstack/react-router";

/**
 * The database export for the backend move (src/lib/backend-move/export-access.server.ts):
 * lists `exports/` in the R2 backup bucket and, when asked for one key, answers a
 * 15-minute download link; with `import`, first copies one Lovable Cloud database
 * export (database_export_* bucket) from Supabase Storage into exports/; with `files`, answers
 * links to mirrored Storage files under storage/ (for loading the new project). Only this repository's backend-move workflow on main
 * gets in (GitHub OIDC).
 */
export const Route = createFileRoute("/api/public/hooks/backend-export")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeWorkflow } = await import("@/lib/lift-analysis/worker-oidc.server");
        const { BACKEND_MOVE_WORKFLOW, exportAccess } =
          await import("@/lib/backend-move/export-access.server");
        let auth: Awaited<ReturnType<typeof authorizeWorkflow>>;
        try {
          auth = await authorizeWorkflow(request, BACKEND_MOVE_WORKFLOW);
        } catch {
          return Response.json({ error: "auth_unavailable" }, { status: 503 });
        }
        if (!auth.ok)
          return Response.json({ error: "unauthorized", why: auth.why }, { status: 401 });
        const { r2Config, r2List, r2PresignGet } = await import("@/lib/r2.server");
        const cfg = r2Config();
        if (!cfg) return Response.json({ error: "not_configured" }, { status: 503 });
        const body = (await request.json().catch(() => ({}))) as {
          key?: string;
          import?: string;
          size?: number;
          from?: string;
          files?: unknown;
        };
        if (body.files !== undefined) {
          const { storageLinks } = await import("@/lib/backend-move/export-access.server");
          const result = await storageLinks(cfg, body.files, {
            list: (c, p) => r2List(c, p),
            presign: (c, k, s) => r2PresignGet(c, k, s),
          });
          return Response.json(result, { status: result.error ? 400 : 200 });
        }
        if (typeof body.import === "string") {
          const supabaseUrl = process.env.SUPABASE_URL;
          const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
          if (!supabaseUrl || !serviceKey)
            return Response.json({ error: "not_configured" }, { status: 503 });
          const { importExport } = await import("@/lib/backend-move/export-access.server");
          const { isDatabaseExportBucket } = await import("@/lib/storage-mirror.server");
          const { r2Put } = await import("@/lib/r2.server");
          const expect = typeof body.size === "number" ? body.size : undefined;
          const result = await importExport(body.import, expect, {
            cfg,
            supabaseUrl,
            serviceKey,
            isExportBucket: isDatabaseExportBucket,
            put: (c, k, b, o) => r2Put(c, k, b, o),
            list: (c, p) => r2List(c, p),
            ...(typeof body.from === "string" ? { from: body.from } : {}),
          });
          return Response.json(result, { status: "error" in result && result.error ? 400 : 200 });
        }
        const result = await exportAccess(
          cfg,
          typeof body.key === "string" ? body.key : undefined,
          {
            list: (c, p) => r2List(c, p),
            presign: (c, k, s) => r2PresignGet(c, k, s),
          },
        );
        return Response.json(result, { status: result.error === "bad_key" ? 400 : 200 });
      },
    },
  },
});
