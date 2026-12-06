import { expertReviewFor, isGeneralOptimizationRequest } from "./expert-review-asks";
import { isProgramRoadmapRequest } from "./extension-roadmap";

export const THREAD_FIELDS = "id,thread_id,parent_id,instruction,target_kind,client_id,focus_block_id,template_id,personalize_client_id,status,created_at,updated_at";
type Scope = { target_kind: string; client_id?: string | null; focus_block_id?: string | null; template_id?: string | null; personalize_client_id?: string | null };

export function sameProgramScope(a: Scope, b: Scope) {
  return a.target_kind === b.target_kind && (a.target_kind === "client"
    ? a.client_id === b.client_id && (a.focus_block_id ?? null) === (b.focus_block_id ?? null)
    : a.template_id === b.template_id && (a.personalize_client_id ?? null) === (b.personalize_client_id ?? null));
}

export function isStandaloneProgramAsk(instruction: string) {
  return isProgramRoadmapRequest(instruction) || !!expertReviewFor(instruction) || isGeneralOptimizationRequest(instruction);
}

async function threadPointer(db: any, id: string) {
  const { data, error } = await db.from("program_ai_edits").select(THREAD_FIELDS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

/** A side turn points at the original conversation root, never a different athlete, block or template. */
export async function getPlanningParentThread(db: any, edit: any): Promise<string | null> {
  if (edit.id !== edit.thread_id || !edit.parent_id || edit.parent_id === edit.id || !isStandaloneProgramAsk(edit.instruction)) return null;
  const root = await threadPointer(db, edit.parent_id);
  return root && root.id === root.thread_id && sameProgramScope(root, edit) ? root.id : null;
}

/** Resolve a physical turn ID even after its worker rejoined a completed answer to the original thread. */
export async function readProgramConversation(db: any, id: string, fields: string) {
  const pointer = await threadPointer(db, id);
  if (!pointer) throw new Error("That conversation wasn't found.");
  const sideParent = await getPlanningParentThread(db, pointer);
  const threadId = sideParent ?? pointer.thread_id;
  if (pointer.thread_id !== pointer.id) {
    const root = await threadPointer(db, pointer.thread_id);
    if (!root || root.id !== root.thread_id || !sameProgramScope(root, pointer)) throw new Error("That conversation is about another program.");
  }
  const ownerColumn = pointer.target_kind === "client" ? "client_id" : "template_id";
  const { data, error } = await db.from("program_ai_edits").select(fields)
    .eq("target_kind", pointer.target_kind).eq(ownerColumn, pointer[ownerColumn])
    .or(`thread_id.eq.${threadId},parent_id.eq.${threadId}`).order("created_at").order("id");
  if (error) throw new Error(error.message);
  const turns = (data ?? []).filter((turn: any) => sameProgramScope(turn, pointer) && (
    turn.thread_id === threadId || (turn.id === turn.thread_id && turn.parent_id === threadId && isStandaloneProgramAsk(turn.instruction))
  )).map((turn: any) => ({ ...turn, planningSideTurn: turn.thread_id !== threadId }));
  // A template proposal may have become an independent edit between these reads. Poll its own ID.
  if (sideParent && !turns.some((turn: any) => turn.id === pointer.id)) {
    turns.push({ ...pointer, planningSideTurn: true });
  }
  return { threadId: threadId as string, scope: pointer as Scope, turns };
}
