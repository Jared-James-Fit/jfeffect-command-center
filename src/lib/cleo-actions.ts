/**
 * What Cleo can offer to do, who may do it, and how a card reads. Pure:
 * shared by the server (cleo-actions.server.ts) and the chat UI.
 *
 * Cleo never acts alone: Cleo proposes, the person taps Confirm, and it runs
 * as them. A coach runs every card about their own clients themselves, with no
 * owner approval (Dec 2026), checked to be that client's coach when it's
 * offered and again when it runs. Anything a person's role could never do
 * (money for a coach, Cleo's own settings and memory, anything for a role with
 * no coaching) is never offered to them at all.
 */
import { z } from "zod";
import { meetIntakeParams } from "@/lib/competition/attachment-intake";
import type { Permission } from "@/lib/permissions";
import { WEEKDAYS, rxSchema } from "@/lib/cleo-program";
import { MEETING_TEMPLATE_KEYS } from "@/lib/cleo-meetings";
import { cleoSelfEditSchema } from "@/lib/cleo-config";
import type { ActionRisk } from "@/lib/cleo-risk";
import type { TaskChange, TaskStep, TaskVerification } from "@/lib/tasks/task-model";

/** Stored on a card (cleo_actions.permission); older cards say "admin" or a role permission. */
export type ActionPermission = ActionNeed | Permission | "admin";

/** Same list as createAppointment's (appointments.functions.ts). */
export const CLEO_APPOINTMENT_TYPES = [
  "Coaching Call", "Check-In Call", "Onboarding Call", "Strategy Call",
  "Consultation", "In-Person Session", "Assessment", "Nutrition Review",
  "Program Review", "Custom",
] as const;

/** Ways money comes in by hand (Stripe payments record themselves). */
export const CLEO_PAYMENT_METHODS = ["etransfer", "cash", "cheque", "debit", "credit_card", "bank_transfer", "other"] as const;

const uuid = z.string().uuid();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const hm = z.string().regex(/^\d{2}:\d{2}$/, "HH:MM (24h)");

/** An exercise from the library (ids from exercise_library; never invented) with its prescription. */
const programExercise = rxSchema.extend({ exercise_id: uuid.describe("Library exercise id from exercise_library.") });

/** One change to a program day. Fields used depend on `op`. */
const dayChange = rxSchema.extend({
  op: z.enum(["update", "swap", "add", "remove", "move"]).describe("update: change a row's prescription. swap: replace a row's exercise. add: new exercise. remove: delete a row. move: put a row somewhere else in the same day."),
  row_id: uuid.optional().describe("The row to update, swap, remove or move (row ids from program_detail)."),
  exercise_id: uuid.optional().describe("For swap and add: the library exercise."),
  position: z.number().int().min(0).max(30).optional().describe("For add: where in the day (0 = first; default last). For move: where it goes (0 = first)."),
}).superRefine((c, ctx) => {
  if (c.op === "move" && c.position === undefined) ctx.addIssue({ code: "custom", message: "move needs position" });
  if (c.op !== "add" && !c.row_id) ctx.addIssue({ code: "custom", message: `${c.op} needs row_id` });
  if ((c.op === "add" || c.op === "swap") && !c.exercise_id) ctx.addIssue({ code: "custom", message: `${c.op} needs exercise_id` });
});

export const CLEO_ACTION_PARAMS = {
  update_meet_from_attachment: meetIntakeParams,
  approve_goal_target: z.object({
    client_id: uuid,
    goal_id: uuid,
    expected_version: z.number().int().positive(),
    value: z.number().positive().max(3000),
    unit: z.enum(["kg", "lb"]),
    client_facing: z.boolean().describe("Whether the client may see the approved target and receive the existing reviewed update. Preserve the existing visibility for approved goals; make new approvals private unless the coach requests sharing."),
  }),
  recover_meeting_goals: z.object({ client_id: uuid, session_id: uuid }),
  update_client_identity: z.object({
    client_id: uuid,
    first_name: z.string().trim().min(1).max(100).optional(),
    last_name: z.string().trim().min(1).max(100).optional(),
    preferred_name: z.string().trim().min(1).max(100).nullable().optional(),
    source_id: uuid.optional().describe("ID of a ready saved competition file from competition_file_evidence; omit for a name explicitly given by staff."),
    source_quote: z.string().trim().min(3).max(400).optional().describe("Exact supporting excerpt returned by competition_file_evidence."),
  }).refine(p => (p.first_name !== undefined && p.last_name !== undefined) || (p.first_name === undefined && p.last_name === undefined && p.preferred_name !== undefined), "Provide both verified name parts, or only the preferred name.")
    .refine(p => Boolean(p.source_id) === Boolean(p.source_quote) && (!p.source_id || (p.first_name !== undefined && p.last_name !== undefined)), "A saved file requires its exact quote and both name parts."),
  create_task: z.object({
    title: z.string().trim().min(1).max(200),
    notes: z.string().trim().max(2000).optional(),
    due_date: ymd.optional(),
  }),
  complete_task: z.object({ task_id: uuid }),
  manage_program_template: z
    .object({
      template_id: uuid.describe("From program_templates."),
      op: z.enum(["rename", "duplicate", "archive", "restore", "share"]).describe("archive is how a program is deleted from Cleo: it leaves the library and can be restored."),
      name: z.string().trim().min(1).max(120).optional().describe("The new name (rename), or the copy's name (duplicate)."),
      sharing: z.enum(["private", "community", "team"]).optional().describe("share: private = only the owner, community = other coaches can preview and copy, team = other coaches can edit."),
    })
    .refine((p) => p.op !== "rename" || p.name !== undefined, "A rename needs the new name.")
    .refine((p) => p.op !== "share" || p.sharing !== undefined, "Say who it's shared with: private, community or team."),
  update_task: z
    .object({
      task_id: uuid,
      title: z.string().trim().min(1).max(200).optional(),
      notes: z.string().trim().max(2000).nullable().optional(),
      due_date: ymd.nullable().optional().describe("YYYY-MM-DD, or null to clear the due date."),
    })
    .refine((p) => p.title !== undefined || p.notes !== undefined || p.due_date !== undefined, "Change at least one of title, notes or due_date."),
  update_cleo_settings: cleoSelfEditSchema,
  remember: z.object({
    body: z.string().trim().min(3).max(600).describe("The decision, preference or rule, in one or two plain sentences."),
    kind: z.enum(["decision", "preference", "rule", "fact"]).default("preference"),
  }),
  forget_memory: z.object({ memory_id: uuid.describe("From cleo_settings' memories.") }),
  send_message: z.object({ client_id: uuid, body: z.string().trim().min(1).max(4000) }),
  schedule_message: z.object({ client_id: uuid, body: z.string().trim().min(1).max(4000), date: ymd, time: hm }),
  add_client_note: z.object({
    client_id: uuid,
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(4000),
  }),
  mark_check_ins_reviewed: z.object({ client_id: uuid }),
  record_payment: z.object({
    purchase_id: uuid,
    amount: z.number().positive().max(1_000_000).describe("Dollars received in this one payment, as the client sent them (tax included)."),
    method: z.enum(CLEO_PAYMENT_METHODS),
    date: ymd.optional().describe("The day it was received; today if left out."),
    includes_tax: z.boolean().default(true).describe("False only when this payment had no GST/HST in it."),
    reference: z.string().trim().max(200).optional().describe("E-transfer confirmation or cheque number."),
  }),
  send_payment_link: z.object({ purchase_id: uuid, via: z.enum(["email", "sms"]) }),
  book_appointment: z.object({
    client_id: uuid.optional(),
    title: z.string().trim().min(1).max(200),
    appointment_type: z.enum(CLEO_APPOINTMENT_TYPES),
    date: ymd,
    time: hm,
    duration_minutes: z.number().int().min(10).max(480).default(60),
    video_call: z.boolean().default(false),
    location: z.string().trim().max(300).optional(),
  }),
  assign_program_template: z.object({
    client_id: uuid,
    template_id: uuid.describe("From program_templates."),
    start_date: ymd,
    name: z.string().trim().min(1).max(80).optional(),
    publish: z.boolean().default(true).describe("Visible to the client right away."),
  }),
  build_program: z
    .object({
      client_id: uuid,
      name: z.string().trim().min(1).max(80),
      start_date: ymd,
      weeks: z.number().int().min(1).max(16),
      training_days: z.array(z.enum(WEEKDAYS)).min(1).max(7).optional().describe("Weekdays the workouts fall on, one per day in `days`. Leave out to use the client's committed training days."),
      days: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(60),
            focus: z.string().trim().max(60).optional(),
            exercises: z
              .array(programExercise.extend({ weeks: z.array(rxSchema.extend({ week: z.number().int().min(1).max(16) })).max(16).optional().describe("Per-week changes for progression (e.g. week 2 RPE 8, week 4 deload). Anything not given repeats the base prescription.") }))
              .min(1)
              .max(14),
          }),
        )
        .min(1)
        .max(7),
      coach_notes: z.string().trim().max(1000).optional(),
      publish: z.boolean().default(false).describe("Visible to the client right away. Default: hidden until published."),
    })
    .superRefine((p, ctx) => {
      if (p.training_days && p.training_days.length !== p.days.length) ctx.addIssue({ code: "custom", message: "training_days needs one weekday per day" });
      if (p.training_days && new Set(p.training_days).size !== p.training_days.length) ctx.addIssue({ code: "custom", message: "training_days repeats a weekday" });
    }),
  edit_program_day: z.object({
    day_id: uuid.describe("From program_detail."),
    scope: z.enum(["this", "future"]).default("this").describe("this: only this day. future: also the same day in later weeks of the block (days the client already started or logged are never touched)."),
    changes: z.array(dayChange).min(1).max(20),
  }),
  edit_program_days: z.object({
    edits: z
      .array(z.object({ day_id: uuid.describe("From program_detail."), changes: z.array(dayChange).min(1).max(20) }))
      .min(1)
      .max(40)
      .describe("Every day to change, each with its own changes (row ids from that day only). One card for a change across weeks or the whole block."),
  }).refine((p) => new Set(p.edits.map((e) => e.day_id)).size === p.edits.length, "List each day once"),
  edit_block: z
    .object({
      block_id: uuid.describe("From program_detail or training_program."),
      op: z.enum(["rename", "duplicate", "move", "set_dates", "add_weeks", "remove_weeks", "copy_week"]).describe("rename: new name. duplicate: a copy right after it (hidden draft, no dates). move: put it at a position in the client's block order. set_dates: change its start (and end) date; its unlogged workouts move with it. add_weeks / remove_weeks: lengthen it with empty weeks, or drop weeks from the end (never a week with anything logged). copy_week: copy one week's workouts and exercises to a new week at the end (then edit_program_days to progress it)."),
      name: z.string().trim().min(1).max(80).optional().describe("For rename (and optionally duplicate)."),
      position: z.number().int().min(1).max(50).optional().describe("For move: 1 = first block."),
      start_date: ymd.optional().describe("For set_dates."),
      end_date: ymd.optional().describe("For set_dates: leave out to keep its length."),
      weeks: z.number().int().min(1).max(8).optional().describe("For add_weeks / remove_weeks: how many."),
      week: z.number().int().min(1).max(52).optional().describe("For copy_week: the week number to copy."),
    })
    .superRefine((p, ctx) => {
      if (p.op === "rename" && !p.name) ctx.addIssue({ code: "custom", message: "rename needs name" });
      if (p.op === "move" && !p.position) ctx.addIssue({ code: "custom", message: "move needs position" });
      if (p.op === "set_dates" && !p.start_date) ctx.addIssue({ code: "custom", message: "set_dates needs start_date" });
      if (p.op === "copy_week" && !p.week) ctx.addIssue({ code: "custom", message: "copy_week needs week" });
      if (p.end_date && p.start_date && p.end_date < p.start_date) ctx.addIssue({ code: "custom", message: "end_date is before start_date" });
    }),
  delete_block: z.object({
    block_id: uuid.describe("From program_detail or training_program."),
    replacement_block_id: uuid.optional().describe("Only when it's their current block and the coach named one: that block starts today as their active block. Leave out to leave them without an active block."),
  }),
  add_workout: z.object({
    client_id: uuid,
    date: ymd,
    title: z.string().trim().min(1).max(60),
    focus: z.string().trim().max(60).optional(),
    exercises: z.array(programExercise).min(1).max(14),
    block_id: uuid.optional().describe("Which block it belongs to. Default: their current block."),
  }),
  remove_workout: z
    .object({
      workout_id: uuid.optional().describe("Scheduled workout id from program_detail (\"scheduled workout id\")."),
      day_id: uuid.optional().describe("Or the day id from program_detail."),
    })
    .refine((p) => p.workout_id || p.day_id, "Give workout_id or day_id"),
  publish_program: z.object({ block_id: uuid, visible: z.boolean().default(true).describe("true publishes it to the client; false hides it.") }),
  move_workout: z
    .object({
      workout_id: uuid.optional().describe("Scheduled workout id from training_program, when it has one."),
      day_id: uuid.optional().describe("Or the day id from training_program, for a workout dated on the program itself (no workout id)."),
      date: ymd,
    })
    .refine((p) => p.workout_id || p.day_id, "Give workout_id or day_id"),
  correct_logged_exercise: z.object({
    row_id: uuid.describe("The row the sets were logged against (row id from training_log or program_detail)."),
    exercise_id: uuid.describe("The library exercise they actually did, from exercise_library."),
  }),
  restore_program_version: z.object({
    version_id: uuid.describe("From program_history."),
  }),
  set_nutrition_targets: z.object({
    client_id: uuid,
    days: z
      .array(
        z.object({
          day_label: z.string().trim().min(1).max(50).describe('"Every Day", "Training Day", "Rest Day", "High Day"...'),
          calories: z.number().int().min(800).max(8000),
          protein: z.number().int().min(0).max(600),
          carbs: z.number().int().min(0).max(1200),
          fats: z.number().int().min(0).max(400),
          fibre: z.number().int().min(0).max(150).optional(),
        }),
      )
      .min(1)
      .max(7)
      .describe("Every day type they should have; this replaces the current list."),
    phase: z.enum(["Fat Loss", "Muscle Gain", "Maintenance", "Performance", "Lifestyle Reset", "Reverse Diet", "Recomp"]).optional(),
    coach_notes: z.string().trim().max(2000).optional().describe("Staff-only notes."),
    client_notes: z.string().trim().max(2000).optional().describe("Notes the client sees."),
    water: z.string().trim().max(100).optional(),
  }),
  prepare_meeting: z.object({
    client_id: uuid,
    purpose: z.string().trim().min(2).max(200).describe('What the meeting is for, in plain words ("Progress review", "Westerns game plan", "Onboarding"). It names the meeting and picks its presentation.'),
    event_key: z.string().trim().min(1).max(120).optional().describe("When it's about a meet or a dated goal: its event key from the meetings lookup (mode upcoming). Never guess one."),
    format: z.enum(["call", "touch_base"]).default("call").describe("call: a full meeting. touch_base: a 10 minute check."),
    minutes: z.number().int().min(5).max(120).optional().describe("How long the call is. Leave out for the usual length."),
    priorities: z.array(z.string().trim().min(1).max(300)).max(8).optional().describe("The coach's own priorities for it, in their words. Never invent one."),
    coach_notes: z.string().trim().max(2000).optional().describe("Private notes for the coach. The client never sees them."),
    pt_session_id: uuid.optional().describe("A call already booked for this client that has no meeting yet (booking id from the meetings lookup)."),
    suggestion_id: uuid.optional().describe("A suggested meeting from the meetings lookup (mode suggested): the meeting already built for it is used."),
    template: z.enum(MEETING_TEMPLATE_KEYS).optional().describe("Only when the coach asks for a different presentation than the purpose gives."),
  }),
  book_meeting: z
    .object({
      client_id: uuid,
      host_coach_id: uuid.describe("Who hosts the call: a coach id from the meetings lookup (mode booking). Always named. A coach hosts their own calls; only the admin books one another coach hosts."),
      date: ymd.describe("The day, in the host's time zone (the meetings lookup says which)."),
      time: hm.describe("The start, in the host's time zone."),
      minutes: z.number().int().min(5).max(120),
      method: z.enum(["meet", "phone", "in_person", "custom"]).describe("meet: Google Meet (only when the lookup says Meet is available for that host). phone: a phone call. in_person: in person. custom: the coach's own video link."),
      join_url: z.string().trim().max(500).optional().describe("For custom: the https link. Leave out to use the host's saved link."),
      location: z.string().trim().max(300).optional().describe("For in_person: where. Leave out to use the host's saved place."),
      phone_direction: z.enum(["coach_calls", "client_calls"]).optional().describe("For phone: who calls whom. Leave out for the host's usual way."),
      purpose: z.string().trim().max(200).optional().describe("What the call is for, in plain words."),
      session_id: uuid.optional().describe("A prepared meeting with no booking yet (meeting id from the lookup), to put on this call."),
      suggestion_id: uuid.optional().describe("The suggested meeting this books, when it came from one."),
      form_id: uuid.optional().describe("A form from coach_forms to send for the meeting once it's booked. Leave out for none."),
      note: z.string().trim().max(1000).optional().describe("A note the client sees on the booking, in the coach's voice."),
    })
    .superRefine((p, ctx) => {
      if (p.method === "custom" && p.join_url && !/^https:\/\//i.test(p.join_url)) ctx.addIssue({ code: "custom", message: "join_url has to start with https://" });
    }),
  send_meeting_form: z.object({
    session_id: uuid.describe("The meeting (meeting id from the meetings lookup)."),
    form_id: uuid.optional().describe("A form from coach_forms (library mode). Leave out for the meeting's own pre-call questions, which ask only what their records can't tell."),
    note: z.string().trim().max(600).optional().describe("A short line to them with the form, in the coach's voice."),
    required: z.boolean().optional().describe("Only when the coach says it's needed before the meeting."),
  }),
  link_booking_to_meeting: z.object({
    session_id: uuid.describe("A prepared meeting with no booking yet (meeting id from the meetings lookup)."),
    pt_session_id: uuid.describe("The same client's call that's already booked (booking id from the meetings lookup)."),
  }),
  link_openipf: z.object({
    client_id: uuid,
    url: z
      .string()
      .trim()
      .max(200)
      .regex(/(openipf|openpowerlifting)\.org\/u\/[a-z0-9]+/i, "An openipf.org/u/… or openpowerlifting.org/u/… profile link")
      .describe("Their profile link from the openipf lookup, e.g. https://www.openipf.org/u/marcasugui."),
  }),
} as const;

export type CleoActionKind = keyof typeof CLEO_ACTION_PARAMS;
export type CleoActionParams<K extends CleoActionKind> = z.infer<(typeof CLEO_ACTION_PARAMS)[K]>;

export const CLEO_ACTION_KINDS = Object.keys(CLEO_ACTION_PARAMS) as CleoActionKind[];

export function isCleoActionKind(v: unknown): v is CleoActionKind {
  return typeof v === "string" && (CLEO_ACTION_KINDS as string[]).includes(v);
}

/** Card heading and the tool description Cleo sees. */
export const CLEO_ACTION_INFO: Record<CleoActionKind, { title: string; tool: string }> = {
  approve_goal_target: { title: "Review goal target", tool: "Approve or edit an EXISTING measurable goal through the coach's goal ledger. First read goals for exact client, goal ID, version and source; read meetings for discussion if requested. Provide the precise weight and explicit unit, never infer a missing unit or choose an arbitrary end of a range; ask the coach if ambiguous. Preserve an approved goal's current visibility unless explicitly changed; keep new approvals private unless sharing is requested. This is a goal target, NOT a confirmed platform attempt. Nothing changes until approved." },
  recover_meeting_goals: { title: "Recover meeting goals", tool: "Read an existing completed meeting's saved analysis again to recover missing goal proposals. First use meetings to get its exact client and session ID. Creates proposals only, never approves or changes attempts." },
  update_client_identity: { title: "Update client name", tool: "Actually update a client's profile identity (first and last name, or preferred name). Use when staff ask to correct a name, including from a client competition document. Read the selected client's file and the named source first; for a saved competition file use competition_file_evidence and supply its source_id and exact supporting source_quote. Never infer a missing surname or guess a client ID. For a full name supply both verified name parts, preserving the preferred nickname unless explicitly asked to change it. If name parts or identity are ambiguous, ask. Do not use for login email, password, permissions or account status." },
  update_meet_from_attachment: { title: "Update competition logistics", tool: "Update the existing competition record from a schedule attachment. First resolve the exact client and competition using competition_intake_matches. Never guess an ID, never use a coach note instead, omit uncertain fields, and flag conflicting existing values before confirming. Times are local 24-hour HH:MM. If multiple accounts or meets match, ask the coach to choose." },
  create_task: { title: "Add a task", tool: "Add a task to the team board." },
  complete_task: { title: "Complete a task", tool: "Mark a task on the team board done (task ids are in OPEN TASKS)." },
  manage_program_template: { title: "Manage a library program", tool: "Rename, duplicate, archive (Cleo's delete: it can be restored), restore or change the sharing of a program in the coaching library (ids from program_templates, archived ones with include_archived). Only the program's owner changes its sharing or archives it; a team-shared program can be renamed or copied by any coach. A copy is private to whoever made it. Sharing never touches clients' programs or anyone's existing copies. For what's inside a program, use Adjust program in the program builder." },
  update_task: { title: "Edit a task", tool: "Change a task on the team board: its title, notes or due date (task ids are in OPEN TASKS). Only the fields given change." },
  update_cleo_settings: { title: "Change Cleo's settings", tool: "Change your own settings in the Control Center when the admin asks: answer style, behaviour, proactive suggestions, or the business knowledge you follow (add, edit by id, remove by id; ids from cleo_settings). Only what they asked for. It never changes who has Cleo, what's switched off, what runs without asking or the model. Saved as a new version they can restore." },
  remember: { title: "Remember this", tool: "Save one lasting decision, preference or rule to your long-term memory so it carries into every future conversation (the admin sees and edits every memory). Never a client's private details: those go in their file." },
  forget_memory: { title: "Forget a memory", tool: "Archive one long-term memory (ids from cleo_settings) when it's wrong or out of date. It can be restored from the Control Center." },
  send_message: { title: "Send a message", tool: "Send a client a message in their coach thread now, from the coach account. Write it in the coach's voice, ready to send." },
  schedule_message: { title: "Schedule a message", tool: "Schedule a message to a client's coach thread for a date and time (business time zone)." },
  add_client_note: { title: "Add a coach note", tool: "Add a note to a client's file (staff only; the client never sees it)." },
  mark_check_ins_reviewed: { title: "Mark check-ins reviewed", tool: "Close everything waiting for review for one client (check-ins, forms, Review Due)." },
  record_payment: { title: "Record a payment", tool: "Record one payment a client made another way than Stripe (an e-transfer, cash, a cheque) on one of their purchases: the amount received, tax included, how and when. It's added to their Billing, the books and GST/HST like any payment; what's paid and owed follow from it (there is no setting a status or a total by hand). Purchase ids come from the purchases lookup. Never for a card payment through Stripe: those record themselves." },
  send_payment_link: { title: "Send a payment link", tool: "Send a client the payment link for an existing purchase by email or text." },
  book_appointment: { title: "Book an appointment", tool: "Book an appointment on the calendar (business time zone), optionally with a client and a video call." },
  assign_program_template: { title: "Assign a program", tool: "Put a client on a program template from the library, starting on a date. Its workouts land on their committed training days." },
  build_program: { title: "Build a program", tool: "Build a new training block for a client from scratch: weeks, days, and library exercises with prescriptions and weekly progression. Hidden from the client unless publish is true." },
  edit_program_day: { title: "Edit a workout", tool: "Change one program day: update prescriptions, swap or add library exercises, remove rows. Use this to add an exercise to a workout they already have (e.g. 'add calf raises at the end of today's workout': op add, scope this, on today's day id). Can carry the change into the same day in later weeks." },
  edit_program_days: { title: "Edit workouts", tool: "Change several program days in one card: any mix of update, swap, add and remove on each day, e.g. 'remove all deadlifts from week 3' (a remove on every week-3 row that's a deadlift), 'cut every back-off set by 10%' (an update with the new load on each of those rows, worked out from program_detail), or the same change across all four weeks. Days the client started or logged are left as trained. For one day, edit_program_day." },
  edit_block: { title: "Change a block", tool: "Rename, duplicate or reorder a client's training block, change its dates, or add or remove weeks. Use it for whole-block changes; exercises and prescriptions are edit_program_day / edit_program_days." },
  delete_block: { title: "Delete a block", tool: "Delete a client's training block (any status: draft, upcoming, active or done). A block with logged workouts is archived instead, so every logged set, PR and finished workout stays in their history. For their current block, name a replacement_block_id when the coach chose one, else they're left without an active block. It can be undone from program history. To replace it with a new block, also propose build_program." },
  add_workout: { title: "Add a workout", tool: "Add a separate, extra session on a date (a second workout that day, or a day they had nothing). Never use it to add exercises to a workout they already have; that's edit_program_day." },
  remove_workout: { title: "Delete a workout", tool: "Delete a workout card from a client's calendar. An extra workout card (custom, e.g. one added with add_workout) is deleted completely with its exercises; a regular program day is only taken off the calendar (it stays in the block). Use this when they want a whole workout card gone, not edit_program_day (removing its exercises leaves an empty card). Never for a workout that was started or logged. It can be undone." },
  publish_program: { title: "Publish a program", tool: "Make a block visible to the client (publish) or hide it." },
  move_workout: { title: "Move a workout", tool: "Move a client's workout to another date: by its workout id when training_program lists one, else by its day id (a workout dated on the program itself). Never one that was started or logged." },
  correct_logged_exercise: { title: "Fix a logged exercise", tool: "Correct which exercise a client actually did on a day they already logged (e.g. they did barbell bench instead of the dumbbell incline). Only the exercise changes; every logged set (load, reps, RPE) stays exactly as entered." },
  restore_program_version: { title: "Undo a change", tool: "Undo one of the program or nutrition changes in a client's program history (version ids from program_history): puts days, exercises, dates, visibility or targets back the way they were. Days the client has since started or logged stay as trained." },
  set_nutrition_targets: { title: "Update nutrition", tool: "Set a client's nutrition targets: calories and macros for each day type, plus phase and notes. Replaces their current day list (or creates their first targets)." },
  prepare_meeting: { title: "Prepare a meeting", tool: "Prepare a client meeting: its plan and its presentation, made from their records. First read meetings (mode upcoming, or suggested) for their event keys, calls already booked and suggestions. Use pt_session_id when the call is already booked and has no meeting, suggestion_id when it comes from a suggestion. Books nothing and sends nothing; booking is book_meeting, after this card is done." },
  book_meeting: { title: "Book a call", tool: "Book a client call: a General Call (never training, never a session credit), with the host coach always named, a day and time in the host's time zone, a length, and how it happens (Google Meet, phone, in person or the coach's own link). First read meetings (mode booking) for the hosts, whether Meet is available for each, their open times and prepared meetings with no booking. Never offer Meet for a host the lookup says can't have it, or a time that's passed. Its meeting is made with it, or a prepared one is put on it (session_id); a form can go with it (form_id). The Meet link comes from Google after it's booked: never say it exists until the done card does." },
  send_meeting_form: { title: "Send a form for a meeting", tool: "Send a client a form for one meeting, in their coach chat, tracked on the meeting: the meeting's own pre-call questions (leave form_id out) or any form in the coach's library (form_id from coach_forms). Read meetings (mode detail) first so a form already sent or linked isn't sent twice." },
  link_booking_to_meeting: { title: "Put a meeting on a call", tool: "Put a meeting that's already prepared (no booking yet) on the same client's call that's already booked, so the call uses that plan and presentation. A plan made automatically for the call steps aside; one the coach worked on never does. Read meetings (mode upcoming) for both ids first." },
  link_openipf: { title: "Link OpenIPF", tool: "Link a coaching client's OpenIPF (or OpenPowerlifting) profile to their account: their meets come in, stay synced every day, and go in the Hall of Strength. Only a profile the openipf lookup found or the person gave you; never a guess. It can be removed and added back from their profile." },
};

/**
 * What a card needs from the person who asks for it. Never from whoever
 * approves it: the owner's OK only authorizes a request; it never lends the
 * owner's identity or rights to it (20270507093000_cleo_actions_run_as_requester.sql).
 *
 * - "tasks": the team task board (the admin, an active coach, a role with tasks.manage).
 * - "library": the coaching program library: the admin or a coach, on what RLS lets them change.
 * - "client": coaching work on one client: the admin, or that client's own coach.
 * - "payments.record" / "payments.request": money. The admin, or a role holding the
 *   permission (the finance login). Never a coach, with or without approval.
 * - "owner": the admin only, run as themselves.
 */
export type ActionNeed = "tasks" | "library" | "client" | "payments.record" | "payments.request" | "owner";

export type ActionRule = {
  need: ActionNeed;
  /**
   * Runs as the coach with the service role (runClaimed → requesterActor):
   * the coach's role and the client's assignment are checked again, and every
   * row names the coach. False when it runs through the app's request-bound
   * server functions, which act as whoever's session calls them.
   */
  approvable: boolean;
  /**
   * A coach does it themselves on their own client, with their own session
   * (the same writes and RLS as the app's buttons), checked to be that
   * client's coach when it's offered and again when it runs.
   */
  coachRuns?: boolean;
};

export const CLEO_ACTION_RULES: Record<CleoActionKind, ActionRule> = {
  approve_goal_target: { need: "client", approvable: true },
  recover_meeting_goals: { need: "client", approvable: true },
  update_client_identity: { need: "client", approvable: true },
  update_meet_from_attachment: { need: "client", approvable: true },
  create_task: { need: "tasks", approvable: false },
  complete_task: { need: "tasks", approvable: false },
  update_task: { need: "tasks", approvable: false },
  manage_program_template: { need: "library", approvable: false },
  // Cleo itself: the admin's settings and the business memory.
  update_cleo_settings: { need: "owner", approvable: false },
  remember: { need: "owner", approvable: false },
  forget_memory: { need: "owner", approvable: false },
  send_message: { need: "client", approvable: true },
  schedule_message: { need: "client", approvable: true },
  add_client_note: { need: "client", approvable: true },
  mark_check_ins_reviewed: { need: "client", approvable: true },
  // Program edits: a coach runs them on their own clients with their own session, like the editor's buttons (Dec 2026).
  build_program: { need: "client", approvable: true, coachRuns: true },
  edit_program_day: { need: "client", approvable: true, coachRuns: true },
  edit_program_days: { need: "client", approvable: false, coachRuns: true },
  edit_block: { need: "client", approvable: false, coachRuns: true },
  delete_block: { need: "client", approvable: false, coachRuns: true },
  publish_program: { need: "client", approvable: true, coachRuns: true },
  correct_logged_exercise: { need: "client", approvable: true },
  set_nutrition_targets: { need: "client", approvable: true },
  // Calls & Meetings (cleo-meetings.server.ts): the same Caller-taking operations as the app's
  // buttons, run as the requester (never a request-bound server function), so a coach's card
  // can be approved and then runs as the coach.
  prepare_meeting: { need: "client", approvable: true },
  book_meeting: { need: "client", approvable: true },
  send_meeting_form: { need: "client", approvable: true },
  link_booking_to_meeting: { need: "client", approvable: true },
  // the database's link function checks the person who taps it: the owner's to do himself
  link_openipf: { need: "client", approvable: false, coachRuns: true },
  // These run through server functions bound to the tapper's request (templates,
  // the calendar's scheduled instances, appointments with Google): the owner's.
  // A coach runs these on their own client with their own request, so the server functions check them, not an approver.
  assign_program_template: { need: "client", approvable: false, coachRuns: true },
  add_workout: { need: "client", approvable: false, coachRuns: true },
  remove_workout: { need: "client", approvable: false, coachRuns: true },
  move_workout: { need: "client", approvable: false, coachRuns: true },
  // createAppointment books on the caller's own calendar and checks the client is theirs.
  book_appointment: { need: "client", approvable: false, coachRuns: true },
  restore_program_version: { need: "client", approvable: false, coachRuns: true },
  // payments.record covers money that came in; a refund, cancellation or comp is the owner's call.
  record_payment: { need: "payments.record", approvable: false },
  send_payment_link: { need: "payments.request", approvable: false },
};

/** What doing it takes (stored on the card as `permission`; the server always re-reads the rule by kind). */
export function actionPermission(kind: CleoActionKind, _params?: unknown): ActionPermission {
  return CLEO_ACTION_RULES[kind].need;
}

/**
 * Who's asking. `permissions` are the role permissions of the person's roles
 * other than coach: a coach role never carries money through Cleo.
 */
export type Caller = { isAdmin: boolean; isCoach?: boolean; permissions: readonly string[] };

/** "run": they do it themselves now. "ask_owner": the owner approves, then it runs as them. "not_allowed": never theirs. */
export type ActionRoute = "run" | "ask_owner" | "not_allowed";

export function routeFor(kind: CleoActionKind, caller: Caller): ActionRoute {
  if (caller.isAdmin) return "run";
  const rule = CLEO_ACTION_RULES[kind];
  switch (rule.need) {
    case "tasks":
      return caller.isCoach || caller.permissions.includes("tasks.manage") ? "run" : "not_allowed";
    case "payments.record":
    case "payments.request":
      return caller.permissions.includes(rule.need) ? "run" : "not_allowed";
    case "library":
      return caller.isCoach ? "run" : "not_allowed";
    case "client":
      // A coach does everything about their own clients themselves (Dec 2026): no owner approval.
      return caller.isCoach ? "run" : "not_allowed";
    case "owner":
      return "not_allowed";
  }
}

/** The kinds Cleo offers this person at all. */
export function availableKinds(caller: Caller): CleoActionKind[] {
  return CLEO_ACTION_KINDS.filter((k) => routeFor(k, caller) !== "not_allowed");
}

/** Why a card isn't theirs, in words Cleo can pass on. */
export function notAllowedReason(kind: CleoActionKind, ownerName: string): string {
  switch (CLEO_ACTION_RULES[kind].need) {
    case "payments.record":
    case "payments.request":
      return `Payments are ${ownerName}'s and the finance login's, never a coach's.`;
    case "tasks":
      return "Your role doesn't work the team task board.";
    case "library":
      return "Only the admin and coaches manage the program library.";
    case "client":
      return "That's coaching work on a client, which only the admin or that client's own coach does.";
    case "owner":
      return `Only ${ownerName} can do this one. Do it in the app, or ask ${ownerName}.`;
  }
}

export type CleoActionStatus = "proposed" | "cancelled" | "awaiting_approval" | "declined" | "running" | "done" | "partial" | "failed";

/** A card as the chat shows it. */
export type CleoActionView = {
  /** How careful it has to be (cleo-risk.ts): a sensitive card asks twice. */
  risk: ActionRisk;
  /** It ran on the person's say-so in the chat, without a tap. */
  autoRun: boolean;
  /** Where it is while it runs: real steps from the server, never a timer. */
  steps: TaskStep[] | null;
  startedAt: string | null;
  doneAt: string | null;
  /** The measured usual length of this kind of task (null with too few runs to say). */
  typicalMs: number | null;
  /** What it changed, before → after, from reading the database back. */
  changes: TaskChange[] | null;
  /** What reading the database back found. */
  verification: TaskVerification | null;
  /** A change that isn't a program version, taken back from the card. */
  canUndo: boolean;
  undoneAt: string | null;
  id: string;
  messageId: string | null;
  kind: CleoActionKind;
  title: string;
  summary: string;
  status: CleoActionStatus;
  /** For a proposal: what Confirm does for this person. */
  route: ActionRoute;
  result: string | null;
  error: string | null;
  requestedBy: string;
  requesterName: string | null;
  createdAt: string;
  /** Where to see it once it's done (an in-app /admin path). */
  link: { href: string; label: string } | null;
  /** Done program/nutrition changes: the restore point in program history. */
  undo: { versionId: string; undone: boolean } | null;
};

/** Proposals go stale: the books, the calendar and the thread move on. */
export const PROPOSAL_TTL_MS = 24 * 60 * 60_000;

export function isStale(createdAt: string, now = Date.now()): boolean {
  const t = Date.parse(createdAt);
  return Number.isFinite(t) && now - t > PROPOSAL_TTL_MS;
}

export function statusLabel(status: CleoActionStatus, ownerName: string): string {
  switch (status) {
    case "proposed": return "Waiting for you";
    case "cancelled": return "Cancelled";
    case "awaiting_approval": return `Waiting on ${ownerName}`;
    case "declined": return `${ownerName} said no`;
    case "running": return "Working on it…";
    case "done": return "Done";
    case "partial": return "Partly done";
    case "failed": return "Didn't work";
  }
}
