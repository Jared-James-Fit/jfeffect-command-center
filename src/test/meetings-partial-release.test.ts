import { describe, expect, it } from "vitest";
import { CALLS_MEETINGS_RELEASED, meetingProjection, requireMeetingRelease } from "@/lib/coaching-sessions/release";
import { preparedSessionRow } from "@/lib/coaching-sessions/sessions.ops.server";
import { appointmentFor, upcomingMeetings } from "@/lib/coaching-sessions/meetings.server";
import { bookMeeting, linkBooking } from "@/lib/coaching-sessions/booking.ops.server";
import { getMeetingsWorkspace } from "@/lib/coaching-sessions/workspace.ops.server";
import { presentationSlides } from "@/lib/coaching-sessions/deck.ops.server";
import { ensurePreCallLink, notifyMeetingFormAnswered } from "@/lib/coaching-sessions/forms.ops.server";
import { refreshMeetingSuggestions } from "@/lib/coaching-sessions/suggestions.server";
import { runMeetingFormReminders } from "@/lib/coaching-sessions/form-reminders.server";

const unavailableDb = { from: () => { throw new Error("Deferred operation touched the database"); }, rpc: () => { throw new Error("Deferred operation called an RPC"); } };
const caller = { supabase: unavailableDb, userId: "staff" };

describe("partial release with the meeting migration absent", () => {
  it("keeps new meeting operations disabled before any write or booking", async () => {
    expect(CALLS_MEETINGS_RELEASED).toBe(false);
    expect(requireMeetingRelease).toThrow(/temporarily unavailable/);
    // The access helper is not reached: a new booking must stop before any side effects.
    await expect(linkBooking(caller, { sessionId: "meeting", ptSessionId: "booking" })).rejects.toThrow(/temporarily unavailable/);
    await expect(bookMeeting(caller, { clientId: "client", date: "2026-12-04", startTime: "10:00", minutes: 30, method: "meet", key: "release-test" })).rejects.toThrow(/temporarily unavailable/);
    await expect(getMeetingsWorkspace(caller, {})).rejects.toThrow(/temporarily unavailable/);
  });

  it("keeps new background work and shared form notifications inert", async () => {
    await expect(refreshMeetingSuggestions(unavailableDb)).resolves.toMatchObject({ skipped: "release_deferred" });
    await expect(runMeetingFormReminders(unavailableDb)).resolves.toMatchObject({ sent: 0, deferred: true });
    await expect(ensurePreCallLink(unavailableDb, {}, { sentAt: "2026-12-03" })).resolves.toBeNull();
    await expect(notifyMeetingFormAnswered(unavailableDb, "submission")).resolves.toEqual({ notified: [], sessions: [] });
    await expect(presentationSlides(unavailableDb, unavailableDb, {})).resolves.toBeNull();
  });

  it("preserves the legacy meeting row without inserting absent columns", () => {
    const row = preparedSessionRow({ clientId: "client", coachUserId: "staff", createdBy: "staff", event: null, format: "call", status: "ready", scheduledAt: null, ptSessionId: "booking", prepared: { prep: {}, agenda: { minutes: 30 } }, prepHash: "hash", now: "2026-12-03T12:00:00Z", writeUp: "none" });
    expect(row).not.toHaveProperty("purpose");
    expect(row).not.toHaveProperty("suggestion_id");
    expect(row).toMatchObject({ pt_session_id: "booking", minutes: 30, status: "ready", auto_prepared: false });
  });

  it("reads legacy booked calls and their Meet links on the installed schema", async () => {
    const call = { id: "booking", client_id: "client", title: "General Call", session_type: "Consultation", status: "Scheduled", booked_via: "client_app", meet_link: "https://meet.google.com/test-call", starts_at: "2026-12-04T15:00:00Z", ends_at: "2026-12-04T15:30:00Z" };
    const projections: string[] = [];
    const db = { from: (table: string) => {
      const result = { data: table === "pt_sessions" ? [call] : [], error: null };
      const q: any = { select: (cols: string) => { projections.push(cols); return q; }, eq: () => q, gte: () => q, lte: () => q, order: () => q, limit: () => q, maybeSingle: () => Promise.resolve({ ...result, data: table === "pt_sessions" ? call : null }), then: (resolve: (r: unknown) => unknown) => Promise.resolve(result).then(resolve) };
      return q;
    } };
    expect(await upcomingMeetings(db, "client")).toEqual([call]);
    expect(await appointmentFor(db, "booking")).toMatchObject({ ptSessionId: "booking", meetLink: call.meet_link, method: "meet", status: "Scheduled" });
    for (const cols of projections) expect(cols).not.toMatch(/join_url|meeting_method|host_coach_id|phone_direction/);
    expect(meetingProjection("id, purpose, deck, suggestion_id, meet_link, client_confirmed_at")).toBe("id, meet_link, client_confirmed_at");
  });
});