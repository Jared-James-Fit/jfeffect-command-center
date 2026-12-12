/**
 * Who else among the coaches can use a library program. One level, not
 * separate switches: "edit" already includes "preview and copy", so two
 * switches could only ever disagree. The membership app is a separate
 * listing and is managed beside this, not as a level.
 */
import type { ProgramVisibility } from "@/lib/programs/audience";

export const SHARING_LEVELS: { key: ProgramVisibility; label: string; detail: string }[] = [
  { key: "private", label: "Only me", detail: "Personal. No other coach sees it." },
  { key: "community", label: "Coaches can preview and copy", detail: "Community. They use it with their clients; only you edit the original." },
  { key: "team", label: "Coaches can edit", detail: "Team. Every coach can change this program." },
];

const RANK: Record<ProgramVisibility, number> = { private: 0, community: 1, team: 2 };

/** What a change means for other coaches, or null when nothing changes. */
export function sharingChangeNote(from: ProgramVisibility, to: ProgramVisibility): string | null {
  if (from === to) return null;
  if (RANK[to] > RANK[from]) {
    return "Remove client names and private notes first. Coaches always see the latest version of this program.";
  }
  return to === "private"
    ? "Other coaches lose access. Copies they made, client programs and logged workouts stay exactly as they are."
    : "Other coaches can no longer edit it. Their copies, client programs and logged workouts stay as they are.";
}
