// Who a client's coach chat belongs to. One rule for the inbox list, its
// badges, the bell, the dashboard and the push (message-push.server.ts):
//   - a client with an active coach (a login, not archived, status Active)
//     belongs to that coach alone;
//   - a client with no active coach belongs to the admins.
// An admin can still open any client's chat from the client's page; it just
// isn't in their inbox or counts unless it's theirs.
import { fetchAllPages } from "@/lib/supabase-paginate";

export type CoachRow = { id: string; user_id: string | null; archived: boolean | null; status: string | null };

export function isActiveCoach(c: CoachRow): boolean {
  return !!c.user_id && c.archived !== true && c.status === "Active";
}

/** The active coach rows that aren't this login. */
export function otherActiveCoachIds(coaches: CoachRow[], userId: string): string[] {
  return coaches.filter((c) => isActiveCoach(c) && c.user_id !== userId).map((c) => c.id);
}

/** Client ids whose chat belongs to another active coach: left out of this login's inbox. */
export async function otherCoachesClientIds(db: any, userId: string): Promise<Set<string>> {
  const { data: coaches, error } = await db.from("coaches").select("id, user_id, archived, status");
  if (error) throw error;
  const others = otherActiveCoachIds((coaches ?? []) as CoachRow[], userId);
  if (!others.length) return new Set();
  const rows = await fetchAllPages((from: number, to: number) =>
    db.from("clients").select("id").in("assigned_coach_id", others).order("id").range(from, to));
  return new Set((rows as { id: string }[]).map((r) => r.id));
}
