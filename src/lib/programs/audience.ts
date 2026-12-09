/** Explicit coach-library scopes. Membership publication is independent. */
export type ProgramAudience = "personal" | "team" | "community" | "membership" | "archived";
export type ProgramVisibility = "private" | "team" | "community";
type Template = { owner_user_id?: string | null; visibility?: string | null; archived?: boolean | null };
export const AUDIENCES: { key: ProgramAudience; label: string }[] = [
  { key: "personal", label: "My programs" },
  { key: "team", label: "Verified coaches" },
  { key: "community", label: "Community" },
  { key: "membership", label: "JF Effect" },
  { key: "archived", label: "Archived" },
];
/**
 * Whoever made a program edits it, and the admin. Every other coach views and
 * uses it, and asks the admin for edit access: `granted` is an approved request
 * (pl_template_editors). Sharing a program never gives its edits away.
 */
export function mayEditProgram(t: Template | null | undefined, userId: string | undefined, isAdmin: boolean, viewOnly: boolean, granted = false) {
  return !!t && !!userId && !viewOnly && (isAdmin || t.owner_user_id === userId || (granted && !t.archived));
}
/** A coach who can see a program but not edit it may ask the admin for edit access. */
export function mayRequestEdit(t: Template | null | undefined, userId: string | undefined, isAdmin: boolean, viewOnly: boolean, granted = false) {
  return !!t && !!userId && !viewOnly && !isAdmin && !t.archived && t.owner_user_id !== userId && !granted;
}
/**
 * Where a person can put a program they made, by what they are: a coach shares
 * with the verified coaches; only the admin publishes to the community or the
 * JF Effect library. Free members and clients never reach this library (their
 * programs are Crew programs, /portal/programs).
 */
export function shareTargetsFor(isAdmin: boolean): ProgramVisibility[] {
  return isAdmin ? ["private", "team", "community"] : ["private", "team"];
}
/** The creator line on a card: "By Jared · JF Effect" / "By Dana · Verified coach" / "By you". */
export function creatorLine(
  t: Template & { owner_role?: string | null },
  userId: string | undefined,
  creator: { name: string; isAdmin: boolean } | undefined,
): string {
  if (userId && t.owner_user_id === userId) return "By you";
  const name = creator?.name?.trim();
  const admin = creator?.isAdmin || t.owner_role === "admin";
  if (!name) return admin ? "By JF Effect" : "By a verified coach";
  return `By ${name} · ${admin ? "JF Effect" : "Verified coach"}`;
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
    case "team": return { title: "No verified coach programs yet", body: "Share one of your programs with the verified coaches when it's ready. Everyone can use it; only you (and the admin) edit it." };
    case "community": return { title: "No community programs yet", body: "Programs the admin approves for everyone appear here. Use them as a starting point for your clients." };
    case "membership": return { title: "No JF Effect programs yet", body: "Official JF Effect programs, the ones members follow in the app, are listed here." };
    case "archived": return { title: "Nothing archived", body: "" };
  }
}
