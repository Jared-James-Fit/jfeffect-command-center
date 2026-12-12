/**
 * Manage account (Dec 11 2026): read an account for the one Manage account
 * sheet, and apply a change to it. Admins only; billing is never touched.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const uuid = z.string().uuid();
const labelValue = z.boolean().optional();

async function adminDb() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

export const getManageAccountFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { assertAccountAdmin, readManageAccount } = await import("./manage-account.server");
    await assertAccountAdmin(context as any);
    return readManageAccount(await adminDb(), data.clientId);
  });

export const applyManageAccountFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        clientId: uuid,
        expected: z.object({
          tier: z.enum(["coaching", "self_serve"]),
          coach_id: uuid.nullable(),
          enrollment_id: uuid.nullable(),
          override_id: uuid.nullable(),
        }),
        target: z.object({
          tier: z.enum(["coaching", "self_serve"]),
          coachId: uuid.nullable(),
          packageId: uuid.nullable(),
          access: z.enum(["standard", "complimentary", "external"]),
          labels: z.object({
            personal_training: labelValue,
            competition_prep: labelValue,
            nutrition: labelValue,
            handling: labelValue,
          }),
        }),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { assertAccountAdmin, applyManageAccount } = await import("./manage-account.server");
    await assertAccountAdmin(context as any);
    const { linkSigningKey } = await import("@/lib/link-signing-key.server");
    const key = linkSigningKey();
    if (!key) throw new Error("Saving is unavailable right now.");
    return applyManageAccount(context as any, await adminDb(), data, key);
  });
