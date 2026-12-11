import { createFileRoute } from "@tanstack/react-router";

/**
 * The database export for the backend move (src/lib/backend-move/export-access.server.ts):
 * lists `exports/` in the R2 backup bucket and, when asked for one key, answers a
 * 15-minute download link. Only this repository's backend-move workflow on main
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
        const body = (await request.json().catch(() => ({}))) as { key?: string };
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
