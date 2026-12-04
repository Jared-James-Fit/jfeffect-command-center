import { readAthleteInfo } from "./athlete-info";
import { buildTimeline, readSchedule, timelineInputFrom } from "./event-timeline";
import { FINAL_MEET_PREP_FORM, finalMeetPrepStatus } from "./final-meet-prep";
import { readGameplan } from "./gameplan";
import { readChecklistStates } from "./prep-checklist";
import { formChecklistStates, meetChecklist, todayIn } from "./prep.server";
import { readRules } from "./rules";
import { cleanSportApplies, cleanSportForMeet } from "./clean-sport";
import { readCleanSportFiles } from "./clean-sport.server";
import { verifiedMeet } from "./verified-meet";

/** All reads use the staff login, including the approved document links. */
export async function competitionRoster(sb: any) {
  const { data: meets, error } = await sb.from("competitions")
    .select("id,client_id,name,meet_date,meet_end_date,location,federation,division,timezone,sport,weight_class,registration,session_label,flight,flights_in_session,lifters_per_flight,platforms,lifting_start,weigh_in_at,weigh_in_kg,rules,schedule,athlete_info,checklist")
    .eq("status", "upcoming").gte("meet_date", todayIn("America/Winnipeg").slice(0, 4) + "-01-01")
    .or("internal_test.eq.false,name.not.ilike.Validation rehearsal:*")
    .order("meet_date").limit(150);
  if (error) throw new Error(error.message);
  const upcoming = (meets ?? []).map(verifiedMeet).filter((meet: any) => String(meet.meet_end_date ?? meet.meet_date) >= todayIn(meet.timezone));
  if (!upcoming.length) return [];
  const ids = upcoming.map((meet: any) => meet.id);
  const athleteIds = [...new Set(upcoming.map((meet: any) => meet.client_id))];
  const [clients, versions, handling, assignments, submissions] = await Promise.all([
    sb.from("clients").select("id,full_name,first_name,preferred_name,phone,user_id,archived").in("id", athleteIds),
    sb.from("competition_gameplans").select("id,competition_id,plan,version,status,athlete_confirmed_at")
      .in("competition_id", ids).in("status", ["approved", "draft"]).order("version", { ascending: false }),
    sb.from("competition_handling").select("competition_id,status,terms_accepted_at,payment").in("competition_id", ids),
    sb.from("nf_assignments").select("client_id,settings").eq("form_id", FINAL_MEET_PREP_FORM).in("client_id", athleteIds),
    sb.from("nf_submissions").select("competition_id,status,submitted_at,answers_updated_at,reviewed_at")
      .eq("form_id", FINAL_MEET_PREP_FORM).in("competition_id", ids),
  ]);
  if (clients.error || versions.error) throw new Error((clients.error ?? versions.error).message);
  const approvedIds = (versions.data ?? []).filter((plan: any) => plan.status === "approved").map((plan: any) => plan.id);
  const files = approvedIds.length
    ? await sb.from("documents").select("id,linked_id").eq("linked_kind", "competition_gameplan").is("deleted_at", null).in("linked_id", approvedIds)
    : { data: [] };
  const by = (data: any[] | null | undefined, key: string) => new Map((data ?? []).map(row => [row[key], row]));
  const athleteById = by(clients.data, "id");
  const approved = by((versions.data ?? []).filter((plan: any) => plan.status === "approved"), "competition_id");
  const draft = by([...(versions.data ?? [])].reverse().filter((plan: any) => plan.status === "draft"), "competition_id");
  const handlingByMeet = by(handling.data, "competition_id");
  const assignmentsByAthlete = by(assignments.data, "client_id");
  const submissionsByMeet = by(submissions.data, "competition_id");
  const fileByVersion = by(files.data, "linked_id");
  const cleanClients = [...new Set<string>(upcoming.filter((comp: any) => cleanSportApplies(comp.federation)).map((comp: any) => comp.client_id as string))];
  const certificates = await readCleanSportFiles(sb, cleanClients);
  const rows = await Promise.all(upcoming.map(async (comp: any) => {
    const client = athleteById.get(comp.client_id);
    if (!client || client.archived) return null;
    const current = approved.get(comp.id);
    const working = draft.get(comp.id);
    const h = handlingByMeet.get(comp.id);
    const schedule = readSchedule(comp.schedule);
    const today = todayIn(comp.timezone);
    const essentials = meetChecklist({
      comp, client, info: readAthleteInfo(comp.athlete_info), plan: readGameplan((current ?? working)?.plan), approved: current ?? null,
      today, schedule, timeline: buildTimeline(timelineInputFrom({ ...comp, rules: readRules(comp.rules, comp.federation) })),
      handled: !!h && h.status !== "cancelled", complete: false, termsAccepted: !!h?.terms_accepted_at, payment: h?.payment ?? null,
      states: { ...await formChecklistStates(sb, comp.client_id, comp.id, comp.meet_date, comp.name), ...readChecklistStates(comp.checklist) },
      cleanSport: cleanSportApplies(comp.federation) && comp.sport === "powerlifting"
        ? cleanSportForMeet(certificates.filter(file => file.client_id === comp.client_id), comp.meet_date) : undefined,
    }).filter(item => item.state === "open" && item.priority === "critical");
    return {
      id: comp.id as string,
      clientId: comp.client_id as string,
      athlete: String(client.full_name || client.preferred_name || client.first_name || "Athlete"),
      meet: comp.name as string,
      date: comp.meet_date as string,
      location: comp.location as string | null,
      session: comp.session_label as string | null,
      flight: comp.flight as string | number | null,
      essentials: essentials.length,
      due: essentials.filter(item => item.due <= today).length,
      form: finalMeetPrepStatus(comp.id, assignmentsByAthlete.get(comp.client_id)?.settings, submissionsByMeet.get(comp.id)),
      approved: current?.version as number | undefined,
      draft: working?.version as number | undefined,
      documentId: fileByVersion.get(current?.id)?.id as string | undefined,
    };
  }));
  return rows.filter(row => row != null);
}
