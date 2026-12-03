import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Forms linked to a meeting (docs/COACHING_SESSIONS.md "Calls & Meetings").
 * Each function only authenticates the caller and hands over to
 * forms.ops.server.ts, which checks the caller reaches the meeting's client
 * (the same staff check as every meeting) before anything is read or written.
 * Coach only: a client never reads these, and answers are never shared from
 * here.
 */

const uuid = z.string().uuid();
const callerOf = (context: unknown) => {
  const { supabase, userId } = context as { supabase: any; userId: string };
  return { supabase, userId };
};

/** A meeting's forms: each with its status, answers and what's still open. */
export const getMeetingFormsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ sessionId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.getMeetingForms(callerOf(context), data);
  });

/** Send a form for the meeting (its card in their chat), or follow one already out with them. Single-flight on the server. */
export const linkMeetingFormFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        sessionId: uuid,
        formId: uuid,
        send: z.boolean().default(true),
        note: z.string().trim().max(600).nullable().optional(),
        required: z.boolean().optional(),
        reminders: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.linkMeetingForm(callerOf(context), data);
  });

/** Answers already on file linked to the meeting: a form submission or a weekly check-in. */
export const linkPriorAnswerFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({ sessionId: uuid, submissionId: uuid.nullable().optional(), checkinId: uuid.nullable().optional() })
      .refine((x) => !!x.submissionId !== !!x.checkinId, "Pick one answer to link.")
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.linkPriorAnswer(callerOf(context), data);
  });

/** What can be linked: their recent answers and check-ins. */
export const getPriorAnswersFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ sessionId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.listPriorAnswers(callerOf(context), data);
  });

/** Taken off the meeting (the chat card stays). */
export const unlinkMeetingFormFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ linkId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.unlinkMeetingForm(callerOf(context), data);
  });

/** Undo of a removal. */
export const restoreMeetingFormFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ linkId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.restoreMeetingForm(callerOf(context), data);
  });

/** Required, and this form's reminder, on or off. */
export const setMeetingFormOptionsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ linkId: uuid, required: z.boolean().optional(), reminders: z.boolean().optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.setMeetingFormOptions(callerOf(context), data);
  });

/** One push to the client about a form still out (at most once a day per form). */
export const remindMeetingFormFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ linkId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.remindMeetingForm(callerOf(context), data);
  });

/** The coach looked at the new answers. */
export const markMeetingFormsSeenFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ sessionId: uuid, linkId: uuid.nullable().optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.markMeetingFormsSeen(callerOf(context), data);
  });

/** Forms worth linking for what a meeting is for (send, or link what's on file). */
export const suggestMeetingFormsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ clientId: uuid, purpose: z.string().trim().max(200).nullable().optional(), sessionId: uuid.nullable().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const ops = await import("./forms.ops.server");
    return ops.suggestMeetingForms(callerOf(context), data);
  });
