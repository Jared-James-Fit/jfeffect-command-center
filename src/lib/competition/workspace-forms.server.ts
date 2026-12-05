import { ATTEMPT_CONFIRMATION_FORM, ATTEMPT_CONFIRMATION_QUESTION, competitionFormContext, confirmationSchema, isAssignedToCompetition, reviewFeedback, type SharedAttempts, type ReviewPrompt } from "./attempt-confirmation";
import { athleteGameplan, LIFTS, readGameplan } from "./gameplan";
import { clock } from "./event-timeline";
import { OBJECTIVE_LABEL } from "./types";
import { readRules } from "./rules";

type Db = any;

export type ReviewSelection = { versionId: string | null; workingPlan?: unknown };

export type MeetReviewAvailability = {
  reason: string;
  recovery: "retry" | "account" | null;
};

export async function meetReviewAvailability(sb: Db, meet: { status: string; sport?: string | null }, hasLogin: boolean): Promise<MeetReviewAvailability | null> {
  if (meet.status !== "upcoming") return { reason: "This competition is closed. Reopen it to send a review.", recovery: null };
  if (meet.sport && meet.sport !== "powerlifting") return { reason: "Attempt and warm-up reviews are available for powerlifting meets.", recovery: null };
  if (!hasLogin) return { reason: "The athlete needs an account to receive the review in Messenger.", recovery: "account" };

  const { data: form, error } = await sb.from("nf_forms")
    .select("id,archived,kind,recurrence,visibility,settings").eq("id", ATTEMPT_CONFIRMATION_FORM).maybeSingle();
  if (error) throw new Error(error.message);
  if (!form) return { reason: "Meet Prep Review is missing from the database. The competition forms update needs to be applied.", recovery: "retry" };
  if (form.archived) return { reason: "Meet Prep Review is archived. Restore it in Forms, then check again.", recovery: "retry" };
  if (form.kind !== "native" || form.recurrence !== "none" || form.visibility !== "selected" || form.settings?.attempt_confirmation !== true) {
    return { reason: "The Meet Prep Review registration is incomplete. Restore the system form settings, then check again.", recovery: "retry" };
  }
  const [question, submission, briefing] = await Promise.all([
    sb.from("nf_questions").select("id").eq("id", ATTEMPT_CONFIRMATION_QUESTION).eq("form_id", form.id).is("archived_at", null).maybeSingle(),
    sb.from("nf_submissions").select("competition_review").limit(0),
    sb.from("competition_gameplans").select("shared_at,briefing_snapshot").limit(0),
  ]);
  if (question.error) throw new Error(question.error.message);
  const workflowError = submission.error ?? briefing.error;
  if (!question.data || ["42703", "PGRST204"].includes(workflowError?.code)) {
    return { reason: "The Meet Prep Review database update is incomplete. Apply the competition forms update, then check again.", recovery: "retry" };
  }
  if (workflowError) throw new Error(workflowError.message);
  return null;
}


export async function sendCompetitionNativeForm(sb: Db, input: {
  competitionId: string; clientId: string; formId: string; actor: string;
  meet: { name: string; date: string; weight_class?: string | null; clean_sport_needed?: boolean };
  reminders?: boolean | null; chatNote?: string | null; selection?: ReviewSelection;
}) {
  const { competitionId, clientId, formId, actor, meet, reminders, chatNote } = input;
  const prior = await sb.from("messages").select("id").eq("client_id", clientId).eq("is_internal_note", false)
    .contains("attachments", JSON.stringify([{ kind: "form_request", form_id: formId, competition_id: competitionId }])).limit(1).maybeSingle();
  if (prior.error) throw new Error(prior.error.message);
  if (prior.data) return false;
  if (formId === ATTEMPT_CONFIRMATION_FORM) {
    const { data: assignment, error } = await sb.from("nf_assignments").select("settings").eq("form_id", formId).eq("client_id", clientId).maybeSingle();
    if (error) throw new Error(error.message);
    if (isAssignedToCompetition(assignment?.settings, competitionId)) return false;
  }
  const strategy = formId === ATTEMPT_CONFIRMATION_FORM ? await captureAttemptStrategy(sb, competitionId, actor, false, input.selection) : null;
  const { data, error } = await sb.rpc("competition_send_native_form", {
    _competition: competitionId, _client: clientId, _form: formId, _actor: actor, _meet: meet,
    _reminders: reminders ?? null, _strategy: strategy, _chat_note: chatNote ?? null,
  }).single();
  if (error) {
    if (["PGRST202", "42883"].includes(error.code) && formId === ATTEMPT_CONFIRMATION_FORM)
      throw new Error("The competition form delivery function is missing. Apply the competition forms update, then check again.");
    throw new Error(error.message);
  }
  if (data.message_id) {
    const { data: posted } = await sb.from("messages")
      .select("id,client_id,sender_id,sender_role,body,attachments,is_internal_note").eq("id", data.message_id).maybeSingle();
    if (posted) {
      const { pushNewMessage } = await import("@/lib/push/message-push.server");
      await pushNewMessage(sb, posted).catch(() => undefined);
    }
  }
  return !!data.sent;
}

export async function captureAttemptStrategy(sb: Db, competitionId: string, actor: string, preview = false, selection?: ReviewSelection): Promise<SharedAttempts> {
  const P = await import("./prep.server");
  const [{ data: comp, error }, { data: versions, error: planError }] = await Promise.all([
    sb.from("competitions").select("federation,rules,sport").eq("id", competitionId).single(),
    sb.from("competition_gameplans").select("id,version,status,plan").eq("competition_id", competitionId)
      .in("status", ["draft", "approved"]).order("version", { ascending: false }),
  ]);
  if (error || planError) throw new Error(error?.message || planError?.message);
  if (comp.sport && comp.sport !== "powerlifting") throw new Error("Attempt confirmation is for powerlifting meets.");
  const active = versions.find((version: any) => version.status === "draft") ?? versions.find((item: any) => item.status === "approved");
  const working = selection?.versionId === null && selection.workingPlan != null ? readGameplan(selection.workingPlan) : null;
  if (selection && (active?.id ?? null) !== selection.versionId &&
    !(working && active?.status === "draft" && JSON.stringify(readGameplan(active.plan)) === JSON.stringify(working))) {
    throw new Error("The working strategy changed. Refresh Gameplan and check the latest version.");
  }
  const prep = await P.loadPrep(sb, competitionId, { coach: true, readOnly: true });
  const coachFirst = prep.registeredCoachFirst ?? (await P.coachOfUser(sb, actor))?.first ?? null;
  const planToCapture = working ?? prep.plan;
  const version = active ?? (preview ? { id: "unsaved", version: 0, status: "draft", plan: planToCapture }
    : await P.insertVersion(sb, prep.competition, planToCapture, { source: "cleo", status: "draft", actorUserId: actor, expectedVersionId: null,
      summary: "Working strategy when Meet Prep Review was prepared" }));
  const plan = athleteGameplan(version.plan);
  const attempts: SharedAttempts["attempts"] = {};
  for (const lift of LIFTS) {
    const line = plan.attempts[lift];
    if (!line) continue;
    attempts[lift] = { ...line, note: null };
  }
  const meet = prep.competition;
  const facts = prep.info;
  const { data: client } = await sb.from("clients").select("user_id").eq("id", meet.client_id).maybeSingle();
  const recent = client?.user_id && !facts.bodyweightKg ? await sb.from("progress_bodyweight").select("weight_value,weight_unit,logged_date")
    .eq("user_id", client.user_id).lte("logged_date", prep.today).order("logged_date", { ascending: false }).limit(1).maybeSingle() : null;
  const weight = recent?.data;
  const kg = weight && ["kg", "lb"].includes(weight.weight_unit) &&
    Date.parse(prep.today) - Date.parse(weight.logged_date) <= 7 * 86400000
    ? Math.round(Number(weight.weight_value) * (weight.weight_unit === "lb" ? 0.45359237 : 1) * 10) / 10 : null;
  const useful = (value: unknown) => value == null || String(value).trim() === "" ? null : String(value);
  const details: ReviewPrompt[] = [
    { key: "weight_class", value: useful(meet.weight_class), essential: true },
    { key: "division", value: useful(meet.division), essential: false },
    { key: "venue", value: useful(meet.location), essential: true },
    { key: "session", value: useful([meet.session_label, meet.flight ? `Flight ${meet.flight}` : null].filter(Boolean).join(" · ")), essential: false },
    { key: "weigh_in", value: useful(meet.weigh_in_at), essential: true },
    { key: "bodyweight", value: useful(facts.bodyweightKg ?? kg), essential: false },
    { key: "rack_squat", value: useful(facts.racks?.squat?.height ?? plan.equipment.racks.squat?.height), essential: false },
    { key: "rack_bench", value: useful(facts.racks?.bench?.height ?? plan.equipment.racks.bench?.height), essential: false },
    { key: "warmups", value: useful(facts.warmupStyle), essential: false },
    { key: "recovery", value: null, essential: false },
    { key: "logistics", value: null, essential: false },
  ];
  const essentials = prep.checklist.filter(item => ["registered", "membership", "clean_sport", "documents", "gear", "food"].includes(item.key))
    .map(({ key, label, state }) => ({ key, label, state }));
  const arrival = prep.timeline.entries.find(entry => entry.key === "arrive");
  const arrivalText = arrival?.at == null ? null : `${clock(arrival.status === "confirmed" ? arrival.at : Math.min(1439, Math.round(arrival.at / 5) * 5))}${arrival.status === "confirmed" ? "" : " (estimated)"}`;
  return { versionId: version.id, version: version.version, federation: comp.federation, coachFirst, rules: readRules(comp.rules, comp.federation), attempts, details, essentials,
    priorities: plan.priorities, targets: prep.targets,
    preparation: { warmups: plan.warmups, equipment: plan.equipment.gear, arrival: arrivalText,
      nutrition: [...plan.day.afterWeighIn, ...plan.day.during], instructions: plan.instructions,
      goals: OBJECTIVE_LABEL[meet.objective as keyof typeof OBJECTIVE_LABEL] ?? null } };
}

export type CompetitionFormRow = {
  id: string; title: string; sentAt: string | null; submissionId: string | null;
  status: string; submittedAt: string | null; reviewedAt: string | null; allowUpdates: boolean;
  messageId: string | null; settings: Record<string, boolean>; formType: string | null; canOpen: boolean;
};

export async function readAssignedCompetitionForms(sb: Db, competitionId: string, clientId: string) {
  const [assigned, submitted, messages] = await Promise.all([
    sb.from("nf_assignments").select("form_id,settings,last_sent_at,form:nf_forms(title,kind,allow_updates,archived,settings,form_type)")
      .eq("client_id", clientId)
      .or(`settings->>competition_id.eq.${competitionId},settings->prep_competitions->${competitionId}.not.is.null`),
    sb.from("nf_submissions").select("id,form_id,status,created_at,submitted_at,reviewed_at,answers_updated_at,form:nf_forms(title,kind,allow_updates,archived,settings,form_type)")
      .eq("client_id", clientId).eq("competition_id", competitionId),
    sb.from("messages").select("id,created_at,attachments").eq("client_id", clientId)
      .eq("is_internal_note", false).contains("attachments", JSON.stringify([{ kind: "form_request", competition_id: competitionId }]))
      .order("created_at", { ascending: true }).order("id", { ascending: true }),
  ]);
  if (assigned.error || submitted.error || messages.error) throw new Error(assigned.error?.message || submitted.error?.message || messages.error?.message);
  const result = new Map<string, CompetitionFormRow>();
  const connectionFlags = (raw: unknown): Record<string, boolean> =>
    Object.fromEntries(Object.entries(raw ?? {}).filter(([key, value]) => ["lift_request", "competition_cue_profile", "final_meet_prep", "system_setup", "attempt_confirmation"].includes(key) && typeof value === "boolean")) as Record<string, boolean>;
  for (const row of assigned.data ?? []) {
    if (!row.form || !isAssignedToCompetition(row.settings, competitionId)) continue;
    const context = competitionFormContext(row.settings, competitionId);
    result.set(row.form_id, { id: row.form_id, title: row.form.title,
      sentAt: context?.sent_at ?? (row.settings?.competition_id === competitionId ? row.last_sent_at : null),
      submissionId: null, status: "awaiting", submittedAt: null, reviewedAt: null, allowUpdates: !!row.form.allow_updates,
      messageId: context?.message_id ?? null, settings: connectionFlags(row.form.settings), formType: row.form.form_type, canOpen: true });
  }
  for (const row of submitted.data ?? []) {
    if (!row.form) continue;
    const status = !row.submitted_at ? "in_progress" : row.status === "reviewed"
      && (!row.answers_updated_at || row.answers_updated_at <= (row.reviewed_at ?? row.submitted_at)) ? "reviewed" : "needs_review";
    result.set(row.form_id, { id: row.form_id, title: row.form.title, sentAt: result.get(row.form_id)?.sentAt ?? null,
      submissionId: row.id, status, submittedAt: row.submitted_at, reviewedAt: row.reviewed_at, allowUpdates: !!row.form.allow_updates,
      messageId: result.get(row.form_id)?.messageId ?? null, settings: connectionFlags(row.form.settings), formType: row.form.form_type, canOpen: true });
  }
  const requests = new Map<string, { id: string; created_at: string }>();
  for (const message of messages.data ?? []) for (const attachment of Array.isArray(message.attachments) ? message.attachments : []) {
    if (attachment?.kind !== "form_request" || attachment.competition_id !== competitionId ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(attachment.form_id)) continue;
    if (!requests.has(attachment.form_id)) requests.set(attachment.form_id, message);
  }
  for (const [id, message] of requests) {
    const form = result.get(id);
    if (form && !form.messageId) {
      form.messageId = message.id;
      form.sentAt ||= message.created_at;
    }
  }
  const missing = [...requests.keys()].filter(id => !result.has(id));
  if (missing.length) {
    const { data: templates, error } = await sb.from("nf_forms").select("id,title,settings,form_type").in("id", missing);
    if (error) throw new Error(error.message);
    for (const template of templates ?? []) {
      const message = requests.get(template.id)!;
      // The original card proves delivery. Opening or updating a scoped response still needs a real assignment.
      result.set(template.id, { id: template.id, title: template.title, sentAt: message.created_at, messageId: message.id,
        status: "awaiting", submissionId: null, submittedAt: null, reviewedAt: null, allowUpdates: false,
        settings: connectionFlags(template.settings), formType: template.form_type, canOpen: false });
    }
  }
  return [...result.values()];
}

async function readReview(sb: Db, competitionId: string, clientId: string) {
  const [assignment, submission] = await Promise.all([
    sb.from("nf_assignments").select("settings").eq("form_id", ATTEMPT_CONFIRMATION_FORM).eq("client_id", clientId).maybeSingle(),
    sb.from("nf_submissions").select("id,submitted_at,reviewed_at,competition_review,updated_at,status")
      .eq("form_id", ATTEMPT_CONFIRMATION_FORM).eq("client_id", clientId).eq("competition_id", competitionId).maybeSingle(),
  ]);
  if (assignment.error || submission.error) throw new Error(assignment.error?.message || submission.error?.message);
  const shared = competitionFormContext(assignment.data?.settings, competitionId);
  if (!shared?.strategy) return null;
  const response = submission.data;
  const answer = response?.id ? await sb.from("nf_answers").select("value_json")
    .eq("submission_id", response.id).eq("question_id", ATTEMPT_CONFIRMATION_QUESTION).maybeSingle() : null;
  if (answer?.error) throw new Error(answer.error.message);
  return { name: shared.name, date: shared.date, shared: shared.strategy, sentAt: shared.sent_at ?? null, messageId: shared.message_id ?? null, response,
    answer: answer?.data ? confirmationSchema.parse(answer.data.value_json) : null };
}

export async function readConfirmation(sb: Db, competitionId: string, clientId: string) {
  const review = await readReview(sb, competitionId, clientId);
  if (!review) throw new Error("No attempt confirmation was shared for this competition.");
  return review;
}

export async function readMeetReviewToolbar(sb: Db, meet: { id: string; client_id: string; status: string; sport?: string | null },
  hasLogin: boolean, approvedAt: string | null) {
  const unavailable = await meetReviewAvailability(sb, meet, hasLogin);
  if (unavailable) return { unavailable, review: null };
  const review = await readReview(sb, meet.id, meet.client_id);
  if (!review) return { unavailable: null, review: null };
  const closed = !!review.response?.competition_review ||
    !!approvedAt && (!review.sentAt || Date.parse(approvedAt) > Date.parse(review.sentAt));
  const status = closed ? "closed" : !review.response?.submitted_at ? "awaiting" :
    review.response.status === "reviewed" ? "reviewed" : "feedback";
  const feedback = status === "feedback" && review.answer ? {
    version: review.shared.version,
    items: reviewFeedback(review.shared, review.answer),
    note: review.answer.note || (review.answer.discuss ? "Athlete requested a discussion." : null),
  } : null;
  return { unavailable: null, review: { status, version: review.shared.version, messageId: review.messageId, feedback } } as const;
}

export async function reviewIsOpen(sb: Db, competitionId: string, sentAt: string | null, response: { competition_review?: unknown } | null) {
  if (response?.competition_review) return false;
  const { data: current, error } = await sb.from("competition_gameplans").select("approved_at").eq("competition_id", competitionId)
    .eq("status", "approved").maybeSingle();
  if (error) throw new Error(error.message);
  return !current?.approved_at || !!sentAt && Date.parse(current.approved_at) <= Date.parse(sentAt);
}
