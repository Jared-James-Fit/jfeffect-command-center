import { createFileRoute } from "@tanstack/react-router";

/**
 * Which way app email goes out (src/lib/email/resend-check.server.ts). Only this
 * repository's email-check workflow on main gets in (GitHub OIDC). Counts only.
 */
export const Route = createFileRoute("/api/public/hooks/email-check")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeWorkflow } = await import("@/lib/lift-analysis/worker-oidc.server");
        const { EMAIL_CHECK_WORKFLOW, checkResend } = await import("@/lib/email/resend-check.server");
        let auth: Awaited<ReturnType<typeof authorizeWorkflow>>;
        try {
          auth = await authorizeWorkflow(request, EMAIL_CHECK_WORKFLOW);
        } catch {
          return Response.json({ error: "auth_unavailable" }, { status: 503 });
        }
        if (!auth.ok) return Response.json({ error: "unauthorized", why: auth.why }, { status: 401 });
        const key = process.env.RESEND_API_KEY;
        const body = (await request.json().catch(() => ({}))) as { sendTest?: boolean };
        const check = await checkResend(key);
        if (!body.sendTest) return Response.json(check);
        const { sendResendTest } = await import("@/lib/email/resend-check.server");
        return Response.json({ ...check, test: await sendResendTest(key, String(auth.claims.run_id ?? "manual")) });
      },
    },
  },
});
