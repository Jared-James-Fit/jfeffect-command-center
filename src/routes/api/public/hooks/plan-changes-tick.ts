import { createFileRoute } from "@tanstack/react-router";

/**
 * Plan changes (plans.server.ts runPlanChangesTick): applies downgrades and
 * moves to free on the day the paid month ends, settles upgrades waiting on
 * their charge, expires checkouts nobody finished. pg_cron 'plan-changes-tick'
 * calls it every 10 minutes, only while something waits
 * (20270522090000_plan_switching.sql), with the vault's cron_hook_secret.
 */
export const Route = createFileRoute("/api/public/hooks/plan-changes-tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeHookRequest } = await import("@/lib/hook-auth.server");
        if (!(await authorizeHookRequest(request))) return new Response("unauthorized", { status: 401 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { runPlanChangesTick } = await import("@/lib/plans/plans.server");
        try {
          // the daily look for paid access that ran out (pg_cron 'access-expiry-scan', { "scan": "access" })
          const body = (await request.json().catch(() => ({}))) as { scan?: string };
          if (body?.scan === "access") {
            const { runAccessExpiryScan } = await import("@/lib/entitlements/entitlements.server");
            return Response.json({ scan: await runAccessExpiryScan(supabaseAdmin as any), tick: await runPlanChangesTick(supabaseAdmin as any) });
          }
          return Response.json(await runPlanChangesTick(supabaseAdmin as any));
        } catch (e: any) {
          return Response.json({ error: String(e?.message ?? e) }, { status: 500 });
        }
      },
    },
  },
});
