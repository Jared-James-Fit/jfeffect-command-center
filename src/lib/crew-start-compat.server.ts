import { createHash } from "node:crypto";
import { linkedStaffFor, OWNER_PERSONAL } from "./linked-inbox.server";

type Context = Parameters<typeof linkedStaffFor>[0];
type Db = Context["supabase"];
type Input = { name: string | null; userIds: string[]; requestId: string };
type Start = { group_id: string; invited: string[]; repeated?: boolean };
type Group = { name: string; description: string | null; archived: boolean };
type Person = { user_id: string; is_coach: boolean; name: string };

function checked<T>(result: { data: T; error: unknown }): T {
  if (result.error) throw new Error("Couldn’t verify this group chat. Try again.");
  return result.data;
}

function markers(sender: string, input: Input) {
  const users = [...new Set(input.userIds)].sort();
  const hash = createHash("sha256").update(JSON.stringify([sender, input.requestId, input.name, users])).digest("hex");
  return { pending: `crew-start:pending:${hash}`, done: `crew-start:done:${hash}` };
}

function ownedGroup(db: Db, id: string, sender: string) {
  return db.from("chat_groups").select("name,description,archived")
    .eq("id", id).eq("kind", "crew").eq("created_by", sender).maybeSingle();
}

/** Only the JWT's own visible, previously completed request is a receipt. */
export async function readLinkedCrewReceipt(context: Context, input: Input): Promise<Start | null> {
  const { userId, supabase: member } = context;
  if (userId !== OWNER_PERSONAL) throw new Error("Not allowed");
  const row = checked<Group | null>(await ownedGroup(member, input.requestId, userId));
  if (!row) return null;
  const mark = markers(userId, input);
  if (row.description === mark.pending && row.archived && row.name === "") return null;
  if (row.description !== mark.done || row.archived || !row.name) throw new Error("This request belongs to another chat.");
  const status = checked(await member.rpc("chat_crew_status", { _group_id: input.requestId, _uid: userId }));
  if (status !== "joined") throw new Error("This chat is no longer in your inbox.");
  return { group_id: input.requestId, invited: [], repeated: true };
}

async function memberFacts(member: Db, service: Db, id: string) {
  const [eligible, staffRole, activeCoach, author] = await Promise.all([
    member.rpc("chat_community_ok", { _uid: id }),
    service.rpc("community_is_staff", { _user_id: id }),
    service.rpc("is_coach_or_admin", { _user_id: id }),
    service.rpc("community_author", { _user_id: id }),
  ]);
  return {
    eligible: checked(eligible) === true && checked(staffRole) === false && checked(activeCoach) === false,
    author: checked<Person | null>(author),
  };
}

export async function createLinkedCrew(context: Context, service: Db, input: Input): Promise<Start> {
  const { userId: sender, supabase: member } = context;
  const id = input.requestId;
  if (sender !== OWNER_PERSONAL) throw new Error("Not allowed");
  const staff = await linkedStaffFor(context);
  const [visible, self] = await Promise.all([member.rpc("can_view_community"), memberFacts(member, service, sender)]);
  if (checked(visible) !== true || !self.eligible || self.author?.is_coach !== true || self.author.user_id !== sender) {
    throw new Error("Not allowed");
  }
  const prior = await readLinkedCrewReceipt(context, input);
  if (prior) return prior;

  const mark = markers(sender, input);
  const requested = [...new Set(input.userIds)].filter((uid) => uid !== sender && uid !== staff);
  if (!requested.length || requested.length > 29) throw new Error("Pick between 1 and 29 people.");
  // The same community directory as the picker handles active status, privacy
  // and public author identity. Also exclude active coach records without a
  // role badge. The invite RPC checks recipient eligibility again at commit.
  const [directory, roles, coaches] = await Promise.all([
    member.rpc("community_members"),
    service.from("user_roles").select("user_id").in("user_id", requested).in("role", ["admin", "coach"]),
    service.from("coaches").select("user_id").in("user_id", requested).eq("status", "Active").eq("archived", false),
  ]);
  const staffIds = new Set([...checked<{ user_id: string }[]>(roles), ...checked<{ user_id: string }[]>(coaches)].map((row) => row.user_id));
  const names = new Map<string, string>();
  for (const { author } of checked<{ author: Person }[]>(directory)) {
    if (author?.is_coach === false && requested.includes(author.user_id) && !staffIds.has(author.user_id)) {
      names.set(author.user_id, author.name || "Member");
    }
  }

  const groups = () => service.from("chat_groups");
  const members = () => service.from("chat_group_members");

  // Nothing is written for an ineligible selection. An interrupted request can
  // still finish if its invitees' eligibility changed after their invites committed.
  let existing = checked<Group | null>(await ownedGroup(service, id, sender));
  if (!existing) {
    if (!names.size) throw new Error("None of them can be added.");
    const started = await groups().insert({ id, name: "", kind: "crew", archived: true,
      description: mark.pending, created_by: sender, permission_mode: "everyone" });
    if (started.error && started.error.code !== "23505") throw new Error("Couldn’t start the group chat. Try again.");
    if (started.error) existing = checked<Group | null>(await ownedGroup(service, id, sender));
    if (started.error && !existing) throw new Error("This request belongs to another chat.");
  }
  if (existing) {
    if (existing.description === mark.done) {
      const receipt = await readLinkedCrewReceipt(context, input);
      if (receipt) return receipt;
      throw new Error("This chat is no longer in your inbox.");
    }
    if (existing.description !== mark.pending || !existing.archived || existing.name !== "") {
      throw new Error("This request belongs to another chat.");
    }
  }
  // A private, unnamed draft. The only membership this server writes is the
  // verified sender's own. Recipients always go through authenticated crew_invite.
  const ownerMember = existing ? checked<{ status: string } | null>(await members().select("status")
    .eq("group_id", id).eq("user_id", sender).maybeSingle()) : null;
  if (!ownerMember) {
    const creator = await members().insert({
      group_id: id, user_id: sender, role: "member", status: "joined", joined_at: new Date().toISOString(), added_by: sender,
    });
    if (creator.error && creator.error.code !== "23505") throw new Error("Couldn’t finish starting the chat. Try again.");
  }
  const creatorStatus = checked(await member.rpc("chat_crew_status", { _group_id: id, _uid: sender }));
  if (creatorStatus !== "joined") throw new Error("This chat is no longer in your inbox.");

  const recordedInvites = async () => {
    const rows = checked<{ user_id: string }[]>(await members().select("user_id")
      .eq("group_id", id).eq("invited_by", sender).in("user_id", requested));
    return rows.map((r) => r.user_id);
  };
  let invited = await recordedInvites();
  if (!invited.length) {
    // Another submit may have completed and its members may since have left.
    // Only a still-owned, matching unfinished creation may issue an invitation.
    const current = checked<Group | null>(await ownedGroup(service, id, sender));
    if (!current || current.description !== mark.pending || !current.archived || current.name !== "") {
      const receipt = await readLinkedCrewReceipt(context, input);
      if (receipt) return receipt;
      throw new Error("This chat is no longer in your inbox.");
    }
    if (!names.size) throw new Error("None of them can be added.");
    const call = await member.rpc("crew_invite", { _group_id: id, _users: [...names.keys()] });
    if (!call.error && (!Array.isArray(call.data?.invited) || call.data.invited.some((uid: string) => !names.has(uid)))) {
      throw new Error("Couldn’t verify the group invitations. Try again.");
    }
    // A lost response or a simultaneous call can leave a committed invite.
    // Even a declined/expired invite counts here: a replay never renews it.
    invited = call.data?.invited?.length && !call.error ? call.data.invited : await recordedInvites();
    if (!invited.length) throw new Error(call.error ? "Couldn’t verify the group invitations. Try again." : "None of them can be added.");
  }
  const autoName = [self.author.name, ...invited.slice(0, 2).map((uid) => names.get(uid) ?? "Member")].join(", ")
    + (invited.length > 2 ? ` +${invited.length - 2}` : "");
  const finalName = Array.from(input.name?.trim() || autoName).slice(0, 60).join("");
  const published = checked<{ id: string } | null>(await groups().update({
    name: finalName, description: mark.done, archived: false,
  }).eq("id", id).eq("created_by", sender).eq("kind", "crew").eq("name", "").eq("archived", true)
    .eq("description", mark.pending).select("id").maybeSingle());
  if (!published) {
    const receipt = await readLinkedCrewReceipt(context, input);
    if (receipt) return receipt;
    throw new Error("Couldn’t finish starting the chat. Try again.");
  }
  return { group_id: id, invited };
}
