/**
 * Cleo on the coaching program library (manage_program_template): rename,
 * duplicate, archive (Cleo's delete, which can be restored), restore and
 * sharing. Runs with the asker's own session, so RLS and the template guard
 * trigger decide what they may change, exactly as the library's own buttons:
 * only the owner (or the admin) archives or changes sharing; a team-shared
 * program can be renamed or copied by any coach.
 *
 * Sharing never touches client programs, logged workouts or copies other
 * coaches made: those are independent rows.
 */
import { SHARING_LEVELS } from "@/lib/programs/sharing-levels";
import type { ProgramVisibility } from "@/lib/programs/audience";
import type { TaskChange, TaskCheck } from "@/lib/tasks/task-model";

type Db = any;

export type TemplateOp = "rename" | "duplicate" | "archive" | "restore" | "share";
export type TemplateParams = { template_id: string; op: TemplateOp; name?: string; sharing?: ProgramVisibility };
export type TemplateState = { name: string; archived: boolean; visibility: ProgramVisibility };

export function sharingLabel(v: string | null | undefined): string {
  return SHARING_LEVELS.find((l) => l.key === v)?.label ?? "Only me";
}

async function read(db: Db, id: string): Promise<TemplateState | null> {
  const { data } = await db.from("pl_templates").select("name, archived, visibility").eq("id", id).maybeSingle();
  return data ? { name: data.name, archived: !!data.archived, visibility: (data.visibility ?? "private") as ProgramVisibility } : null;
}

/** What the card says it will do. Throws when there's nothing to do. */
export async function describeTemplateAction(db: Db, p: TemplateParams): Promise<string> {
  const t = await read(db, p.template_id);
  if (!t) throw new Error("I couldn't find that program in the library.");
  switch (p.op) {
    case "rename":
      if (p.name === t.name) throw new Error(`It's already called "${t.name}".`);
      return `Rename "${t.name}" → "${p.name}".`;
    case "duplicate":
      return `Copy "${t.name}" as "${p.name ?? `${t.name} (copy)`}". The copy is private to you; the original, its clients and its sharing stay as they are.`;
    case "archive":
      if (t.archived) throw new Error(`"${t.name}" is already archived.`);
      return `Archive "${t.name}": it leaves the library (and anyone it's shared with). Clients already on it keep their programs and history. It can be restored.`;
    case "restore":
      if (!t.archived) throw new Error(`"${t.name}" isn't archived.`);
      return `Restore "${t.name}" to the library, shared as before (${sharingLabel(t.visibility)}).`;
    case "share":
      if (p.sharing === t.visibility) throw new Error(`"${t.name}" is already "${sharingLabel(t.visibility)}".`);
      return `Sharing for "${t.name}": ${sharingLabel(t.visibility)} → ${sharingLabel(p.sharing)}. Client programs and copies other coaches made don't change.`;
  }
}

/** The change itself, as the asker. A copy's id comes back in `made`. */
export async function executeTemplateAction(sb: Db, userId: string, p: TemplateParams): Promise<{ result: string; link?: { href: string; label: string }; made?: Record<string, string> }> {
  const { data: tpl, error: readError } = await sb.from("pl_templates").select("*").eq("id", p.template_id).maybeSingle();
  if (readError) throw new Error(readError.message);
  if (!tpl) throw new Error("That program isn't in your library.");
  const update = async (patch: Record<string, unknown>, what: string) => {
    const { data, error } = await sb.from("pl_templates").update(patch).eq("id", p.template_id).select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error(`You can't ${what} this program. Only its owner or the admin can.`);
  };
  switch (p.op) {
    case "rename":
      await update({ name: p.name }, "rename");
      return { result: `Renamed to "${p.name}".` };
    case "archive":
      await update({ archived: true }, "archive");
      return { result: `"${tpl.name}" archived. Restore it from Archived in the library.` };
    case "restore":
      await update({ archived: false }, "restore");
      return { result: `"${tpl.name}" is back in the library.` };
    case "share":
      await update({ visibility: p.sharing }, "change the sharing of");
      return { result: `Sharing: ${sharingLabel(p.sharing)}.` };
    case "duplicate": {
      const { id: _i, created_at: _c, updated_at: _u, created_by: _b, owner_user_id: _o, owner_role: _or, visibility: _v, payload_revision: _pr, archived_at: _aa, archived_by: _ab, ...rest } = tpl;
      const { data: roles } = await sb.from("user_roles").select("role").eq("user_id", userId);
      const { data, error } = await sb
        .from("pl_templates")
        .insert({
          ...rest,
          name: p.name ?? `${tpl.name} (copy)`,
          owner_role: (roles ?? []).some((r: { role: string }) => r.role === "admin") ? "admin" : "coach",
          owner_user_id: userId,
          created_by: userId,
          visibility: "private",
          archived: false,
        })
        .select("id, name")
        .single();
      if (error) throw new Error(error.message);
      return { result: `Copied as "${data.name}" (private to you).`, link: { href: `/admin/program-library/${data.id}`, label: "Open the copy" }, made: { template_id: data.id } };
    }
  }
}

export async function readTemplateBefore(db: Db, p: TemplateParams): Promise<TemplateState | null> {
  return read(db, p.template_id);
}

export type TemplateUndo =
  | { type: "restore_template"; id: string; before: TemplateState; after: TemplateState }
  | { type: "archive_template_copy"; id: string };

/** Reads it back; the undo is only offered when what it asked for is what's there. */
export async function verifyTemplateAction(
  db: Db,
  p: TemplateParams,
  before: TemplateState | null,
  made: Record<string, string> | null,
): Promise<{ checks: TaskCheck[]; changes: TaskChange[]; undo: TemplateUndo | null }> {
  if (p.op === "duplicate") {
    const id = made?.template_id;
    const copy = id ? await read(db, id) : null;
    const ok = !!copy && !copy.archived && copy.visibility === "private";
    return {
      checks: [{ label: "Copy in the library, private to you", ok }],
      changes: ok ? [{ kind: "added", label: "Program", after: copy!.name }] : [],
      undo: ok ? { type: "archive_template_copy", id: id! } : null,
    };
  }
  const now = await read(db, p.template_id);
  const checks: TaskCheck[] = [];
  if (p.op === "rename") checks.push({ label: `Named "${p.name}"`, ok: now?.name === p.name });
  if (p.op === "archive") checks.push({ label: "Archived", ok: now?.archived === true });
  if (p.op === "restore") checks.push({ label: "Back in the library", ok: now?.archived === false });
  if (p.op === "share") checks.push({ label: `Sharing: ${sharingLabel(p.sharing)}`, ok: now?.visibility === p.sharing });
  const changes: TaskChange[] = [];
  if (before && now) {
    if (before.name !== now.name) changes.push({ kind: "changed", label: "Name", before: before.name, after: now.name });
    if (before.archived !== now.archived) changes.push({ kind: "changed", label: "In the library", before: before.archived ? "Archived" : "Yes", after: now.archived ? "Archived" : "Yes" });
    if (before.visibility !== now.visibility) changes.push({ kind: "changed", label: "Sharing", before: sharingLabel(before.visibility), after: sharingLabel(now.visibility) });
  }
  const ok = checks.every((c) => c.ok);
  return { checks, changes, undo: ok && before && now ? { type: "restore_template", id: p.template_id, before, after: now } : null };
}

/** Takes it back with the asker's session, only while nobody changed it since. */
export async function undoTemplateAction(sb: Db, u: TemplateUndo): Promise<string> {
  if (u.type === "archive_template_copy") {
    const { data, error } = await sb.from("pl_templates").update({ archived: true }).eq("id", u.id).select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error("That copy couldn't be archived.");
    return "Copy archived.";
  }
  const cur = await read(sb, u.id);
  if (!cur) throw new Error("That program is gone.");
  if (cur.name !== u.after.name || cur.archived !== u.after.archived || cur.visibility !== u.after.visibility) {
    throw new Error("That program was changed again since. Change it in the library instead.");
  }
  const patch: Record<string, unknown> = {};
  if (cur.name !== u.before.name) patch.name = u.before.name;
  if (cur.archived !== u.before.archived) patch.archived = u.before.archived;
  if (cur.visibility !== u.before.visibility) patch.visibility = u.before.visibility;
  if (!Object.keys(patch).length) return "Nothing to put back.";
  const { data, error } = await sb.from("pl_templates").update(patch).eq("id", u.id).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("That program couldn't be put back.");
  return "Program put back the way it was.";
}
