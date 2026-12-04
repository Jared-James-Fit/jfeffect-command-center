import { ATTEMPT_CONFIRMATION_FORM, ATTEMPT_CONFIRMATION_QUESTION, competitionFormContext, confirmationSchema, isAssignedToCompetition, type SharedAttempts } from "./attempt-confirmation";
import { LIFTS, readGameplan } from "./gameplan";
import { readRules } from "./rules";

type Db = any;

export async function captureAttemptStrategy(sb: Db, competitionId: string): Promise<SharedAttempts> {
  const [{ data: comp, error }, { data: versions, error: planError }] = await Promise.all([
    sb.from("competitions").select("federation,rules,sport").eq("id", competitionId).single(),
    sb.from("competition_gameplans").select("id,version,status,plan").eq("competition_id", competitionId)
      .in("status", ["draft", "approved"]),
  ]);
  if (error || planError) throw new Error(error?.message || planError?.message);
  if (comp.sport && comp.sport !== "powerlifting") throw new Error("Attempt confirmation is for powerlifting meets.");
  const isDraft = versions.find((version: any) => version.status === "draft");
  const version = isDraft ?? versions.find((item: any) => item.status === "approved");
  if (!version) throw new Error("Save a gameplan before sharing attempt confirmation.");
  const plan = readGameplan(version.plan);
  if (!LIFTS.some(lift => plan.attempts[lift]?.opener)) throw new Error("Add attempt recommendations before sharing.");
  const attempts: SharedAttempts["attempts"] = {};
  for (const lift of LIFTS) {
    const line = plan.attempts[lift];
    if (!line) continue;
    const { note, ...weights } = line;
    attempts[lift] = version.status === "approved" ? { ...weights, note } : weights;
  }
  return { versionId: version.id, version: version.version, federation: comp.federation, rules: readRules(comp.rules, comp.federation), attempts };
}

export async function readAssignedCompetitionForms(sb: Db, competitionId: string, clientId: string) {
  const [assigned, submitted] = await Promise.all([
    sb.from("nf_assignments").select("form_id,settings,last_sent_at,form:nf_forms(title,kind,allow_updates,archived)")
      .eq("client_id", clientId)
      .or(`settings->>competition_id.eq.${competitionId},settings->prep_competitions->${competitionId}.not.is.null`),
    sb.from("nf_submissions").select("id,form_id,status,created_at,submitted_at,reviewed_at,answers_updated_at,form:nf_forms(title,kind,allow_updates,archived)")
      .eq("client_id", clientId).eq("competition_id", competitionId),
  ]);
  if (assigned.error || submitted.error) throw new Error(assigned.error?.message || submitted.error?.message);
  const result = new Map<string, { id: string; title: string; sentAt: string | null; submissionId: string | null;
    status: string; submittedAt: string | null; reviewedAt: string | null; allowUpdates: boolean }>();
  for (const row of assigned.data ?? []) {
    if (!row.form || !isAssignedToCompetition(row.settings, competitionId)) continue;
    const context = competitionFormContext(row.settings, competitionId);
    result.set(row.form_id, { id: row.form_id, title: row.form.title,
      sentAt: context?.sent_at ?? (row.settings?.competition_id === competitionId ? row.last_sent_at : null),
      submissionId: null, status: "awaiting", submittedAt: null, reviewedAt: null, allowUpdates: !!row.form.allow_updates });
  }
  for (const row of submitted.data ?? []) {
    if (!row.form) continue;
    const status = !row.submitted_at ? "in_progress" : row.status === "reviewed"
      && (!row.answers_updated_at || row.answers_updated_at <= (row.reviewed_at ?? row.submitted_at)) ? "reviewed" : "needs_review";
    result.set(row.form_id, { id: row.form_id, title: row.form.title, sentAt: result.get(row.form_id)?.sentAt ?? null,
      submissionId: row.id, status, submittedAt: row.submitted_at, reviewedAt: row.reviewed_at, allowUpdates: !!row.form.allow_updates });
  }
  return [...result.values()];
}

export async function readConfirmation(sb: Db, competitionId: string, clientId: string) {
  const [assignment, submission] = await Promise.all([
    sb.from("nf_assignments").select("settings").eq("form_id", ATTEMPT_CONFIRMATION_FORM).eq("client_id", clientId).maybeSingle(),
    sb.from("nf_submissions").select("id,submitted_at,reviewed_at,competition_review")
      .eq("form_id", ATTEMPT_CONFIRMATION_FORM).eq("client_id", clientId).eq("competition_id", competitionId).maybeSingle(),
  ]);
  if (assignment.error || submission.error) throw new Error(assignment.error?.message || submission.error?.message);
  const shared = competitionFormContext(assignment.data?.settings, competitionId);
  if (!shared?.strategy) throw new Error("No attempt confirmation was shared for this competition.");
  const response = submission.data;
  const answer = response?.submitted_at ? await sb.from("nf_answers").select("value_json")
    .eq("submission_id", response.id).eq("question_id", ATTEMPT_CONFIRMATION_QUESTION).maybeSingle() : null;
  if (answer?.error) throw new Error(answer.error.message);
  return { name: shared.name, date: shared.date, shared: shared.strategy, response,
    answer: answer?.data ? confirmationSchema.parse(answer.data.value_json) : null };
}
