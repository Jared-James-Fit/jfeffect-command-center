import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ROSTER_TYPES } from "./coach-roster";

export const getCoachingRoster = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./coach-roster.server")).readRoster(context));

export const addRosterClient = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    id: z.string().uuid(), name: z.string().trim().min(1).max(200),
    email: z.string().trim().max(254).optional(), phone: z.string().trim().max(50).optional(),
    coachingType: z.enum(ROSTER_TYPES), invite: z.boolean().default(false),
  }))
  .handler(async ({ context, data }) => (await import("./coach-roster.server")).createRosterClient(context, data));

export const sendCoachHandoff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ clientId: z.string().uuid(), coachId: z.string().uuid() }))
  .handler(async ({ context, data }) => (await import("./coach-roster.server")).requestHandoff(context, data.clientId, data.coachId));

export const answerCoachHandoff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ requestId: z.string().uuid(), action: z.enum(["accept", "decline", "cancel"]) }))
  .handler(async ({ context, data }) => (await import("./coach-roster.server")).decideHandoff(context, data.requestId, data.action));
