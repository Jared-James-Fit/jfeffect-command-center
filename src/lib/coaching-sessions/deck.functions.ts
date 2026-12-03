import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * A meeting's presentation (deck.ts, deck.ops.server.ts): read it, edit it
 * (autosaved as ops applied to the deck on file), bring it up to date with the
 * plan, and have Cleo rewrite one slide. Every call is checked as the coach's
 * own (assertStaffReachesClient) before the server writes anything; nothing
 * here reaches the client: the shared screen reads getPresentationFn, which
 * only ever returns what a slide shows.
 */

const uuid = z.string().uuid();
const id = z.string().min(1).max(160).regex(/^[\w:.\-]+$/);
const slideId = z.string().min(1).max(80).regex(/^[\w:.\-]+$/);
const layout = z.enum(["title", "points", "split", "questions", "actions", "data", "quote", "section", "closing"]);
const bulletKind = z.enum(["statement", "question", "action"]);
const templateKey = z.enum(["check_in", "progress_review", "competition_prep", "gameday", "onboarding", "program_review", "nutrition_review", "blank"]);
/** A whole slide or update (undo, redo): read again by normalizeSlide on the server, so only its size is checked here. */
const loose = z
  .record(z.string(), z.unknown())
  .refine((v) => JSON.stringify(v).length <= 60_000, "That slide is too big");

const block = z.discriminatedUnion("kind", [
  z.object({ id, kind: z.literal("visual"), visual: z.enum(["countdown", "records", "training", "bodyweight"]), share: z.boolean() }),
  z.object({ id, kind: z.literal("form_answer"), formId: z.string().min(1).max(80), questionId: z.string().min(1).max(120), label: z.string().max(200), share: z.boolean() }),
  z.object({ id, kind: z.literal("stat"), label: z.string().max(60), value: z.string().max(40), note: z.string().max(140).nullable().optional(), share: z.boolean() }),
  z.object({ id, kind: z.literal("image"), url: z.string().max(600), caption: z.string().max(200).nullable().optional(), share: z.boolean() }),
  z.object({ id, kind: z.literal("video"), url: z.string().max(600), caption: z.string().max(200).nullable().optional(), share: z.boolean() }),
  z.object({ id, kind: z.literal("decisions"), share: z.boolean() }),
  z.object({ id, kind: z.literal("commitments"), owner: z.enum(["coach", "athlete"]), share: z.boolean() }),
]);

export const deckOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("put_slide"), id: slideId, title: z.string().max(200).optional(), subtitle: z.string().max(400).nullable().optional(), minutes: z.number().int().min(0).max(120).nullable().optional() }),
  z.object({ op: z.literal("add_slide"), id: slideId, afterId: slideId.nullable(), layout, title: z.string().max(200).optional() }),
  z.object({ op: z.literal("duplicate"), id: slideId, newId: slideId }),
  z.object({ op: z.literal("remove"), id: slideId }),
  z.object({ op: z.literal("delete_slide"), id: slideId }),
  z.object({ op: z.literal("hide"), id: slideId, hidden: z.boolean() }),
  z.object({ op: z.literal("order"), ids: z.array(slideId).max(60) }),
  z.object({ op: z.literal("layout"), id: slideId, layout }),
  z.object({ op: z.literal("notes"), id: slideId, notes: z.string().max(6000) }),
  z.object({ op: z.literal("bullet_add"), slideId, id, text: z.string().max(600), kind: bulletKind.optional(), share: z.boolean().optional(), afterId: id.nullable().optional() }),
  z.object({ op: z.literal("bullet_edit"), slideId, id, text: z.string().max(600).optional(), kind: bulletKind.optional() }),
  z.object({ op: z.literal("bullet_remove"), slideId, id }),
  z.object({ op: z.literal("bullet_share"), slideId, id, share: z.boolean() }),
  z.object({ op: z.literal("bullet_order"), slideId, ids: z.array(id).max(40) }),
  z.object({ op: z.literal("block_add"), slideId, block }),
  z.object({
    op: z.literal("block_edit"),
    slideId,
    id,
    patch: z.object({ label: z.string().max(60).optional(), value: z.string().max(40).optional(), note: z.string().max(140).nullable().optional(), url: z.string().max(600).optional(), caption: z.string().max(200).nullable().optional() }),
  }),
  z.object({ op: z.literal("block_remove"), slideId, id }),
  z.object({ op: z.literal("block_share"), slideId, id, share: z.boolean() }),
  z.object({ op: z.literal("apply_update"), id: slideId }),
  z.object({ op: z.literal("dismiss_update"), id: slideId }),
  z.object({ op: z.literal("accept_cleo"), id: slideId }),
  z.object({ op: z.literal("dismiss_cleo"), id: slideId }),
  z.object({ op: z.literal("template"), key: templateKey }),
  z.object({ op: z.literal("restore_slide"), slide: loose, afterId: slideId.nullable().optional(), pending: loose.nullable().optional() }),
  z.object({ op: z.literal("meta"), title: z.string().max(200).optional(), template: templateKey.optional() }),
]);

const callerOf = (context: unknown) => {
  const { supabase, userId } = context as { supabase: any; userId: string };
  return { supabase, userId };
};

/** The presentation as the coach edits it: the deck (stored, else the plan's), updates waiting, the forms behind it. */
export const getDeckFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ sessionId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./deck.ops.server");
    return ops.getDeck(callerOf(context), data);
  });

/** The coach's edits, autosaved: applied in order to the deck on file (the first one stores it). */
export const updateDeckFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ sessionId: uuid, ops: z.array(deckOpSchema).min(1).max(40) }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./deck.ops.server");
    return ops.updateDeck(callerOf(context), data as any);
  });

/** Cleo rewrites one slide from what it shows (a draft to accept when the coach edited the slide). */
export const regenerateSlideFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ sessionId: uuid, slideId, instruction: z.string().trim().max(400).nullable().optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./deck.ops.server");
    return ops.regenerateSlide(callerOf(context), data);
  });

/** Read the plan again and bring the deck up to date with it (the coach's edits stay; edited slides get updates to review). */
export const refreshDeckFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ sessionId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const ops = await import("./deck.ops.server");
    return ops.refreshDeck(callerOf(context), data);
  });
