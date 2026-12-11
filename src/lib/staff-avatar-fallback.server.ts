/**
 * Fill a missing staff-roster photo from already-authorized, explicitly linked
 * account records. Never search by name/email; never use an unscoped service
 * role here. All lookups retain the caller's database/POV permissions.
 */
type AvatarRow = {
  user_id?: string | null;
  client_id?: string | null;
  member_id?: string | null;
  avatar_url?: string | null;
};
const photo = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const unique = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((id): id is string => !!id))];

async function readBy(db: any, table: string, columns: string, key: string, ids: string[]) {
  const results: any[] = [];
  for (let offset = 0; offset < ids.length; offset += 100) {
    try {
      const { data, error } = await db.from(table).select(columns).in(key, ids.slice(offset, offset + 100));
      if (!error && Array.isArray(data)) results.push(...data);
    } catch {
      // An optional photo source must not prevent access to the roster.
    }
  }
  return results;
}

export async function fillStaffAvatars<T extends AvatarRow>(db: any, rows: T[]): Promise<T[]> {
  const missing = rows.filter((row) => !photo(row.avatar_url));
  if (!missing.length) return rows;
  const clients = await readBy(db, "clients", "id,user_id,prepared_member_id,profile_picture_url", "id", unique(missing.map(r => r.client_id)));
  const byClient = new Map(clients.map(c => [c.id, c]));
  const userIds = unique(missing.map(r => r.user_id || byClient.get(r.client_id)?.user_id));
  const memberIds = unique(missing.map(r => r.member_id || byClient.get(r.client_id)?.prepared_member_id));
  const [membersById, membersByUser, profiles, crew] = await Promise.all([
    readBy(db, "app_members", "id,user_id,avatar_url", "id", memberIds),
    readBy(db, "app_members", "id,user_id,avatar_url", "user_id", userIds),
    readBy(db, "profiles", "id,avatar_url", "id", userIds),
    readBy(db, "community_profiles", "user_id,avatar_path", "user_id", userIds),
  ]);
  const memberIdMap = new Map(membersById.map(m => [m.id, m]));
  const memberUserMap = new Map(membersByUser.map(m => [m.user_id, m]));
  const profileMap = new Map(profiles.map(p => [p.id, p.avatar_url]));
  const crewMap = new Map(crew.map(p => [p.user_id, p.avatar_path]));
  return rows.map(row => {
    if (photo(row.avatar_url)) return row;
    const client = byClient.get(row.client_id);
    const uid = row.user_id || client?.user_id;
    const mid = row.member_id || client?.prepared_member_id;
    const member = (mid ? memberIdMap.get(mid) : undefined) || (uid ? memberUserMap.get(uid) : undefined);
    const avatar_url = photo(client?.profile_picture_url) || photo(member?.avatar_url)
      || photo(profileMap.get(uid)) || photo(crewMap.get(uid));
    return avatar_url ? { ...row, avatar_url } : row;
  });
}
