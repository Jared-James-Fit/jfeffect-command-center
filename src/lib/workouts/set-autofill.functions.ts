import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { povTargetInput } from "@/lib/pov/pov-target";
import { POV_SESSION_HEADER } from "@/lib/pov/pov-rules";

const owner = z.object({ ownerId: z.string().uuid() });
const field = "workout_set_autofill";

export const getWorkoutSetAutofill = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator(owner.extend({ pov: povTargetInput.nullable() }))
  .handler(async ({ context, data }) => {
    // A queued request for a previous login must never run as the next one.
    if (context.userId !== data.ownerId) throw new Error("Account changed");
    let userId = context.userId;
    if (data.pov) {
      const { requirePovTarget } = await import("@/lib/pov/require-pov-target.server");
      userId = (await requirePovTarget(context, data.pov)).userId;
    } else if (getRequestHeader(POV_SESSION_HEADER)) {
      throw new Error("Preview target required");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: result, error } = await supabaseAdmin.auth.admin.getUserById(userId);
    if (error || !result.user) throw new Error("Couldn’t read logging preferences");
    const value = result.user.user_metadata?.[field];
    return typeof value === "boolean" ? value : null;
  });

export const setWorkoutSetAutofill = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(owner.extend({ enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    if (context.userId !== data.ownerId || getRequestHeader(POV_SESSION_HEADER)) throw new Error("Account changed");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: result, error } = await supabaseAdmin.auth.admin.updateUserById(context.userId, {
      user_metadata: { [field]: data.enabled },
    });
    if (error || result.user?.user_metadata?.[field] !== data.enabled) throw new Error("Couldn’t save logging preferences");
  });
