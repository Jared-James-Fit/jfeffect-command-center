import { MEET_CHECKLIST_FORM_ID } from "@/lib/meet-checklist";
import { inSmsSendWindow } from "@/lib/sms-reminder-rules";
import { ATTEMPT_CONFIRMATION_FORM } from "./attempt-confirmation";
import { LIFTS } from "./gameplan";
import type { PrepRead } from "./prep.server";
import { coachOfUser, SITE } from "./prep.server";
import { meetReviewAvailability, readAssignedCompetitionForms, sendCompetitionNativeForm } from "./workspace-forms.server";

type Db = any;
type Recipient = {
  user_id: string; assigned_coach_id?: string | null; email?: string | null;
};

async function preparationCoach(sb: Db, prep: PrepRead, client: Recipient): Promise<string | null> {
  if (prep.handling?.id) {
    const { data } = await sb.from("competition_handling").select("handler_user_id").eq("id", prep.handling.id).maybeSingle();
    if (data?.handler_user_id) return data.handler_user_id;
  }
  if (client.assigned_coach_id) {
    const { data } = await sb.from("coaches").select("user_id").eq("id", client.assigned_coach_id).maybeSingle();
    if (data?.user_id) return data.user_id;
  }
  const owner = prep.competition.created_by;
  if (!owner) return null;
  const { data: isAdmin } = await sb.rpc("has_role", { _user_id: owner, _role: "admin" });
  return isAdmin ? owner : null;
}

export async function runPreparationRequests(sb: Db, prep: PrepRead, client: Recipient, coachedOrHandled: boolean, days: number, now: Date) {
  const out = { reviewsSent: 0, checklistsSent: 0, nudgesSent: 0 };
  const meet = prep.competition;
  const unresolved = prep.checklist.filter(item => item.state === "open" && item.priority === "critical" &&
    item.owner !== "coach" && item.stage !== "meet_day" && item.due <= prep.today);
  const draft = prep.plans.draft;
  const canRequestReview = coachedOrHandled && !prep.plans.approved && draft &&
    LIFTS.every(lift => draft.plan.attempts[lift]?.opener != null);
  if (!unresolved.length || !coachedOrHandled && days !== 1) return out;

  const forms = await readAssignedCompetitionForms(sb, meet.id, meet.client_id);
  const review = forms.find(form => form.id === ATTEMPT_CONFIRMATION_FORM);
  const checklist = forms.find(form => form.id === MEET_CHECKLIST_FORM_ID);
  const legacy = !checklist ? await pendingLegacyChecklist(sb, prep) : null;
  // A completed form goes to the coach. An outstanding form remains the one request.
  if (coachedOrHandled && !review && !checklist && !legacy && !(await meetReviewAvailability(sb, meet, true))) {
    const actor = await preparationCoach(sb, prep, client);
    if (actor) {
      const missing = unresolved.slice(0, 3).map(item => item.label.toLowerCase());
      const isReview = !!canRequestReview;
      const sent = await sendCompetitionNativeForm(sb, {
        competitionId: meet.id, clientId: meet.client_id, formId: isReview ? ATTEMPT_CONFIRMATION_FORM : MEET_CHECKLIST_FORM_ID, actor,
        meet: { name: meet.name, date: meet.meet_date, weight_class: meet.weight_class },
        chatNote: `Hi ${prep.client.first}! Please ${isReview ? "review the working gameplan" : "check your meet preparation"} for ${meet.name}. The remaining checks are ${missing.join(", ")}.`,
        selection: isReview && draft ? { versionId: draft.id } : undefined,
      });
      if (isReview) out.reviewsSent = Number(sent);
      else out.checklistsSent = Number(sent);
    }
  }

  // The day before the meet, one push and email (a text until Dec 2026) if they haven't answered since the request.
  if (days !== 1 || !inSmsSendWindow(prep.tz, now) || !unresolved.length) return out;
  const assigned = out.reviewsSent || out.checklistsSent ? await readAssignedCompetitionForms(sb, meet.id, meet.client_id) : forms;
  const request = assigned.find(form => form.id === ATTEMPT_CONFIRMATION_FORM && form.canOpen && !form.submittedAt && !!form.messageId)
    ?? assigned.find(form => form.id === MEET_CHECKLIST_FORM_ID && form.canOpen && !form.submittedAt && !!form.messageId) ?? legacy;
  if (!request?.messageId || !request.sentAt) return out;

  const [replies, coach] = await Promise.all([
    sb.from("messages").select("id").eq("client_id", meet.client_id).eq("sender_role", "client").eq("is_internal_note", false)
      .is("deleted_at", null).gte("created_at", request.sentAt).limit(1),
    preparationCoach(sb, prep, client),
  ]);
  if (replies.error || replies.data?.length || !coach) return out;
  const sender = await coachOfUser(sb, coach);
  if (!sender?.first) return out;
  const { notifyClientByPushAndEmail } = await import("@/lib/client-notice.server");
  const line = `Please check our messages for the remaining prep for tomorrow's meet.`;
  const r = await notifyClientByPushAndEmail(sb, {
    key: `competition-prep:${meet.id}:${meet.meet_date}`,
    userId: client.user_id,
    email: client.email,
    push: { title: `${sender.first}: meet prep for tomorrow`, body: line, url: "/portal/messages", tag: `competition-prep:${meet.id}` },
    email_data: {
      first_name: prep.client.first,
      headline: `${meet.name} is tomorrow: a few prep items are still open`,
      body: `${sender.first} here. ${line}`,
      url: `${SITE}/portal/messages`,
      button_label: "Open messages",
    },
  });
  out.nudgesSent = Number(r.pushed || r.emailed);
  return out;
}

/** A previous unscoped assignment can still be the right checklist. Match the
 * explicit meet name and date before using it to suppress or route a reminder. */
async function pendingLegacyChecklist(sb: Db, prep: PrepRead) {
  const meet = prep.competition;
  const { data: assignment, error } = await sb.from("nf_assignments").select("settings,last_sent_at")
    .eq("form_id", MEET_CHECKLIST_FORM_ID).eq("client_id", meet.client_id).maybeSingle();
  if (error) throw new Error(error.message);
  const context = assignment?.settings?.meet ?? assignment?.settings?.prep_competitions?.general;
  const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!context || String(context.date) !== meet.meet_date || key(String(context.name)) !== key(meet.name)) return null;
  const card = await sb.from("messages").select("id,created_at").eq("client_id", meet.client_id)
    .eq("is_internal_note", false).is("deleted_at", null).gte("created_at", assignment.last_sent_at ?? `${meet.meet_date}T00:00:00Z`)
    .contains("attachments", JSON.stringify([{ kind: "form_request", form_id: MEET_CHECKLIST_FORM_ID }]))
    .order("created_at", { ascending: true }).limit(1).maybeSingle();
  if (card.error) throw new Error(card.error.message);
  return { messageId: card.data?.id, sentAt: card.data?.created_at };
}
