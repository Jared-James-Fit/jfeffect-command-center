/** Explicit coach-library scopes. Membership publication is independent. */
export type ProgramAudience = "personal" | "team" | "community" | "membership" | "archived";
export type ProgramVisibility = "private" | "team" | "community";
type Template = { owner_user_id?: string | null; visibility?: string | null; archived?: boolean | null };
export const AUDIENCES: { key: ProgramAudience; label: string }[] = [
  { key: "personal", label: "Personal" },
  { key: "team", label: "Team" },
  { key: "community", label: "Community" },
  { key: "membership", label: "Membership app" },
  { key: "archived", label: "Archived" },
];
export function mayEditProgram(t: Template | null | undefined, userId: string | undefined, isAdmin: boolean, viewOnly: boolean) {
  return !!t && !!userId && !viewOnly && (isAdmin || t.owner_user_id === userId || (t.visibility === "team" && !t.archived));
}
export function mayManageProgram(t: Template | null | undefined, userId: string | undefined, isAdmin: boolean, viewOnly: boolean) {
  return !!t && !!userId && !viewOnly && (isAdmin || t.owner_user_id === userId);
}
export function programAudience(t: Template, userId: string | undefined, isAdmin: boolean, membersOnly: boolean): ProgramAudience | null {
  if (membersOnly) return isAdmin ? (t.archived ? "archived" : "membership") : null;
  const own = !!userId && t.owner_user_id === userId;
  if (t.archived) return own || isAdmin ? "archived" : null;
  if (t.visibility === "community") return "community";
  if (t.visibility === "team") return "team";
  // Other private rows are excluded, even if the administrator has broad DB access.
  // A coach may still have an explicit direct share; keep that accessible via Team.
  return own ? "personal" : isAdmin ? null : "team";
}
export function audienceCopy(scope: ProgramAudience) {
  switch (scope) {
    case "personal": return { title: "No personal programs yet", body: "Create a program or make a private copy of a shared one." };
    case "team": return { title: "No team programs yet", body: "Share a personal program with your team when you're ready to collaborate." };
    case "community": return { title: "No community programs yet", body: "Approved reusable programs will appear here. Use them as a starting point for your clients." };
    case "membership": return { title: "No membership programs yet", body: "Manage the programs available in the membership app here." };
    case "archived": return { title: "Nothing archived", body: "" };
  }
}
