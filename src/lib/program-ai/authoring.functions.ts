import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { programAuthoringReadiness } from "./authoring-readiness";

/** The scoped plan and its most recent coach roadmap, including turns older than the chat resume window. */
export const getProgramAuthoringFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ clientId: z.string().uuid(), focusBlockId: z.string().uuid() }).parse(input))
  .handler(async ({ context, data }) => {
    const { assertStaffReachesClient } = await import("@/lib/staff-client-access.server");
    await assertStaffReachesClient(context.supabase, context.userId, data.clientId);
    const { loadClientSnapshot } = await import("./load.server");
    const { snap } = await loadClientSnapshot(context.supabase, data.clientId, { focusBlockId: data.focusBlockId });
    const ids = snap.blocks.map(block => block.id).join(",");
    // An unscoped roadmap may only be saved for a single block. A later edit in its
    // thread can supersede the turn while its saved outline is still worth reopening.
    const scope = `focus_block_id.in.(${ids}),and(focus_block_id.is.null,result->program->blocks->0->>id.in.(${ids}))`;
    const { data: saved, error } = await context.supabase.from("program_ai_edits")
      .select("id,created_at,answer:result->>answer")
      .eq("target_kind", "client").eq("client_id", data.clientId)
      .or(scope)
      .not("result->>extensionRoadmap", "is", null)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (error) throw new Error(error.message);
    const roadmap = saved && typeof saved.answer === "string" && saved.answer.length
      ? { id: saved.id, answer: saved.answer, createdAt: saved.created_at }
      : null;
    return { ...programAuthoringReadiness(snap), roadmap };
  });
