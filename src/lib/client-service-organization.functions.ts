import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { SERVICE_KEYS } from "./client-service-organization";

const clientInput = z.object({ clientId: z.string().uuid() });
const settingsInput = z.object({
  overrides: z.record(z.enum(SERVICE_KEYS), z.boolean()),
  primary: z.enum(SERVICE_KEYS).nullable(),
});

export const getServiceOrganizationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => clientInput.parse(input))
  .handler(async ({ data, context }) => {
    const { readClientFor } = await import("@/lib/permissions.server");
    const { assertStaffReachesClient } = await import("@/lib/staff-client-access.server");
    const { db, viewOnly } = await readClientFor(context);
    if (!viewOnly) await assertStaffReachesClient(context.supabase, context.userId, data.clientId);
    const { loadServiceOrganizations } = await import("./client-service-organization.server");
    const { serviceOrganizationPermission } = await import("./client-service-settings.server");
    const [records, permission] = await Promise.all([
      loadServiceOrganizations(db, [data.clientId]),
      viewOnly
        ? { editable: false, canManageMembership: false }
        : serviceOrganizationPermission(context, data.clientId),
    ]);
    const record = records.get(data.clientId);
    if (!record) throw new Error("Client not found");
    return {
      ...record.organization,
      ...permission,
      billing: record.billing,
      revision: record.revision,
    };
  });

export const saveServiceOrganizationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    clientInput
      .extend({
        revision: z.string().uuid().nullable(),
        settings: settingsInput,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { saveOrganizationSettings } = await import("./client-service-settings.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { linkSigningKey } = await import("@/lib/link-signing-key.server");
    const key = linkSigningKey();
    if (!key) throw new Error("Service organization is temporarily unavailable.");
    return saveOrganizationSettings(context, data, supabaseAdmin, key);
  });
