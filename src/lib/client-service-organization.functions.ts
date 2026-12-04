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
    const record = (await loadServiceOrganizations(db, [data.clientId])).get(data.clientId);
    if (!record) throw new Error("Client not found");
    return { ...record.organization, editable: !viewOnly && record.storageAvailable };
  });

export const saveServiceOrganizationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    clientInput
      .extend({
        expected: settingsInput,
        settings: settingsInput,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { assertStaffReachesClient } = await import("@/lib/staff-client-access.server");
    await assertStaffReachesClient(context.supabase, context.userId, data.clientId);
    const table = () => (context.supabase as any).from("client_service_organization");
    const empty = (s: z.infer<typeof settingsInput>) =>
      !s.primary && !Object.keys(s.overrides).length;
    const conflict = "Services changed elsewhere. Reopen Manage Services and try again.";
    if (empty(data.expected)) {
      if (empty(data.settings)) return;
      const { error } = await table().insert({ client_id: data.clientId, settings: data.settings });
      if (error) throw new Error(error.code === "23505" ? conflict : error.message);
      return;
    }
    const write = empty(data.settings)
      ? table().delete()
      : table().update({ settings: data.settings });
    const { data: changed, error } = await write
      .eq("client_id", data.clientId)
      .eq("settings", JSON.stringify(data.expected))
      .select("client_id");
    if (error) throw new Error(error.message);
    if (!changed?.length) throw new Error(conflict);
  });
