import { createFileRoute } from "@tanstack/react-router";

/**
 * Calls & Meetings' hourly sweep (pg_cron `meeting-suggestions-tick`, :23,
 * 20271206090000_calls_and_meetings.sql): suggested meetings across every
 * coaching client (suggestions.server.ts: batched reads, the pure engine's
 * anti-spam, at most three meetings built ahead), then the reminders for forms
 * a meeting sent that aren't answered yet. Each part runs on its own, so one
 * failing never stops the other. Cron hook secret only.
 */
export const Route = createFileRoute("/api/public/hooks/meeting-suggestions-tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { authorizeHookRequest } = await import("@/lib/hook-auth.server");
        if (!(await authorizeHookRequest(request))) return new Response("Unauthorized", { status: 401 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const sb = supabaseAdmin as any;
        const now = new Date();
        let suggestions: unknown;
        try {
          const { refreshMeetingSuggestions } = await import("@/lib/coaching-sessions/suggestions.server");
          suggestions = await refreshMeetingSuggestions(sb, now);
        } catch (e: any) {
          console.error("[meeting-suggestions-tick] suggestions", e);
          suggestions = { error: String(e?.message ?? e) };
        }
        let reminders: unknown;
        try {
          const mod: any = await import("@/lib/coaching-sessions/form-reminders.server");
          reminders = typeof mod.runMeetingFormReminders === "function" ? await mod.runMeetingFormReminders(sb, now) : { skipped: "not available" };
        } catch (e: any) {
          console.error("[meeting-suggestions-tick] form reminders", e);
          reminders = { error: String(e?.message ?? e) };
        }
        return Response.json({ ok: true, suggestions, reminders });
      },
    },
  },
});
