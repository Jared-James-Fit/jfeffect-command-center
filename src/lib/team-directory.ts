import type { TeamMember, TeamInvite } from "@/lib/staff-invites.functions";
import type { Tables } from "@/integrations/supabase/types";

export type TeamCoach = Pick<
  Tables<"coaches">,
  | "id"
  | "user_id"
  | "full_name"
  | "email"
  | "phone"
  | "status"
  | "archived"
  | "profile_picture_url"
  | "onboarding"
>;

export function teamDirectory(members: TeamMember[], invites: TeamInvite[], coaches: TeamCoach[]) {
  const remaining = new Map(
    coaches
      .filter((coach) => !coach.archived && coach.status !== "Archived")
      .map((coach) => [coach.id, coach]),
  );
  const rows = members.map((member) => {
    const coach = Array.from(remaining.values()).find(
      (record) => record.user_id === member.user_id,
    );
    if (coach) remaining.delete(coach.id);
    return { member, coach, invite: undefined as TeamInvite | undefined };
  });
  return [
    ...rows,
    ...Array.from(remaining.values(), (coach) => ({ member: undefined, coach, invite: undefined })),
    ...invites.map((invite) => ({ member: undefined, coach: undefined, invite })),
  ];
}
