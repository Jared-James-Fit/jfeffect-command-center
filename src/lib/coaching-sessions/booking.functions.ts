import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Booking calls and each coach's way of meeting (Calls & Meetings, Dec 2
 * 2026). Each function only authenticates the caller and hands over to
 * booking.ops.server.ts / calendar.ops.server.ts, which check the caller is
 * staff and reaches the client before anything is read or written. Only the
 * admin books a call another coach hosts, or brings calls in from Google.
 */

const uuid = z.string().uuid();
const method = z.enum(["meet", "phone", "in_person", "custom"]);
const hm = z.string().regex(/^\d{2}:\d{2}$/);
const callerOf = (context: unknown) => {
  const { supabase, userId } = context as { supabase: any; userId: string };
  return { supabase, userId };
};

/** A coach's way of meeting (yours, or any coach's for the admin), with how their calls reach Google. */
export const getMeetingSettingsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ coachId: uuid.nullable().optional() }).parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const ops = await import("./booking.ops.server");
    return ops.getMeetingSettings(callerOf(context), data);
  });

const settingsInput = z.object({
  preferredMethod: method.optional(),
  defaultMinutes: z.number().int().min(10).max(120).optional(),
  durations: z.array(z.number().int().min(5).max(120)).min(1).max(6).optional(),
  businessPhone: z.string().trim().max(40).nullable().optional(),
  phoneDirection: z.enum(["coach_calls", "client_calls"]).optional(),
  inPersonLocation: z.string().trim().max(300).nullable().optional(),
  customUrl: z.string().trim().max(500).nullable().optional(),
  timezone: z.string().trim().max(64).nullable().optional(),
  workDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
  dayStart: hm.optional(),
  dayEnd: hm.optional(),
  bufferMinutes: z.number().int().min(0).max(120).optional(),
  reminderMinutes: z.number().int().min(0).max(1440).optional(),
  formReminders: z.boolean().optional(),
});

/** Save a coach's way of meeting (your own; the admin any coach's). Checked on the server (methods.ts cleanSettings). */
export const saveMeetingSettingsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ coachId: uuid.nullable().optional(), settings: settingsInput }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./booking.ops.server");
    return ops.saveMeetingSettings(callerOf(context), data);
  });

/** Start your own Google sign-in (a coach who isn't the owner), so your Meets come from your own Google. */
export const connectMeetingGoogleFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ origin: z.string().url() }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./booking.ops.server");
    return ops.connectGoogle(callerOf(context), data);
  });

/** What booking a call for this client needs: hosts, their settings and Google, open times, meetings waiting for a booking. */
export const getBookingOptionsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ clientId: uuid, hostCoachId: uuid.nullable().optional(), minutes: z.number().int().min(5).max(120).nullable().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const ops = await import("./booking.ops.server");
    return ops.getBookingOptions(callerOf(context), data);
  });

/** A host's open times for one length (the next 14 days, in their time zone). */
export const getMeetingSlotsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: uuid, hostCoachId: uuid, minutes: z.number().int().min(5).max(120) }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./booking.ops.server");
    return ops.getMeetingSlots(callerOf(context), data);
  });

/** Book a call: one booking (General Call, no credit), its meeting, the form when one was picked. A double tap books once. */
export const bookMeetingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        clientId: uuid,
        hostCoachId: uuid.nullable().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        startTime: hm,
        minutes: z.number().int().min(5).max(120),
        method,
        joinUrl: z.string().trim().max(500).nullable().optional(),
        location: z.string().trim().max(300).nullable().optional(),
        phoneDirection: z.enum(["coach_calls", "client_calls"]).nullable().optional(),
        purpose: z.string().trim().max(200).nullable().optional(),
        sessionId: uuid.nullable().optional(),
        suggestionId: uuid.nullable().optional(),
        formId: uuid.nullable().optional(),
        note: z.string().trim().max(1000).nullable().optional(),
        key: z.string().min(6).max(80),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ops = await import("./booking.ops.server");
    return ops.bookMeeting(callerOf(context), data);
  });

/** Put a meeting made ahead (a presentation) on a booking of the same client. */
export const linkBookingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ sessionId: uuid, ptSessionId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./booking.ops.server");
    return ops.linkBooking(callerOf(context), data);
  });

/** Calls in the coach's Google that name a client and aren't in the app yet (the admin only). */
export const googleCallCandidatesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ from: z.string().datetime({ offset: true }).nullable().optional(), to: z.string().datetime({ offset: true }).nullable().optional() }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const ops = await import("./calendar.ops.server");
    return ops.googleCallCandidates(callerOf(context), data);
  });

/** Bring one of those calls in as a General Call with its meeting (no credit; Google left as it is). */
export const linkGoogleCallFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ googleEventId: z.string().min(1).max(1024), clientId: uuid, calendarId: z.string().min(1).max(320).nullable().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const ops = await import("./calendar.ops.server");
    return ops.linkGoogleCall(callerOf(context), data);
  });
