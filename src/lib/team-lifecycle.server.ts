import { createHash, randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { assertAdminView } from "@/lib/permissions.server";
import type { InactiveTeamPerson } from "./team-lifecycle.functions";

type Db = any;
type Kind = "coach" | "member" | "staff";
type Ref = { kind: Kind; id: string };
type Action = "archive" | "remove" | "restore" | "delete";
type Context = { userId: string; supabase: Db };
const teamRoles = ["admin", "coach", "finance", "media_manager", "specialist"];
const markerDomain = "@lifecycle.jfeffect.invalid";
const leaseMs = 90_000;
const adminDb = supabaseAdmin as Db;
class ClaimedDraft extends Error {}

interface Snapshot extends Ref {
  name: string;
  roles: string[];
  uid: string | null;
  status: string | null;
  email: string | null;
  managed: boolean;
  avatarUrl: string | null;
  testUid?: string;
}
type Saved = {
  teamLifecycle: Snapshot;
  state: "active" | "archived" | "removed" | "deleted";
  action: Action | null;
  revision: string;
  leaseUntil: number;
  actor: string;
};
const anotherChange = "Team access changed. Refresh the directory and try again.";
const completedState = {
  archive: "archived",
  remove: "removed",
  restore: "active",
  delete: "deleted",
} as const;

function markerId(ref: Ref) {
  const hash = createHash("sha256")
    .update(`jf-team-lifecycle/v1/${ref.kind}/${ref.id}`)
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

async function checked<T = any>(
  query: PromiseLike<{ data: T; error: { message: string } | null }>,
): Promise<T> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

export async function assertTeamAdmin(ctx: Context) {
  const [role, verified] = await Promise.all([
    checked(
      ctx.supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", ctx.userId)
        .eq("role", "admin")
        .maybeSingle(),
    ),
    checked(ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" })),
  ]);
  if (!role || verified !== true) throw new Error("A verified administrator is required.");
}

async function heldRoles(uid: string) {
  const rows = await checked<any[]>(
    adminDb.from("user_roles").select("role").eq("user_id", uid).in("role", teamRoles),
  );
  return rows.map((row) => row.role as string);
}

export async function guardTeamTarget(ctx: Context, uid: string | null, priorRoles: string[] = []) {
  if (!uid) return;
  if (uid === ctx.userId) throw new Error("Your own team access is protected.");
  const [owner, roles] = await Promise.all([
    checked(adminDb.from("business_owners").select("user_id").eq("user_id", uid).maybeSingle()),
    heldRoles(uid),
  ]);
  if (owner) throw new Error("The business owner is protected.");
  if (
    [...priorRoles, ...roles].includes("admin") &&
    !(await checked(ctx.supabase.rpc("is_business_owner", { _uid: ctx.userId })))
  ) {
    throw new Error("Only the business owner can manage another administrator.");
  }
}

async function readMarker(ref: Ref): Promise<Saved | null> {
  const id = markerId(ref);
  const row = await checked(
    adminDb.from("staff_invites").select("onboarding,email").eq("id", id).maybeSingle(),
  );
  if (!row) return null;
  if (
    row.email !== id + markerDomain ||
    row.onboarding?.teamLifecycle?.id !== ref.id ||
    row.onboarding?.teamLifecycle?.kind !== ref.kind
  )
    throw new Error("Unable to verify the team record.");
  return row.onboarding as Saved;
}

async function byUid(uid: string) {
  const rows = await checked<any[]>(
    adminDb
      .from("staff_invites")
      .select("onboarding")
      .eq("status", "revoked")
      .like("email", "%" + markerDomain)
      .eq("onboarding->teamLifecycle->>uid", uid),
  );
  return rows
    .map((row) => row.onboarding as Saved)
    .find((saved) => saved.action || saved.state === "archived" || saved.state === "removed");
}

function source(ref: Ref) {
  return adminDb
    .from(ref.kind === "coach" ? "coaches" : ref.kind === "staff" ? "staff_invites" : "profiles")
    .select("*")
    .eq("id", ref.id)
    .maybeSingle();
}

async function resolve(ref: Ref) {
  if (ref.kind !== "member") return ref;
  const inactive = await byUid(ref.id);
  if (inactive) return { kind: inactive.teamLifecycle.kind, id: inactive.teamLifecycle.id };
  const coach = await checked(
    adminDb.from("coaches").select("id").eq("user_id", ref.id).eq("archived", false).maybeSingle(),
  );
  if (coach) return { kind: "coach" as const, id: coach.id as string };
  const draft = await checked(
    adminDb
      .from("staff_invites")
      .select("id")
      .eq("redeemed_user_id", ref.id)
      .eq("onboarding->testLogin->>userId", ref.id)
      .maybeSingle(),
  );
  if (draft) return { kind: "staff" as const, id: draft.id as string };
  const profile = await checked(
    adminDb.from("profiles").select("email").eq("id", ref.id).maybeSingle(),
  );
  if (profile?.email === `test-${ref.id}@staff.jfeffect.invalid`) {
    const authResult = await adminDb.auth.admin.getUserById(ref.id);
    if (authResult.error) throw new Error(authResult.error.message);
    const meta = authResult.data.user?.app_metadata;
    if (
      meta?.account_kind === "staff" &&
      ["staff", "coach"].includes(meta.test_kind) &&
      meta.prepared_account === meta.test_account &&
      typeof meta.test_account === "string"
    ) {
      return { kind: meta.test_kind as "staff" | "coach", id: meta.test_account };
    }
  }
  return ref;
}

async function snapshot(ref: Ref): Promise<Snapshot> {
  const row = await checked(source(ref));
  if (!row || row.status === "Deleted" || row.email?.endsWith(markerDomain))
    throw new Error("This team record no longer exists.");
  const login = ref.kind === "member" ? ref.id : row.user_id || row.redeemed_user_id || null;
  const { teamTestFor } = await import("./account-onboarding.server");
  const test =
    ref.kind === "member" ? null : await teamTestFor(ref as Ref & { kind: "coach" | "staff" }, row);
  if (ref.kind === "staff" && !test && (login || !["draft", "pending"].includes(row.status))) {
    throw new Error("This setup record changed. Open their current team profile.");
  }
  const testUid = test?.userId;
  const uid = test ? null : login;
  let draftPhoto = null;
  if (ref.kind === "staff") {
    const { readDraftTeamPhotos } = await import("./team-profile-photo.server");
    draftPhoto = (await readDraftTeamPhotos([ref.id])).get(ref.id) ?? null;
  }
  const roles = uid ? await heldRoles(uid) : [];
  if (ref.kind === "staff" && !uid && row.role) roles.push(row.role);
  if (ref.kind === "member" && !roles.length) throw new Error("This login has no team access.");
  return {
    ...ref,
    uid,
    testUid,
    roles,
    managed: row.onboarding != null,
    status: test
      ? ref.kind === "coach"
        ? "Active"
        : "draft"
      : row.archived
        ? "Archived"
        : (row.status ?? null),
    name:
      row.full_name ||
      [row.first_name, row.last_name].filter(Boolean).join(" ") ||
      row.email ||
      "Team member",
    email: test ? test.recipientEmail : (row.email ?? null),
    avatarUrl: row.profile_picture_url || row.avatar_url || draftPhoto || null,
  };
}

async function save(previous: Saved | null, next: Saved) {
  const id = markerId(next.teamLifecycle);
  if (!previous) {
    const result = await adminDb.from("staff_invites").insert({
      id,
      role: "finance",
      status: "revoked",
      email: id + markerDomain,
      onboarding: next,
      created_by: next.actor,
    });
    if (result.error)
      throw new Error(result.error.code === "23505" ? anotherChange : result.error.message);
  } else {
    const row = await checked(
      adminDb
        .from("staff_invites")
        .update({ onboarding: next })
        .eq("id", id)
        .eq("onboarding->>revision", previous.revision)
        .select("id")
        .maybeSingle(),
    );
    if (!row) throw new Error(anotherChange);
  }
}

async function stillHeld(saved: Saved) {
  const current = await readMarker(saved.teamLifecycle);
  if (!current || current.revision !== saved.revision) throw new Error(anotherChange);
}

async function revokeRoles(uid: string) {
  await checked(adminDb.from("user_roles").delete().eq("user_id", uid).in("role", teamRoles));
  if ((await heldRoles(uid)).length)
    throw new Error("Team access is still present. Retry this change.");
}

async function changeCoach(s: Snapshot, action: Action) {
  const initial = await checked(source(s));
  if (!initial) throw new Error("This coach record could not be found.");
  if (initial.status === "Deleted" && action !== "delete")
    throw new Error("This coach was deleted.");
  if (initial.user_id && initial.user_id !== s.uid) throw new Error(anotherChange);
  if (action === "restore") {
    const status =
      s.status === "Pending Invite" && s.uid
        ? "Inactive"
        : ["Inactive", "Suspended"].includes(s.status ?? "")
          ? s.status
          : "Active";
    let query = adminDb
      .from("coaches")
      .update({ archived: false, status, user_id: s.uid })
      .eq("id", s.id);
    query = initial.user_id ? query.eq("user_id", initial.user_id) : query.is("user_id", null);
    const row = await checked(query.select("id").maybeSingle());
    if (!row) throw new Error(anotherChange);
    return;
  }
  const patch =
    action === "delete"
      ? {
          status: "Deleted",
          archived: true,
          user_id: null,
          email: null,
          phone: null,
          full_name: "Former coach",
          first_name: null,
          last_name: null,
          profile_picture_url: null,
          notes: null,
          onboarding: null,
        }
      : {
          status: "Archived",
          archived: true,
          user_id: null,
          onboarding: initial.onboarding
            ? {
                ...(s.uid
                  ? { activatedAt: initial.onboarding.activatedAt ?? new Date().toISOString() }
                  : {}),
                ...(initial.onboarding.createdBy
                  ? { createdBy: initial.onboarding.createdBy }
                  : {}),
              }
            : null,
        };
  let query = adminDb.from("coaches").update(patch).eq("id", s.id);
  query = initial.user_id ? query.eq("user_id", initial.user_id) : query.is("user_id", null);
  const changed = await checked(query.select("id").maybeSingle());
  if (!changed) throw new Error(anotherChange);
  await checked(
    adminDb.from("coach_invites").delete().eq("coach_id", s.id).is("accepted_at", null),
  );
  if (action === "remove" || action === "delete") {
    await checked(
      adminDb.from("clients").update({ assigned_coach_id: null }).eq("assigned_coach_id", s.id),
    );
  }
}

async function changeDraft(s: Snapshot, action: Action) {
  // A revoked email-less draft needs a reserved address to satisfy the existing DB check.
  const base = () => adminDb.from("staff_invites");
  const row = await checked(source(s));
  if (row?.redeemed_user_id)
    throw new ClaimedDraft("This invite was claimed. Open the person's active team profile.");
  if (action === "delete") {
    const { saveDraftTeamPhoto } = await import("./team-profile-photo.server");
    await saveDraftTeamPhoto(s.id, null);
    if (!row) return;
    await checked(
      base().delete().eq("id", s.id).is("redeemed_user_id", null).select("id").single(),
    );
    return;
  }
  const restoring = action === "restore";
  if (restoring && (s.email || row?.phone)) {
    const match = await checked(
      adminDb.rpc("prepared_account_match", {
        _email: s.email?.trim().toLowerCase() ?? null,
        _phone: row?.phone ?? null,
        _kind: "staff",
        _id: s.id,
      }),
    );
    if (match)
      throw new Error(
        "Another account now uses these contact details. Open that account before restoring this draft.",
      );
  }
  const patch = {
    status: restoring ? (s.managed ? "draft" : "pending") : "revoked",
    email: restoring ? s.email : (s.email ?? s.id + "@inactive.jfeffect.invalid"),
    onboarding: s.managed ? {} : null,
    setup_token: null,
    setup_token_expires_at: null,
  };
  await checked(
    base().update(patch).eq("id", s.id).is("redeemed_user_id", null).select("id").single(),
  );
}

async function execute(saved: Saved, ctx: Context) {
  const action = saved.action!;
  const s = saved.teamLifecycle;
  await guardTeamTarget(ctx, s.uid, s.roles);
  if (s.testUid && s.kind !== "member" && action !== "restore") {
    const { retireTeamTestIdentity } = await import("./account-onboarding.server");
    await retireTeamTestIdentity({ kind: s.kind, id: s.id }, s.testUid);
  }
  await stillHeld(saved);
  if (s.kind === "coach") await changeCoach(s, action);
  if (s.kind === "staff") await changeDraft(s, action);
  await stillHeld(saved);
  if (s.uid) {
    if (action !== "restore") await revokeRoles(s.uid);
    else {
      const roles = s.roles.filter((role) => role !== "coach" || s.kind !== "coach");
      if (roles.length)
        await checked(
          adminDb.from("user_roles").upsert(
            roles.map((role) => ({ user_id: s.uid, role })),
            { onConflict: "user_id,role" },
          ),
        );
    }
    if (s.roles.includes("specialist") && (action === "remove" || action === "delete")) {
      await checked(
        adminDb
          .from("specialist_access")
          .update({ status: "revoked", revoked_at: new Date().toISOString() })
          .eq("specialist_user_id", s.uid)
          .eq("status", "active"),
      );
      if (action === "delete")
        await checked(adminDb.from("team_specialists").delete().eq("user_id", s.uid));
    }
    if (action === "delete")
      await checked(adminDb.from("staff_invites").delete().eq("redeemed_user_id", s.uid));
  }
}

export async function changeLifecycle(ctx: Context, requested: Ref, action: Action) {
  await assertTeamAdmin(ctx);
  const ref = await resolve(requested);
  let last = await readMarker(ref);
  if (
    last?.state === "deleted" &&
    ref.kind === "member" &&
    !last.action &&
    (await heldRoles(ref.id)).length
  ) {
    // A later, explicit grant starts a fresh membership. Keep CAS against the last revision.
    last = { ...last, state: "active" };
  }
  if (last?.action && last.action !== action)
    throw new Error("Finish the pending team change first.");
  if (last?.action && last.leaseUntil > Date.now())
    throw new Error("This team change is already running. Refresh in a moment.");
  const matched = !!last && !last.action && last.state === completedState[action];
  // Another supported screen may have granted a role since this marker was saved.
  // Repeat the revocation when live roles disagree with a completed inactive operation.
  const revokeAgain = !!(
    matched &&
    (action === "archive" || action === "remove") &&
    last?.teamLifecycle.uid &&
    (await heldRoles(last.teamLifecycle.uid)).length
  );
  if (matched && !revokeAgain) {
    const s = last!.teamLifecycle;
    if (
      action === "restore" &&
      s.uid &&
      s.roles.length &&
      !(await heldRoles(s.uid)).length &&
      !(s.kind === "coach" && s.status === "Pending Invite")
    )
      throw new Error(anotherChange);
    return;
  }
  if (last?.state === "deleted") throw new Error("This team record was deleted.");
  const s =
    last && (last.action || last.state !== "active") ? last.teamLifecycle : await snapshot(ref);
  const inactive =
    last?.state === "archived" || last?.state === "removed" || s.status === "Archived";
  if (action === "restore" && !inactive) throw new Error("This person is already on the team.");
  if (action === "archive" && inactive && !last?.action && !revokeAgain)
    throw new Error("This person is already inactive.");
  await guardTeamTarget(ctx, s.uid || s.testUid || null, s.roles);
  const work: Saved = {
    teamLifecycle: s,
    actor: ctx.userId,
    state: last?.state ?? (inactive ? "archived" : "active"),
    action,
    revision: randomUUID(),
    leaseUntil: Date.now() + leaseMs,
  };
  await save(last, work);
  try {
    await execute(work, ctx);
    const finished =
      action === "delete"
        ? {
            ...s,
            name: "Deleted team record",
            email: null,
            uid: null,
            testUid: undefined,
            roles: [],
            avatarUrl: null,
          }
        : s;
    await save(work, {
      ...work,
      teamLifecycle: finished,
      state: completedState[action],
      action: null,
      leaseUntil: 0,
      revision: randomUUID(),
    });
  } catch (error) {
    // The original snapshot survives any partial write. Only the holder can release the lease.
    const released =
      error instanceof ClaimedDraft ? { ...work, state: "active" as const, action: null } : work;
    await save(work, { ...released, leaseUntil: 0, revision: randomUUID() }).catch(() => {});
    throw error;
  }
}

export async function listInactive(ctx: Context): Promise<{ people: InactiveTeamPerson[] }> {
  await assertAdminView(ctx);
  const [rows, coaches] = await Promise.all([
    checked<any[]>(
      adminDb
        .from("staff_invites")
        .select("onboarding")
        .eq("status", "revoked")
        .like("email", "%" + markerDomain),
    ),
    checked<any[]>(
      adminDb
        .from("coaches")
        .select("id,full_name,profile_picture_url")
        .neq("status", "Deleted")
        .or("archived.eq.true,status.eq.Archived"),
    ),
  ]);
  const people: InactiveTeamPerson[] = [];
  const known = new Set<string>();
  for (const row of rows) {
    const saved = row.onboarding as Saved | null;
    if (!saved?.teamLifecycle) continue;
    if (!saved.action && (saved.state === "active" || saved.state === "deleted")) continue;
    const s = saved.teamLifecycle;
    known.add(s.id);
    people.push({
      kind: s.kind,
      id: s.id,
      name: s.name,
      userId: s.uid || s.testUid || undefined,
      avatarUrl: s.avatarUrl,
      roles: s.roles.length ? s.roles : [s.kind === "coach" ? "coach" : "finance"],
      state: saved.state === "removed" ? "removed" : "archived",
      pendingAction: saved.action ?? undefined,
    });
  }
  for (const c of coaches)
    if (!known.has(c.id)) {
      people.push({
        kind: "coach",
        id: c.id,
        name: c.full_name,
        avatarUrl: c.profile_picture_url,
        roles: ["coach"],
        state: "archived",
      });
    }
  people.sort((a, b) => a.name.localeCompare(b.name));
  return { people };
}
