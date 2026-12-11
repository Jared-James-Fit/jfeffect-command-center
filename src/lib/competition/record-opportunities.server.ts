import { competitionTargets, personalMeetBests } from "./record-opportunities";

export async function loadCompetitionTargets(db: any, meet: Parameters<typeof competitionTargets>[0] & { client_id: string },
  rules: Parameters<typeof competitionTargets>[1]) {
  const { data } = await db.from("athlete_powerlifting_results").select("meet_date,event,equipment,squat_kg,bench_kg,deadlift_kg,total_kg")
    .eq("client_id", meet.client_id).lt("meet_date", meet.meet_date).order("meet_date", { ascending: false }).limit(100);
  return competitionTargets(meet, rules, personalMeetBests(data ?? [], meet));
}
