import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/** The caller has moved this member to the JF membership, or is preparing that move. */
export async function applyConvertedMemberDefaults(db: Pick<SupabaseClient, "from">, memberId: string) {
  const [defaults, history] = await Promise.all([
    db.from("member_access_defaults").select("access_level_key").eq("account_type", "jf_member").eq("enabled", true),
    db.from("member_access").select("access_level_key").eq("member_id", memberId),
  ]);
  if (defaults.error) throw new Error(defaults.error.message);
  if (history.error) throw new Error(history.error.message);

  // Like apply_default_member_access, a revoked or expired grant is an existing decision.
  const existing = new Set(history.data.map((grant) => grant.access_level_key));
  const missing = defaults.data.filter((grant) => !existing.has(grant.access_level_key));
  if (!missing.length) return;

  // A webhook and the plan tick can finish the same conversion at once. This table
  // allows several sources per key, so deduplicate only the grant made by this conversion.
  const grants = missing.map(({ access_level_key: key }) => {
    const hex = createHash("sha256").update(`jf:converted-member:${memberId}:${key}`).digest("hex");
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    return { id, member_id: memberId, access_level_key: key, source: "admin_grant", active: true };
  });
  const { error } = await db.from("member_access").upsert(grants, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}
