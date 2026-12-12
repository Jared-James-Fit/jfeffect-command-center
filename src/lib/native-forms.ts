import { copyFormBehavior } from "@/lib/form-connections";
import { competitionFormContext } from "@/lib/competition/attempt-confirmation";
import { isCompetitionForm } from "@/lib/competition/final-meet-prep";
import { supabase } from "@/integrations/supabase/client";
import { sentSinceAsked } from "@/lib/form-request-state";
import { conditionsPass, remapQuestionRefs } from "@/lib/form-logic";
import type { PickedVideo } from "@/lib/video-edit/pick";
import { createVideoSend, videoErrorMessage } from "@/lib/video-edit/pipeline";
import { compressImage } from "@/lib/image-compress";
import { uploadLiftFileToStorage } from "@/lib/lift-video-storage-upload";

const db = supabase as any;

export const NF_QUESTION_TYPES = [
  "short_text",
  "long_text",
  "number",
  "single_choice",
  "multi_choice",
  "dropdown",
  "rating",
  "date",
  "file",
  "video",
  "competitions",
  "ranking",
  "checklist",
  "info",
  "time",
  "slider",
  "image",
  "exercise",
  "sets",
  "signature",
  "acknowledgement",
] as const;
export type NfQuestionType = (typeof NF_QUESTION_TYPES)[number];

export const NF_QUESTION_TYPE_LABEL: Record<NfQuestionType, string> = {
  short_text: "Short text",
  long_text: "Long text",
  number: "Number",
  single_choice: "Single choice",
  multi_choice: "Checkboxes",
  dropdown: "Dropdown",
  rating: "Rating (1–10)",
  date: "Date",
  file: "File upload",
  video: "Video upload",
  competitions: "Competitions (meets)",
  ranking: "Ranking (put in order)",
  checklist: "Checklist (Ready · Still need · N/A)",
  info: "Heading / info text",
  time: "Time",
  slider: "Slider (scale)",
  image: "Photos (camera or library)",
  exercise: "Exercise (from the library)",
  sets: "Sets table (weight · reps · RPE)",
  signature: "Signature",
  acknowledgement: "Acknowledgement (I agree)",
};

/** Answered with a list (value_json), not words or a number. */
export const NF_JSON_TYPES: ReadonlySet<NfQuestionType> = new Set(["multi_choice", "competitions", "ranking", "checklist", "sets", "signature", "acknowledgement"]);

export type NfRecurrence = "none" | "weekly" | "biweekly" | "monthly";
export type NfSubmissionStatus = "in_progress" | "submitted" | "pending_review" | "reviewed";

export type NfKind = "native" | "external";
export type NfOpenStyle = "embed" | "modal" | "new_tab";
export type NfVisibility = "selected" | "all_active_clients";

export type NfForm = {
  id: string;
  title: string;
  description: string | null;
  form_type: string;
  recurrence: NfRecurrence;
  recurrence_day: string | null;
  active: boolean;
  archived: boolean;
  archived_at?: string | null;
  /** "unused" = archived by archive_unused_forms (no submission, send or edit in 60 days); "manual" = by the coach. */
  archived_reason?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  kind: NfKind;
  external_url: string | null;
  button_label: string | null;
  open_style: NfOpenStyle;
  visibility: NfVisibility;
  auto_assign_new_clients: boolean;
  requires_client_identity: boolean;
  popup_enabled?: boolean;
  popup_weekdays?: number[];
  popup_start_time?: string | null;
  popup_end_time?: string | null;
  popup_start_date?: string | null;
  popup_end_date?: string | null;
  /** The login that made it; null = the organization's (form-library.ts). */
  owner_id?: string | null;
  /** A coach's form their colleagues can use too. */
  shared?: boolean;
  /** An organization template: never archived for going unused. */
  is_template?: boolean;
  /** The coach's own grouping in the library ("Powerlifting & Competitions"). */
  category?: string | null;
  /** The athlete can keep changing it after it's sent (a meet checklist). */
  allow_updates?: boolean;
  /** The form's own setup: readiness areas, reminders. */
  settings?: Record<string, unknown> | null;
};

export type NfConditionalRule = {
  question_id: string;
  op: "equals" | "not_equals" | "contains" | "not_contains" | "gt" | "lt" | "is_empty" | "is_not_empty";
  value: string | number;
};

export type NfQuestion = {
  id: string;
  form_id: string;
  order_index: number;
  question_type: NfQuestionType;
  label: string;
  help_text: string | null;
  required: boolean;
  options: string[];
  validation: Record<string, unknown>;
  conditional_logic: {
    show_if?: NfConditionalRule[];
    hide_if?: NfConditionalRule[];
    match?: "all" | "any";
  };
  archived_at?: string | null;
};

export type NfAssignment = {
  id: string;
  form_id: string;
  client_id: string;
  recurrence: "inherit" | NfRecurrence;
  next_due_at: string | null;
  created_at: string;
};

export type NfSubmission = {
  id: string;
  form_id: string;
  client_id: string;
  status: NfSubmissionStatus;
  period_start: string | null;
  competition_id?: string | null;
  started_at: string;
  submitted_at: string | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  created_at: string;
  updated_at: string;
};

export type NfAnswer = {
  id: string;
  submission_id: string;
  question_id: string;
  value_text: string | null;
  value_number: number | null;
  value_json: any;
};

export type NfFile = {
  id: string;
  submission_id: string;
  question_id: string;
  storage_path: string;
  original_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  created_at: string;
};

export type NfReview = {
  id: string;
  submission_id: string;
  reviewer_user_id: string;
  reply_text: string;
  sent_to_messenger_at: string | null;
  message_id: string | null;
  created_at: string;
};

/* -------------------------- Forms -------------------------- */

export async function listForms(opts: { includeArchived?: boolean } = {}) {
  let q = db.from("nf_forms").select("*").order("updated_at", { ascending: false });
  if (!opts.includeArchived) q = q.eq("archived", false);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as NfForm[];
}

export async function getForm(id: string) {
  const { data, error } = await db.from("nf_forms").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data as NfForm | null;
}

export async function upsertForm(input: Partial<NfForm> & { id?: string }) {
  if (input.id) {
    const { error } = await db.from("nf_forms").update(input).eq("id", input.id);
    if (error) throw error;
    return input.id;
  }
  const { data, error } = await db.from("nf_forms").insert(input).select("id").single();
  if (error) throw error;
  return data.id as string;
}

/** Materialize a customized lift request only after the coach finishes the builder. */
export async function createLiftRequestDraft(draft: import("@/lib/lift-request-template").LiftRequestDraft) {
  const { liftRequestQuestions, LIFT_REQUEST_CATEGORY, isExpandableFinalPrepDraft, materializeExpandableFinalPrep } = await import("@/lib/lift-request-template");
  const expandable = isExpandableFinalPrepDraft(draft);
  const questions = liftRequestQuestions(materializeExpandableFinalPrep(draft));
  const id = await upsertForm({
    title: draft.title.trim(),
    description: draft.instructions.trim() || null,
    form_type: "check_in", recurrence: "none", active: false, kind: "native", open_style: "embed",
    visibility: "selected", category: LIFT_REQUEST_CATEGORY, allow_updates: true,
    button_label: "Submit available lifts", requires_client_identity: true, settings: { lift_request: true, ...(expandable ? { dynamic_final_prep: true } : {}) },
  });
  const { error } = await db.from("nf_questions").insert(questions.map(q=>({...q,form_id:id})));
  if (error) {
    // Never activate or send an incomplete draft.
    await db.from("nf_forms").delete().eq("id",id);
    throw error;
  }
  return id;
}

export async function duplicateForm(formId: string) {
  const form = await getForm(formId);
  if (!form) throw new Error("Form not found");
  // A copy is its maker's own draft (the owner is set on insert): everything about
  // the form comes with it but who it's sent to and whether it's a template.
  const newId = await upsertForm({
    title: `${form.title} (copy)`,
    description: form.description ?? undefined,
    ...copyFormBehavior(form),
    recurrence: form.recurrence,
    recurrence_day: form.recurrence_day ?? undefined,
    kind: form.kind,
    external_url: form.external_url ?? undefined,
    button_label: form.button_label ?? undefined,
    open_style: form.open_style,
    requires_client_identity: form.requires_client_identity,
    category: form.category ?? undefined,
    allow_updates: form.allow_updates ?? false,
    active: false,
  });
  const qs = await listQuestions(formId);
  if (qs.length) {
    // New ids up front, so follow-up rules point at the copy's own questions.
    const ids = new Map(qs.map((q) => [q.id, crypto.randomUUID()]));
    const { error: qErr } = await db.from("nf_questions").insert(qs.map((q) => {
      const r = remapQuestionRefs(q, ids);
      const validation = { ...r.validation };
      for (const key of ["meet_prep", "lift_request", "competition_cue", "competition_profile", "plan_key",
        "session_key", "attempt_confirmation", "area"]) delete validation[key];
      if (validation.prefill === "sex") delete validation.prefill;

      return {
        id: ids.get(q.id),
        form_id: newId,
        order_index: q.order_index,
        question_type: q.question_type,
        label: q.label,
        help_text: q.help_text,
        required: q.required,
        options: q.options,
        validation,
        conditional_logic: r.conditional_logic,
      };
    }));
    if (qErr) throw qErr;
  }
  return newId;
}

/**
 * When each form was last used: its latest submission, send in chat,
 * assignment or Fillout entry (nf_form_last_used, staff only). Forms never
 * used are missing from the map.
 */
export async function listFormLastUsed(): Promise<Map<string, string>> {
  const { data, error } = await (db as any).rpc("nf_form_last_used");
  if (error) throw error;
  return new Map(((data ?? []) as Array<{ form_id: string; last_used_at: string | null }>)
    .filter((r) => r.last_used_at)
    .map((r) => [r.form_id, r.last_used_at as string]));
}

export async function deleteForm(id: string) {
  const { error } = await db.from("nf_forms").delete().eq("id", id);
  if (error) throw error;
}

/* -------------------------- Questions -------------------------- */

export async function listQuestions(formId: string) {
  const { data, error } = await db
    .from("nf_questions")
    .select("*")
    .eq("form_id", formId)
    .is("archived_at", null)
    .order("order_index", { ascending: true });
  if (error) throw error;
  return (data ?? []) as NfQuestion[];
}

export async function upsertQuestion(input: Partial<NfQuestion> & { form_id: string; id?: string }) {
  if (input.id) {
    const { error } = await db.from("nf_questions").update(input).eq("id", input.id);
    if (error) throw error;
    return input.id;
  }
  const { data, error } = await db.from("nf_questions").insert(input).select("id").single();
  if (error) throw error;
  return data.id as string;
}

export async function deleteQuestion(id: string) {
  // Soft-archive so historical submissions keep the original label/type/answer readable.
  const { error } = await db
    .from("nf_questions")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

export async function listQuestionsIncludingArchived(formId: string) {
  const { data, error } = await db
    .from("nf_questions")
    .select("*")
    .eq("form_id", formId)
    .order("order_index", { ascending: true });
  if (error) throw error;
  return (data ?? []) as NfQuestion[];
}

export async function reorderQuestions(updates: { id: string; order_index: number }[]) {
  await Promise.all(
    updates.map((u) => db.from("nf_questions").update({ order_index: u.order_index }).eq("id", u.id)),
  );
}

/* -------------------------- Assignments -------------------------- */

export async function listAssignments(formId: string) {
  const { data, error } = await db
    .from("nf_assignments")
    .select("*, clients:client_id(id, full_name, email)")
    .eq("form_id", formId);
  if (error) throw error;
  return data ?? [];
}

export async function assignFormToClient(formId: string, clientId: string) {
  const { error } = await db
    .from("nf_assignments")
    .upsert({ form_id: formId, client_id: clientId }, { onConflict: "form_id,client_id" });
  if (error) throw error;
}

export async function unassignForm(formId: string, clientId: string) {
  const { error } = await db
    .from("nf_assignments")
    .delete()
    .eq("form_id", formId)
    .eq("client_id", clientId);
  if (error) throw error;
}

export async function listFormsForClient(clientId: string) {
  const { data: client, error: clientErr } = await db
    .from("clients")
    .select("id, status, archived")
    .eq("id", clientId)
    .maybeSingle();
  if (clientErr) throw clientErr;
  if (!client || client.archived) return [];

  // Forms assigned directly to this client
  const { data: assignedRows, error: aErr } = await db
    .from("nf_assignments")
    .select("form:form_id(*)")
    .eq("client_id", clientId);
  if (aErr) throw aErr;
  const assigned = ((assignedRows ?? []).map((r: any) => r.form).filter(Boolean) as NfForm[]);

  const activeForBroadcast = ["Active", "New Client"].includes(client.status ?? "Active");
  let broadcast: NfForm[] = [];
  if (activeForBroadcast) {
    // Forms broadcast to all active coaching clients (no individual assignment needed)
    const { data: broadcastRows, error: bErr } = await db
      .from("nf_forms")
      .select("*")
      .eq("visibility", "all_active_clients")
      .eq("active", true)
      .eq("archived", false);
    if (bErr) throw bErr;
    broadcast = (broadcastRows ?? []) as NfForm[];
  }

  const map = new Map<string, NfForm>();
  for (const f of [...assigned, ...broadcast]) {
    if (f.active && !f.archived) map.set(f.id, f);
  }
  return Array.from(map.values()).sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Pick the form that represents the client's weekly check-in. Heuristic:
 * the first form with `recurrence === "weekly"`; otherwise the first form
 * whose title contains "weekly" + "check"; otherwise the first form whose
 * title contains "check-in".
 */
export function pickWeeklyCheckInForm(forms: NfForm[]): NfForm | undefined {
  const weekly = forms.find((f) => f.recurrence === "weekly");
  if (weekly) return weekly;
  const t = (f: NfForm) => (f.title ?? "").toLowerCase();
  return (
    forms.find((f) => t(f).includes("weekly") && t(f).includes("check")) ??
    forms.find((f) => t(f).includes("check-in") || t(f).includes("check in"))
  );
}

/**
 * Pick the form that represents the client's nutrition update request.
 * Heuristic: title contains "nutrition" + "update".
 */
export function pickNutritionUpdateForm(forms: NfForm[]): NfForm | undefined {
  const t = (f: NfForm) => (f.title ?? "").toLowerCase();
  return (
    forms.find((f) => t(f).includes("nutrition") && t(f).includes("update")) ??
    forms.find((f) => t(f).includes("nutrition"))
  );
}

/* -------------------------- Bulk assignment helpers -------------------------- */

export async function listActiveCoachingClientIds(): Promise<string[]> {
  const { data, error } = await db
    .from("clients")
    .select("id")
    .eq("archived", false)
    .in("status", ["Active", "New Client"]);
  if (error) throw error;
  return (data ?? []).map((c: any) => c.id);
}

export async function bulkAssignFormToClients(formId: string, clientIds: string[]) {
  if (clientIds.length === 0) return;
  const rows = clientIds.map((cid) => ({ form_id: formId, client_id: cid }));
  const { error } = await db
    .from("nf_assignments")
    .upsert(rows, { onConflict: "form_id,client_id" });
  if (error) throw error;
}

export async function clearAllAssignments(formId: string) {
  const { error } = await db.from("nf_assignments").delete().eq("form_id", formId);
  if (error) throw error;
}

/* -------------------------- External form opens -------------------------- */

export async function recordExternalOpen(form: NfForm, clientId: string) {
  // Create / reuse a submission row so we can track opens + submitted flag.
  return getOrCreateCurrentSubmission(form, clientId);
}

/* -------------------------- Submissions -------------------------- */

export function currentPeriodStart(recurrence: NfRecurrence, day: string | null): string {
  const d = new Date();
  if (recurrence === "weekly" || recurrence === "biweekly") {
    const targetDow = dayToNum(day ?? "Monday");
    const dow = d.getDay();
    const diff = (dow - targetDow + 7) % 7;
    d.setDate(d.getDate() - diff);
  } else if (recurrence === "monthly") {
    d.setDate(1);
  }
  return d.toISOString().slice(0, 10);
}

function dayToNum(day: string): number {
  const map: Record<string, number> = {
    Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3,
    Thursday: 4, Friday: 5, Saturday: 6,
  };
  return map[day] ?? 1;
}

export function getOrCreateCurrentSubmission(form: NfForm, clientId: string): Promise<NfSubmission>;
export function getOrCreateCurrentSubmission(form: NfForm, clientId: string, previewOnly: boolean, requestedCompetitionId?: string | null): Promise<NfSubmission | null>;
export async function getOrCreateCurrentSubmission(form: NfForm, clientId: string, previewOnly = false, requestedCompetitionId?: string | null): Promise<NfSubmission | null> {
  const { data: assignment, error: assignmentError } = await db.from("nf_assignments")
    .select("created_at, updated_at, settings").eq("form_id", form.id).eq("client_id", clientId).maybeSingle();
  if (assignmentError) throw assignmentError;
  const settings = assignment?.settings ?? {};
  const prepForm = isCompetitionForm(form.settings) || !!settings.competition_id || !!settings.prep_competitions;
  const current = settings.competition_id ?? null;
  const competitionId = prepForm ? requestedCompetitionId === undefined ? current : requestedCompetitionId : null;
  if (requestedCompetitionId && requestedCompetitionId !== current &&
      !Object.hasOwn(settings.prep_competitions ?? {}, requestedCompetitionId)) {
    // The original response may still exist even if the general assignment was removed.
    const { data: historical, error } = await db.from("nf_submissions").select("*").eq("form_id", form.id)
      .eq("client_id", clientId).eq("competition_id", requestedCompetitionId).maybeSingle();
    if (error) throw error;
    if (historical) return historical as NfSubmission;
    throw new Error("This request was not assigned for that competition.");
  }
  const period = competitionId || form.recurrence === "none" ? null : currentPeriodStart(form.recurrence, form.recurrence_day);
  const assignedVersion = competitionId ? competitionFormContext(settings, competitionId) : null;
  if (prepForm) {
    if (competitionId) {
      const { data: existing, error: readError } = await db.from("nf_submissions").select("*").eq("form_id", form.id).eq("client_id", clientId).eq("competition_id", competitionId).maybeSingle();
      if (readError) throw readError;
      if (existing) return existing as NfSubmission;
    }
  }
  // A one-off form they were asked for (the Nutrition Update Request): once
  // it's sent it stays sent, shown as submitted, until it's asked for again.
  // A blank copy right after Submit read as "it didn't go through", so people
  // filled it in twice.
  if (!period && !competitionId) {
    const { data: lastRows, error: lastErr } = await db.from("nf_submissions").select("*")
      .eq("form_id", form.id).eq("client_id", clientId).is("competition_id", null)
      .order("created_at", { ascending: false }).limit(1);
    if (lastErr) throw lastErr;
    const asked = assignment;
    const last = lastRows?.[0];
    if (last && last.status !== "in_progress") {
      // A form they keep updating (a meet checklist) stays the same copy when it's sent again
      // (a nudge), until the coach sends it for something new (another meet: settings.new_copy_since).
      if (prepForm) return last as NfSubmission;
      if (form.allow_updates) {
        const fresh = (asked as any)?.settings?.new_copy_since;
        if (!fresh || String(last.created_at) >= String(fresh)) return last as NfSubmission;
      } else if (sentSinceAsked(last, asked)) return last as NfSubmission;
    }
  }
  let q = db.from("nf_submissions").select("*").eq("form_id", form.id).eq("client_id", clientId);
  if (period) q = q.eq("period_start", period);
  else q = q.in("status", ["in_progress"]);
  if (prepForm) q = competitionId ? q.eq("competition_id", competitionId) : q.is("competition_id", null);
  const { data: existing,error:existingErr } = await q.order("created_at", { ascending: false }).limit(1);
  if(existingErr)throw existingErr;
  const found = existing?.[0];
  if (found && (found.status === "in_progress" || form.recurrence !== "none")) return found as NfSubmission;

  if (previewOnly) return null;
  if (form.archived) throw new Error("This form is archived.");

  // Stamp current published form version (if any) onto the submission.
  let formVersionId: string | null = assignedVersion?.version_id ?? null;
  let formVersionNumber: number | null = assignedVersion?.version_number ?? null;
  if (!formVersionId) {
    const { data: versions } = await db.from("nf_form_versions").select("id, version_number")
      .eq("form_id", form.id).order("version_number", { ascending: false }).limit(1);
    formVersionId = versions?.[0]?.id ?? null;
    formVersionNumber = versions?.[0]?.version_number ?? null;
  }

  const { data: created, error } = await db
    .from("nf_submissions")
    .insert({
      form_id: form.id,
      client_id: clientId,
      period_start: period,
      status: "in_progress",
      form_version_id: formVersionId,
      form_version_number: formVersionNumber,
      ...(competitionId ? {competition_id:competitionId} : {}),
    })
    .select("*")
    .single();
  if (error?.code === "23505" && competitionId) {
    const {data: winner, error: retryError} = await db.from("nf_submissions").select("*").eq("form_id", form.id).eq("client_id",clientId).eq("competition_id",competitionId).single();
    if (retryError) throw retryError;
    return winner as NfSubmission;
  }
  if (error) throw error;
  return created as NfSubmission;
}

export async function listSubmissionsForClient(clientId: string) {
  const { data, error } = await db
    .from("nf_submissions")
    .select("*, form:form_id(*)")
    .eq("client_id", clientId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function listAllSubmissionsForReview(opts: { status?: NfSubmissionStatus } = {}) {
  let q = db
    .from("nf_submissions")
    .select("*, form:form_id(id,title,recurrence), client:client_id(id,full_name,profile_picture_url)")
    .order("submitted_at", { ascending: false, nullsFirst: false })
    .order("updated_at", { ascending: false });
  if (opts.status) q = q.eq("status", opts.status);
  const { data, error } = await q;
  if (error) throw error;
  return data ?? [];
}

export async function getSubmission(id: string) {
  const { data, error } = await db
    .from("nf_submissions")
    .select("*, form:form_id(*), client:client_id(id,full_name,user_id,profile_picture_url)")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function submitSubmission(id: string) {
  const { error } = await db
    .from("nf_submissions")
    .update({ status: "pending_review", submitted_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

export async function markReviewed(id: string, userId: string) {
  const { error } = await db
    .from("nf_submissions")
    .update({ status: "reviewed", reviewed_at: new Date().toISOString(), reviewed_by: userId })
    .eq("id", id);
  if (error) throw error;
}

/* -------------------------- Answers -------------------------- */

export async function listAnswers(submissionId: string) {
  const { data, error } = await db.from("nf_answers").select("*").eq("submission_id", submissionId);
  if (error) throw error;
  return (data ?? []) as NfAnswer[];
}

export async function upsertAnswer(input: {
  submission_id: string;
  question_id: string;
  value_text?: string | null;
  value_number?: number | null;
  value_json?: any;
}) {
  const { error } = await db.from("nf_answers").upsert(
    {
      submission_id: input.submission_id,
      question_id: input.question_id,
      value_text: input.value_text ?? null,
      value_number: input.value_number ?? null,
      value_json: input.value_json ?? null,
    },
    { onConflict: "submission_id,question_id" },
  );
  if (error) throw error;
}

/* -------------------------- Files -------------------------- */

export async function listFiles(submissionId: string) {
  const { data, error } = await db.from("nf_files").select("*").eq("submission_id", submissionId);
  if (error) throw error;
  return (data ?? []) as NfFile[];
}

/**
 * A check-in video: only the part picked in the trimmer goes, shrunk on the
 * phone when that pays, uploaded resumably and checked by the server (it's for
 * the coach: up to 10 minutes). Other files upload as they are.
 */
async function putFormFile(stem: string, file: File, video: PickedVideo | null | undefined, userId: string): Promise<{ path: string; type: string; size: number }> {
  if (video) {
    const send = createVideoSend({ file: video.file, info: video.info, canEncode: video.canEncode, trim: video.trim, context: "coach", bucket: "form-uploads", userId, stem });
    try {
      const sent = await send.run();
      return { path: sent.path, type: sent.file.type || "video/mp4", size: sent.file.size };
    } catch (e) {
      throw new Error(videoErrorMessage(e));
    }
  }
  // A phone photo is shrunk to the size progress photos use (a 4-12 MB camera
  // original becomes a few hundred KB); anything else goes as it is. The shared
  // uploader retries a dropped connection and marks the file cacheable for a year.
  const shrunk = await compressImage(file, { maxDimension: 1800, quality: 0.82 });
  const send = shrunk instanceof File ? shrunk : new File([shrunk], file.name, { type: shrunk.type || file.type });
  const ext = send.name.split(".").pop() || "bin";
  const path = `${stem}.${ext}`;
  const up = await uploadLiftFileToStorage({ file: send, userId, bucket: "form-uploads", path });
  return { path: up.path, type: up.mimeType, size: up.sizeBytes };
}

export async function uploadFormFile(opts: {
  clientId: string;
  submissionId: string;
  questionId: string;
  file: File;
  /** A video picked through pickVideo (its trimmed part goes). */
  video?: PickedVideo | null;
}) {
  const { data: auth } = await supabase.auth.getUser();
  const up = await putFormFile(`${opts.clientId}/${opts.submissionId}/${opts.questionId}-${Date.now()}`, opts.file, opts.video, auth.user?.id ?? opts.clientId);
  const path = up.path;
  const { error } = await db.from("nf_files").insert({
    submission_id: opts.submissionId,
    question_id: opts.questionId,
    storage_path: path,
    original_name: opts.file.name,
    mime_type: up.type,
    size_bytes: up.size,
  });
  if (error) {
    // Roll back the orphan storage object if the DB row insert was rejected.
    await supabase.storage.from("form-uploads").remove([path]).catch(() => {});
    throw error;
  }
}

export async function getFileSignedUrl(storagePath: string) {
  const { data, error } = await supabase.storage
    .from("form-uploads")
    .createSignedUrl(storagePath, 60 * 60);
  if (error) throw error;
  return data.signedUrl;
}

/**
 * Verify the current user owns the file's submission and that the submission
 * is still editable. Returns the file row + storage_path on success.
 * Throws on missing ownership, missing record, or locked submission.
 */
async function assertEditableOwnedFile(fileId: string): Promise<NfFile> {
  const { data, error } = await db
    .from("nf_files")
    .select("id, storage_path, submission_id, question_id, original_name, mime_type, size_bytes, created_at, submission:submission_id(status, client:client_id(user_id))")
    .eq("id", fileId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("File not found or you don't have access");
  const sub = (data as any).submission;
  const ownerUserId = sub?.client?.user_id;
  const { data: auth } = await supabase.auth.getUser();
  if (!auth?.user?.id || ownerUserId !== auth.user.id) {
    throw new Error("You can only modify files you uploaded");
  }
  if (sub?.status && sub.status !== "in_progress") {
    throw new Error("This submission is locked — files can no longer be changed");
  }
  return data as NfFile;
}

export async function removeFormFile(fileId: string) {
  const file = await assertEditableOwnedFile(fileId);
  // Delete the DB row first (RLS re-enforces ownership). Only purge storage
  // after the row is gone so a failure can't leave the DB pointing at a
  // missing object.
  const { error: delErr } = await db.from("nf_files").delete().eq("id", file.id);
  if (delErr) throw delErr;
  await supabase.storage.from("form-uploads").remove([file.storage_path]).catch(() => {});
}

export async function replaceFormFile(opts: {
  fileId: string;
  clientId: string;
  file: File;
  video?: PickedVideo | null;
}) {
  const old = await assertEditableOwnedFile(opts.fileId);
  const { data: auth } = await supabase.auth.getUser();
  const up = await putFormFile(`${opts.clientId}/${old.submission_id}/${old.question_id}-${Date.now()}`, opts.file, opts.video, auth.user?.id ?? opts.clientId);
  const path = up.path;

  // Update the existing row in place (no duplicate rows).
  const { error: updErr } = await db
    .from("nf_files")
    .update({
      storage_path: path,
      original_name: opts.file.name,
      mime_type: up.type,
      size_bytes: up.size,
    })
    .eq("id", opts.fileId);
  if (updErr) {
    await supabase.storage.from("form-uploads").remove([path]).catch(() => {});
    throw updErr;
  }

  // Purge the previous storage object only after the DB commit succeeded.
  if (old.storage_path && old.storage_path !== path) {
    await supabase.storage.from("form-uploads").remove([old.storage_path]).catch(() => {});
  }
}

/* -------------------------- Reviews -------------------------- */

export async function getReview(submissionId: string) {
  const { data, error } = await db
    .from("nf_reviews")
    .select("*")
    .eq("submission_id", submissionId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as NfReview | null;
}

export async function createReview(input: {
  submissionId: string;
  reviewerUserId: string;
  replyText: string;
}) {
  const { data, error } = await db
    .from("nf_reviews")
    .insert({
      submission_id: input.submissionId,
      reviewer_user_id: input.reviewerUserId,
      reply_text: input.replyText,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data as NfReview;
}

export async function markReviewMessenged(reviewId: string, messageId: string) {
  const { error } = await db
    .from("nf_reviews")
    .update({ sent_to_messenger_at: new Date().toISOString(), message_id: messageId })
    .eq("id", reviewId);
  if (error) throw error;
}

/* -------------------------- Helpers -------------------------- */

export function statusLabel(s: NfSubmissionStatus | "not_started"): string {
  switch (s) {
    case "not_started": return "Not Started";
    case "in_progress": return "In Progress";
    case "submitted": return "Submitted";
    case "pending_review": return "Pending Review";
    case "reviewed": return "Reviewed";
  }
}

export function statusTone(s: NfSubmissionStatus | "not_started") {
  switch (s) {
    case "not_started": return "border-border text-muted-foreground bg-muted/30";
    case "in_progress": return "border-warning/30 text-warning bg-warning/10";
    case "submitted":
    case "pending_review": return "border-primary/30 text-primary bg-primary/10";
    case "reviewed": return "border-emerald-500/30 text-emerald-600 bg-emerald-500/10";
  }
}

export function shouldShowQuestion(q: NfQuestion, answers: Record<string, NfAnswer | undefined>): boolean {
  // One reading for questions and checklist items (form-logic.ts).
  return conditionsPass(q.conditional_logic as any, answers);
}

/* -------------------------- Versions -------------------------- */

export type NfFormVersion = {
  id: string;
  form_id: string;
  version_number: number;
  form_snapshot: any;
  questions_snapshot: NfQuestion[];
  change_reason: string | null;
  created_at: string;
  created_by: string | null;
};

export async function listFormVersions(formId: string) {
  const { data, error } = await db
    .from("nf_form_versions")
    .select("*")
    .eq("form_id", formId)
    .order("version_number", { ascending: false });
  if (error) throw error;
  return (data ?? []) as NfFormVersion[];
}

export async function getFormVersion(versionId: string) {
  const { data, error } = await db
    .from("nf_form_versions").select("*").eq("id", versionId).maybeSingle();
  if (error) throw error;
  return data as NfFormVersion | null;
}

/**
 * Validate a conditional-logic config against the question set.
 * Returns null on success, otherwise a human-readable error message.
 */
export function validateConditionalLogic(
  question: NfQuestion,
  allQuestions: NfQuestion[],
): string | null {
  const cl = question.conditional_logic ?? {};
  const rules = [...(cl.show_if ?? []), ...(cl.hide_if ?? [])];
  if (rules.length === 0) return null;

  const byId = new Map(allQuestions.map((q) => [q.id, q]));
  const myIndex = allQuestions.findIndex((q) => q.id === question.id);

  for (const r of rules) {
    if (!r.question_id) return "Select a source question for every rule.";
    if (r.question_id === question.id) return "A question cannot reference itself.";
    const src = byId.get(r.question_id);
    if (!src) return "A rule references a question that no longer exists.";
    if (src.archived_at) return `Rule source "${src.label}" has been deleted/archived.`;
    const srcIndex = allQuestions.findIndex((q) => q.id === src.id);
    if (srcIndex > myIndex && myIndex >= 0) {
      return `Rule source "${src.label}" appears AFTER this question — it must come before.`;
    }
    // Circular: walk the dependency graph from src.
    const seen = new Set<string>([question.id]);
    const stack = [src.id];
    while (stack.length) {
      const cur = stack.pop()!;
      if (seen.has(cur)) return "Circular conditional reference detected.";
      seen.add(cur);
      const q2 = byId.get(cur);
      if (!q2) continue;
      const more = [
        ...(q2.conditional_logic?.show_if ?? []),
        ...(q2.conditional_logic?.hide_if ?? []),
      ];
      for (const rr of more) if (rr.question_id) stack.push(rr.question_id);
    }
    if (["gt", "lt"].includes(r.op) && Number.isNaN(Number(r.value))) {
      return `Operator "${r.op}" needs a numeric value.`;
    }
    if (["is_empty", "is_not_empty"].includes(r.op)) continue;
    if (r.value === "" || r.value == null) return "Every rule needs a value.";
  }
  return null;
}