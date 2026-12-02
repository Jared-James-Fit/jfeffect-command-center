/** Operate as: start, state, edits, keep-alive, end (docs/COACHING_PLATFORM_BUILD.md). */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** The platform admin starts operating as a login (their own session). */
export const startOperateAsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ targetUserId: z.string().uuid(), reason: z.string().max(300).optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = (context as any).supabase;
    const { data: r, error } = await sb.rpc("admin_pov_operate_start", { _target: data.targetUserId, _reason: data.reason ?? null });
    if (error) throw new Error(error.message);
    if (r?.status !== "started") return { status: r?.status ?? "refused", reason: r?.reason ?? null } as const;
    const { mintSessionFor } = await import("@/lib/pov/operate.server");
    try {
      const tokens = await mintSessionFor(r.id, data.targetUserId, !!r.synthetic);
      return { status: "started" as const, povId: r.id as string, kind: r.target_kind as string, synthetic: !!r.synthetic, mode: r.mode as string, ...tokens };
    } catch (e: any) {
      // never leave an open row behind a session that didn't start
      await sb.rpc("admin_pov_end", { _session: r.id, _why: "cancelled" });
      throw e;
    }
  });

/** As the operated account: who's operating and how. */
export const getOperateStateFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await (context as any).supabase.rpc("pov_operate_whoami");
    if (error) throw new Error(error.message);
    return (data ?? null) as null | { id: string; mode: "view" | "edit"; edit_until: string | null; expires_at: string; max_until: string; synthetic: boolean; target_kind: string; staff_name: string };
  });

export const setOperateModeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ mode: z.enum(["view", "edit"]) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: r, error } = await (context as any).supabase.rpc("pov_operate_set_mode", { _mode: data.mode });
    if (error) throw new Error(error.message);
    const { getRequest } = await import("@tanstack/react-start/server");
    (await import("@/lib/pov/operate.server")).forgetOperateCache(getRequest()?.headers.get("authorization"));
    return { status: (r?.status ?? "ended") as "ok" | "confirm" | "ended" };
  });

export const touchOperateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ events: z.array(z.object({ kind: z.enum(["view", "write", "blocked"]), detail: z.record(z.string(), z.any()).optional() })).max(60) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: r, error } = await (context as any).supabase.rpc("pov_operate_touch", { _events: data.events });
    if (error) throw new Error(error.message);
    return { status: (r?.status ?? "ended") as "ok" | "ended" };
  });

/** As the operated account: end it and delete the minted session. */
export const endOperateAsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: minted, error } = await (context as any).supabase.rpc("pov_operate_end");
    if (error) throw new Error(error.message);
    await (await import("@/lib/pov/operate.server")).dropSession(minted as string | null);
    return { ok: true };
  });
