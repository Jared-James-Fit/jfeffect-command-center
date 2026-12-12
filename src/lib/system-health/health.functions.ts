/**
 * System Health (/admin/system-health): admins only. The read itself is
 * health.server.ts; this checks the caller first, then reads with the service
 * role (the snapshot and the samples have no client policies). One read every
 * 30 seconds at most, however many admins have the page open.
 */
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function assertAdmin(context: any): Promise<void> {
  const { data } = await (context.supabase as any).rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (!data) throw new Error("Admins only.");
}

let cached: { at: number; value: unknown } | null = null;

export const getSystemHealthFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    if (cached && Date.now() - cached.at < 30_000) return cached.value as Awaited<ReturnType<typeof read>>;
    const value = await read();
    cached = { at: Date.now(), value };
    return value;
  });

async function read() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { readSystemHealth } = await import("./health.server");
  const h = await readSystemHealth(supabaseAdmin as any);
  return { ...h, revision: typeof __APP_RELEASE_REVISION__ === "string" ? __APP_RELEASE_REVISION__ : "unknown" };
}

/** Run the monitor now (the owner's Check now): a fresh sample and its alerts. */
export const runSystemHealthCheckFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { runSystemHealthTick } = await import("./health.server");
    cached = null;
    return runSystemHealthTick(supabaseAdmin as any, { force: true });
  });
