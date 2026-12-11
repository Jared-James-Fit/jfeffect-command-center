import { createFileRoute } from "@tanstack/react-router";

/**
 * One page of rows the old Lovable Cloud database took in the gap between the
 * restored export and the cutover (src/lib/backend-move/old-delta.server.ts).
 * Only this repository's backend-move workflow on main gets in (GitHub OIDC).
 */
export const Route = createFileRoute("/api/public/hooks/old-delta")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeWorkflow } = await import("@/lib/lift-analysis/worker-oidc.server");
        const { BACKEND_MOVE_WORKFLOW } = await import("@/lib/backend-move/export-access.server");
        let auth: Awaited<ReturnType<typeof authorizeWorkflow>>;
        try {
          auth = await authorizeWorkflow(request, BACKEND_MOVE_WORKFLOW);
        } catch {
          return Response.json({ error: "auth_unavailable" }, { status: 503 });
        }
        if (!auth.ok) return Response.json({ error: "unauthorized", why: auth.why }, { status: 401 });
        const key = process.env.LINK_SIGNING_KEY;
        if (!key) return Response.json({ error: "not_configured" }, { status: 503 });
        const { oldDeltaPage } = await import("@/lib/backend-move/old-delta.server");
        const body = await request.json().catch(() => ({}));
        const result = await oldDeltaPage(body ?? {}, key, (u, i) => fetch(u, i));
        return Response.json(result, { status: "error" in result ? 400 : 200 });
      },
    },
  },
});
