/** Shared group boundary for the inbox, notifications, and the compose picker.
 * The database migration additionally enforces this boundary on raw API calls.
 * Until that migration ships, this is only an application-side mitigation.
 */
export type GroupIdentity = { id: string; created_by: string | null; archived?: boolean };
export type GroupMembership = { group_id: string; role?: string };
export function allowedGroup<T extends GroupIdentity>(group: T, uid: string | null | undefined, memberships: readonly GroupMembership[], admin = false) {
  return !!uid && (admin || group.created_by === uid || memberships.some(m => m.group_id === group.id));
}
export function canManageOwnedGroup(group: GroupIdentity, uid: string | null | undefined, memberships: readonly GroupMembership[], admin = false) {
  return !!uid && (admin || group.created_by === uid || memberships.some(m => m.group_id === group.id && m.role === "admin"));
}
