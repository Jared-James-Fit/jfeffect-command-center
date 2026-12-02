/**
 * An account's activity history, and every account's for the admin, read with
 * the caller's own login: activity_feed() (20271206090000) decides who sees
 * what (the admin anything, a coach only their own clients, nobody else).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { filterArgs, type ActivityFilter, type ActivityRow } from "@/lib/activity/activity";

const FILTERS = ["all", "cleo", "people", "client", "training", "nutrition", "cardio", "profile", "goals", "account"] as const;

const Input = z.object({
  clientId: z.string().uuid().nullable().optional(),
  q: z.string().trim().max(120).optional(),
  filter: z.enum(FILTERS).optional(),
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export type ActivityPage = { rows: ActivityRow[]; more: boolean; unavailable?: boolean };

export const getActivityFeed = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => Input.parse(d))
  .handler(async ({ data, context }): Promise<ActivityPage> => {
    const limit = data.limit ?? 40;
    const { areas, via } = filterArgs((data.filter ?? "all") as ActivityFilter);
    const { data: rows, error } = await (context.supabase as any).rpc("activity_feed", {
      _client: data.clientId ?? null,
      _q: data.q || null,
      _areas: areas,
      _via: via,
      _before: data.before ?? null,
      // one more than asked: whether there's another page
      _limit: limit + 1,
    });
    if (error) {
      // Before the migration is applied: say so rather than an empty history.
      if (error.code === "PGRST202" || /could not find the function/i.test(error.message ?? "")) return { rows: [], more: false, unavailable: true };
      if (error.code === "42501") throw new Error("You don't have access to this activity.");
      throw new Error(error.message);
    }
    const list = ((rows ?? []) as ActivityRow[]).map((r) => ({ ...r, changes: Array.isArray(r.changes) ? r.changes : null }));
    return { rows: list.slice(0, limit), more: list.length > limit };
  });
