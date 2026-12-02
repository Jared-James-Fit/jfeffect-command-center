/**
 * Operate as: the platform admin uses any account as that person, with their
 * own permissions (docs/COACHING_PLATFORM_BUILD.md, "Operate as"). This module
 * is the one way in from any screen; the POV stream fills in the body.
 */
export type OperateTarget = { userId: string; name?: string | null; kind?: "client" | "member" | "coach" | "team_owner" | "finance" | null };

export type OperateStartResult =
  | { status: "started" }
  | { status: "confirm" } // the admin's two-step is needed first
  | { status: "refused"; reason: string };

/** Start operating as this account; on success the app reloads signed in as them. */
export async function startOperateAs(_target: OperateTarget, _opts?: { mode?: "view" | "edit"; returnTo?: string }): Promise<OperateStartResult> {
  return { status: "refused", reason: "Operate as isn't ready yet." };
}
