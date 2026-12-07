import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const getStaffIdentity = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => z.object({ targetUserId: z.string().uuid().optional() }).parse(value))
  .handler(async ({ context, data }) => (await import("./staff-identity.server")).readStaffIdentity(context, data.targetUserId));

export const saveStaffIdentity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => z.object({
    targetUserId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(150).optional(),
    phone: z.string().trim().max(40).optional(),
    avatar: z.string().max(180).nullable().optional(),
  }).strict().parse(value))
  .handler(async ({ context, data }) => {
    const { targetUserId, ...patch } = data;
    return (await import("./staff-identity.server")).writeStaffIdentity(context, targetUserId, patch);
  });
