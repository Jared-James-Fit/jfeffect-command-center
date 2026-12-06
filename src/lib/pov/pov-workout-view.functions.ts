import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { povTargetInput } from "./pov-target";

/** The active athlete's List / Focus choice. Tutorial and usage records stay personal. */
export const getPovWorkoutView = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => povTargetInput.parse(input))
  .handler(async ({ context, data }): Promise<"list" | "story"> => {
    const { requirePovTarget } = await import("./require-pov-target.server");
    const target = await requirePovTarget(context, data);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await supabaseAdmin.from("workout_view_prefs").select("view")
      .eq("user_id", target.userId).maybeSingle();
    if (error) throw new Error(error.message);
    return row?.view === "story" ? "story" : "list";
  });
