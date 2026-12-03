import { isDone } from "@/lib/requirements/engine";
import type { StaffFormRequirement } from "./staff-form-requirements.functions";

/**
 * The older screens' view of account requirements (the Forms library's
 * "N needed", a client's Forms card, Cleo), read from the one requirements
 * engine (src/lib/requirements) so every screen agrees. Staff only, checked
 * first; a coach sees their own clients' client requirements, the view-only
 * login every client's, the admin everyone's. Read-only.
 */
export async function readStaffFormRequirements(context: { supabase: any; userId: string }, data: { clientId?: string }): Promise<StaffFormRequirement[]> {
  const { whoIsAsking, listPeople } = await import("@/lib/requirements/requirements.server");
  const caller = await whoIsAsking(context);
  if (!caller.admin && !caller.coach && !caller.viewer) throw new Error("Forbidden");
  const { people } = await listPeople(caller, data.clientId ? { clientId: data.clientId } : {});
  const out: StaffFormRequirement[] = [];
  for (const p of people) {
    if (!p.clientId) continue;
    for (const r of p.items) {
      if (!r.live || r.kind !== "client") continue;
      out.push({
        key: r.legacyKey,
        clientId: p.clientId,
        name: p.name,
        title: r.title,
        complete: isDone(r),
        status: r.status,
        occurrence: r.occurrence?.label,
        acceptedAt: r.recordKind === "legal_acceptance" ? r.doneAt : null,
        recordId: r.recordKind === "legal_acceptance" ? (r.recordId ?? undefined) : undefined,
      });
    }
  }
  return out;
}
