import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Json } from "@/integrations/supabase/types";
import type { OrganizationSettings } from "./client-service-organization";

const ACTION = "service_classifications_saved";
const CONFLICT = "Services changed elsewhere. Reload the classifications and try again.";

export type SettingsEvent = {
  id: string;
  client_id: string;
  details: { settings: OrganizationSettings };
};

export function organizationEvents(db: Pick<SupabaseClient, "from">) {
  return db
    .from("client_activity_log")
    .select("id, client_id, details")
    .eq("action", ACTION)
    .eq("actor_role", "system")
    .is("actor_user_id", null)
    .order("created_at", { ascending: false });
}

type StaffContext = { supabase: Pick<SupabaseClient, "from" | "rpc">; userId: string };

/** Match the existing organization policy before any server-owned write. */
export async function serviceOrganizationPermission(context: StaffContext, clientId: string) {
  const { data: admin, error } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  });
  if (error) throw new Error("Couldn't check service organization permissions.");
  if (admin === true) return { editable: true, canManageMembership: true };

  const { data: coach, error: coachError } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "coach",
  });
  if (coachError) throw new Error("Couldn't check service organization permissions.");
  const { data: clients, error: scopeError } = coach
    ? await context.supabase.rpc("coached_client_ids")
    : { data: null, error: null };
  if (scopeError) throw new Error("Couldn't check the assigned clients.");
  return { editable: !!clients?.includes(clientId), canManageMembership: false };
}

type SaveInput = { clientId: string; revision: string | null; settings: OrganizationSettings };

/** A single append can succeed for each previous revision, including the first save. */
export function nextRevision(input: SaveInput, signingKey: string): string {
  const hex = createHmac("sha256", signingKey)
    .update(`${ACTION}:${input.clientId}:${input.revision ?? "initial"}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function saveOrganizationSettings(
  context: StaffContext,
  input: SaveInput,
  writer: Pick<SupabaseClient, "from">,
  signingKey: string,
) {
  const permission = await serviceOrganizationPermission(context, input.clientId);
  if (!permission.editable)
    throw new Error("Only the assigned coach or an admin can save services.");

  const { data: latest, error: readError } = await organizationEvents(context.supabase)
    .eq("client_id", input.clientId)
    .order("id")
    .limit(1)
    .maybeSingle();
  if (readError) throw new Error("Couldn't read the saved classifications.");
  if ((latest?.id ?? null) !== input.revision) throw new Error(CONFLICT);

  // Client activity policies require client-authored events to name their own login.
  // A system-owned event records the checked staff actor separately and cannot be spoofed by a client.
  const revision = nextRevision(input, signingKey);
  const { error } = await writer.from("client_activity_log").insert({
    id: revision,
    client_id: input.clientId,
    actor_user_id: null,
    actor_role: "system",
    action: ACTION,
    details: { settings: input.settings, staff_user_id: context.userId } satisfies Json,
  });
  if (error?.code === "23505") throw new Error(CONFLICT);
  if (error) throw new Error("Couldn't save the service classifications.");
  return { revision, preferences: input.settings };
}
