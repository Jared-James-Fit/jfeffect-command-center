import { linkedStaffFor } from "@/lib/linked-inbox.server";

/** Resolve only the explicitly delegated Work messenger operation. */
export async function linkedCoachingWork(context: Parameters<typeof linkedStaffFor>[0]) {
  const ownerId = await linkedStaffFor(context);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return { ownerId, db: supabaseAdmin };
}
