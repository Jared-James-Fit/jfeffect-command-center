import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { povTargetInput } from "./pov/pov-target";
import { isUnread, type DirectThread } from "./direct-chats";
import { isCrewUnread, type CrewThread } from "./crew-chats";
import { toPrefMap, type ChatPref } from "./chat-prefs";
import { waitingChatCount } from "./nav-badge-counts";

/** The badge counts private chats. Only a coach-run group's settings may leave the server. */
export const getPovChatSummary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => povTargetInput.parse(v))
  .handler(async ({ context, data }): Promise<{ privateUnread: number; groupPrefs: ChatPref[] }> => {
    const { requirePovTarget } = await import("./pov/require-pov-target.server");
    const { userId } = await requirePovTarget(context, data);
    const db = context.supabase as any;
    const read = async (operation: string) => {
      const result = await db.rpc("admin_pov_crew_read", { _session: data.sessionId, _read: operation, _args: {} });
      if (result.error) throw new Error("Could not read message counts");
      return result.data;
    };
    const [directs, crews, preferences, nav] = await Promise.all([
      read("direct_threads"), read("crew_threads"), read("chat_prefs"), read("nav_data"),
    ]) as [DirectThread[], CrewThread[], ChatPref[], { groupMemberships: { group_id: string }[] }];
    const prefs = toPrefMap(preferences);
    const privateUnread = waitingChatCount([
      ...directs.map((t) => ({ key: t.group_id, unread: isUnread(t, userId), at: t.last_at })),
      ...crews.map((t) => ({ key: t.group_id, unread: isCrewUnread(t, userId), at: t.last_at })),
    ], prefs);
    const groups = new Set(nav.groupMemberships.map((m) => m.group_id));
    return { privateUnread, groupPrefs: preferences.filter((p) => groups.has(p.thread_key)) };
  });
