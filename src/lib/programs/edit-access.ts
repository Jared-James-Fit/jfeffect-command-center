/**
 * Who made each library program, and who may edit it (20271217090000).
 *
 * Reads and writes go through the caller's own login: RLS decides. The grant
 * (pl_template_editors) and the request (pl_template_edit_requests) are the
 * only ways another coach gains edit access to a program they didn't make.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";

const sb = supabase as any;

export type Creator = { name: string; isAdmin: boolean };
export type EditRequest = {
  id: string;
  template_id: string;
  requested_by: string;
  message: string | null;
  status: "pending" | "approved" | "declined" | "cancelled";
  decision_note: string | null;
  created_at: string;
};

export async function loadCreators(ownerIds: string[]): Promise<Map<string, Creator>> {
  const ids = [...new Set(ownerIds.filter(Boolean))];
  const out = new Map<string, Creator>();
  if (ids.length === 0) return out;
  const { data, error } = await sb.rpc("program_creator_names", { _user_ids: ids });
  if (error) return out; // a name is nice to have: the card falls back to "By a verified coach"
  for (const r of (data ?? []) as Array<{ user_id: string; name: string; is_admin: boolean }>) {
    out.set(r.user_id, { name: r.name, isAdmin: !!r.is_admin });
  }
  return out;
}

/** The programs this person was granted edit access to, and their own requests. */
export async function loadEditAccess(userId: string): Promise<{ granted: Set<string>; mine: Map<string, EditRequest> }> {
  const [g, r] = await Promise.all([
    sb.from("pl_template_editors").select("template_id").eq("user_id", userId),
    sb.from("pl_template_edit_requests").select("*").eq("requested_by", userId).order("created_at", { ascending: false }),
  ]);
  const granted = new Set<string>(((g.data ?? []) as Array<{ template_id: string }>).map((x) => x.template_id));
  const mine = new Map<string, EditRequest>();
  for (const req of (r.data ?? []) as EditRequest[]) if (!mine.has(req.template_id)) mine.set(req.template_id, req);
  return { granted, mine };
}

/** Every request waiting on the admin (admin only: RLS gives anyone else just their own). */
export async function loadPendingRequests(): Promise<EditRequest[]> {
  const { data, error } = await sb.from("pl_template_edit_requests").select("*").eq("status", "pending").order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as EditRequest[];
}

export async function requestEditAccess(templateId: string, message: string) {
  const { data: au } = await supabase.auth.getUser();
  if (!au.user) throw new Error("Sign in to ask for edit access.");
  const { error } = await sb.from("pl_template_edit_requests").insert({
    template_id: templateId,
    requested_by: au.user.id,
    message: message.trim().slice(0, 1000) || null,
  });
  if (error) {
    if (String(error.code) === "23505") throw new Error("You already asked for this one. The admin will see it.");
    throw error;
  }
}

export async function withdrawEditRequest(requestId: string) {
  const { error } = await sb.from("pl_template_edit_requests").update({ status: "cancelled" }).eq("id", requestId).eq("status", "pending");
  if (error) throw error;
}

export async function decideEditRequest(requestId: string, approve: boolean, note?: string) {
  const { error } = await sb.rpc("pl_template_edit_request_decide", { _request_id: requestId, _approve: approve, _note: note ?? null });
  if (error) throw error;
}

/** Edit access for the signed-in person, read once for the library and the builder. */
export function useEditAccess() {
  const { user, coachPov } = useAuth();
  return useQuery({
    queryKey: ["pl-edit-access", user?.id, coachPov?.id ?? null],
    enabled: !!user?.id,
    queryFn: () => loadEditAccess(user!.id),
    staleTime: 30_000,
  });
}
