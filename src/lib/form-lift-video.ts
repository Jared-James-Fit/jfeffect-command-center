import { supabase } from "@/integrations/supabase/client";

export function isLinkedLiftVideo(ref: unknown): ref is string {
  return typeof ref === "string" && /^(set|lift):[0-9a-f-]{36}$/i.test(ref);
}

/** Resolve a linked clip within the same client and the viewer's storage permissions. */
export async function resolveLinkedLiftVideo(ref: string, clientId: string) {
  if (!isLinkedLiftVideo(ref)) throw new Error("Video unavailable");
  const set = ref.startsWith("set:");
  const column = set ? "storage_path" : "video_storage_path";
  let query = (supabase as any).from(set ? "pl_set_videos" : "lift_videos").select(column).eq("id", ref.split(":")[1]).eq("client_id", clientId);
  query = set ? query.is("deleted_at", null) : query.neq("status", "Archived");
  const { data, error } = await query.maybeSingle();
  if (error || !data?.[column]) throw new Error("Video unavailable");
  const result = await supabase.storage.from(set ? "message-attachments" : "lift-videos").createSignedUrl(data[column], 60 * 60);
  if (result.error || !result.data?.signedUrl) throw new Error("Could not open video");
  return result.data.signedUrl;
}
