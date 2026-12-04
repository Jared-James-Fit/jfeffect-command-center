/**
 * A meeting's presentation and forms, a tap from wherever a meeting is listed
 * (Calls & Meetings, Dec 2 2026): the client's Meetings tab rows read their
 * forms' standing here (one light read per client, through the coach's own
 * login: staff read their clients' links) and link to the slides.
 */
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Presentation } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { CALLS_MEETINGS_RELEASED } from "@/lib/coaching-sessions/release";

export type MeetingFormCount = { linked: number; answered: number; updates: number };

// The generated types can lag this table's migration; read it untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type UntypedDb = { from: (t: string) => any };

/** Under the client's meetings key, so anything that refreshes their meetings refreshes this too. */
export const meetingFormCountsKey = (clientId: string) =>
  ["coaching-meetings", clientId, "form-counts"] as const;

/** Each of a client's meetings' forms: how many are linked, answered, and answered since the coach looked. */
export function useMeetingFormCounts(clientId: string) {
  return useQuery({
    queryKey: meetingFormCountsKey(clientId),
    enabled: CALLS_MEETINGS_RELEASED,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as unknown as UntypedDb)
        .from("coaching_session_forms")
        .select("session_id, status, updates_available")
        .eq("client_id", clientId)
        .neq("status", "cancelled")
        .limit(500);
      if (error) throw error;
      const out = new Map<string, MeetingFormCount>();
      for (const r of (data ?? []) as Array<{
        session_id: string;
        status: string;
        updates_available: boolean | null;
      }>) {
        const c = out.get(r.session_id) ?? { linked: 0, answered: 0, updates: 0 };
        c.linked += 1;
        if (r.status === "submitted" || r.status === "reviewed") c.answered += 1;
        if (r.updates_available) c.updates += 1;
        out.set(r.session_id, c);
      }
      return out;
    },
  });
}

/** The row's words for its forms ("2 forms · 1 answered"), or null with none linked. */
export function formCountWords(c: MeetingFormCount | null | undefined): string | null {
  if (!c?.linked) return null;
  return [
    `${c.linked} form${c.linked === 1 ? "" : "s"}`,
    c.answered ? `${c.answered} answered` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The meeting's slides, as an icon button beside its row (never inside the row's own button). */
export function SlidesLink({ sessionId, className }: { sessionId: string; className?: string }) {
  if (!CALLS_MEETINGS_RELEASED) return null;
  return (
    <Button asChild variant="ghost" className={cn("h-10 w-10 shrink-0 p-0", className)}>
      <Link
        to="/admin/meetings/$sessionId/deck"
        params={{ sessionId }}
        aria-label="Slides"
        title="Slides"
        data-meeting-slides={sessionId}
      >
        <Presentation className="h-4 w-4 text-muted-foreground" />
      </Link>
    </Button>
  );
}
