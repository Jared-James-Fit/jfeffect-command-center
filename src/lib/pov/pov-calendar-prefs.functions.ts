import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { povTargetInput } from "./pov-target";

/** Start the preview's local calendar controls with the athlete's saved view. */
export const getPovCalendarPreferences = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => povTargetInput.parse(input))
  .handler(async ({ context, data }) => {
    const { requirePovTarget } = await import("./require-pov-target.server");
    const target = await requirePovTarget(context, data);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await supabaseAdmin.from("calendar_view_prefs").select("prefs")
      .eq("user_id", target.userId).maybeSingle();
    if (error) throw new Error(error.message);
    return row?.prefs ?? null;
  });
