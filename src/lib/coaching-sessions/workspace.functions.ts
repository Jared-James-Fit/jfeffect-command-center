import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Calls & Meetings' workspace (workspace.ops.server.ts): the coach's meetings
 * across their clients, the sweep's suggestions and what the coach decides
 * about them. Staff only; reads go through the caller's own login (RLS), and
 * every write is the server's after the same check as any meeting write.
 * Nothing here books or sends anything.
 */

const uuid = z.string().uuid();
const callerOf = (context: unknown) => {
  const { supabase, userId } = context as { supabase: any; userId: string };
  return { supabase, userId };
};

/** Suggested · Upcoming · Presentations · History, and (an admin) the coaches to filter by. */
export const getMeetingsWorkspaceFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ coachUserId: uuid.nullable().optional() }).parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const ops = await import("./workspace.ops.server");
    return ops.getMeetingsWorkspace(callerOf(context), data);
  });

/** The next page of History. */
export const getMeetingsHistoryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ coachUserId: uuid.nullable().optional(), cursor: z.string().datetime({ offset: true }) }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./workspace.ops.server");
    return ops.getMeetingsHistory(callerOf(context), data);
  });

/**
 * The coach's answer to a suggestion: snooze it (1, 3 or 7 days), dismiss it
 * (its untouched pre-built meeting goes with it), take it on (`prepare`: its
 * meeting, built ahead or made now, whose id comes back), or Undo a snooze or
 * a dismissal (`restore`).
 */
export const decideSuggestionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        id: uuid,
        action: z.enum(["snooze", "dismiss", "prepare", "restore"]),
        days: z.number().int().min(1).max(30).nullable().optional(),
        until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        reason: z.string().trim().max(300).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ops = await import("./workspace.ops.server");
    return ops.decideSuggestion(callerOf(context), data);
  });

/** One client, for the new and past meeting sheets: their events, recent calls and open suggestion. */
export const clientMeetingOptionsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./workspace.ops.server");
    return ops.clientMeetingOptions(callerOf(context), data);
  });
