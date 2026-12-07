import type { QueryClient } from "@tanstack/react-query";
import { STAFF_IDENTITY_QUERY_KEYS, type StaffIdentity } from "./staff-identity";

/** Refresh only identity-dependent views. Immediately update the two active
 * identity caches; then refetch the rest from their own authorized APIs. */
export function refreshStaffIdentity(qc: QueryClient, identity?: StaffIdentity) {
  if (identity) {
    qc.setQueriesData<StaffIdentity>({ queryKey: ["staff-identity"], predicate: q => q.queryKey[2] === identity.userId }, old => old ? identity : old);
    qc.setQueryData(["app-shell-me", identity.userId, null], { name: identity.name, pic: identity.avatar });
    qc.setQueriesData<{ members?: Array<{ user_id: string; name: string | null; avatar_url: string | null }> }>({ queryKey: ["team-access"] }, old =>
      old?.members ? { ...old, members: old.members.map(m => m.user_id === identity.userId ? { ...m, name: identity.name, avatar_url: identity.avatar } : m) } : old);
  }
  for (const key of STAFF_IDENTITY_QUERY_KEYS) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}
