import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { filmCoverBase, isFilmPath } from "@/lib/workout-film";

const Input = z.object({
  postId: z.string().uuid(),
  source: z.string().max(1024),
  previous: z.string().max(1024).nullable(),
  jpeg: z.string().max(1_400_000),
});

/** Change only a workout film's first poster, never its media, captions, audience or engagement. */
export const updateWorkoutCover = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => Input.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any;
    const { data: allowed, error: authError } = await (context.supabase as any).rpc("community_is_post_author", { _post_id: data.postId });
    if (authError || allowed !== true) throw new Error("Only the author can change the cover.");
    const { data: post, error: readError } = await admin.from("community_posts")
      .select("id,author_user_id,media_path,media_thumb_path,media_type,completion_id")
      .eq("id", data.postId).maybeSingle();
    if (readError || !post || !post.completion_id || post.media_type !== "video" ||
      !isFilmPath(post.media_path) || post.media_path !== data.source ||
      post.media_thumb_path !== data.previous ||
      !post.media_path.startsWith(`${post.author_user_id}/film/${post.completion_id}/`)) {
      throw new Error("This post changed. Reopen it and try again.");
    }
    const bytes = Uint8Array.from(atob(data.jpeg), c => c.charCodeAt(0));
    if (bytes.length < 4 || bytes.length > 1_048_576 || bytes[0] !== 0xff || bytes[1] !== 0xd8 ||
        bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) throw new Error("Couldn't read that cover.");
    const base = filmCoverBase(post.media_path);
    const path = `${base}-cover-${crypto.randomUUID()}.jpg`;
    const storage = admin.storage.from("community-media");
    const { error: uploadError } = await storage.upload(path, bytes, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
    if (uploadError) throw new Error("Couldn't upload the cover.");
    let update = admin.from("community_posts").update({ media_thumb_path: path, updated_at: new Date().toISOString() })
      .eq("id", data.postId).eq("media_path", data.source).eq("author_user_id", post.author_user_id);
    update = data.previous === null ? update.is("media_thumb_path", null) : update.eq("media_thumb_path", data.previous);
    const { data: changed, error: updateError } = await update.select("id").maybeSingle();
    if (updateError || !changed) {
      // A failed response might have committed: only delete a definite rejected write.
      if (!updateError) await storage.remove([path]).catch(() => undefined);
      throw new Error("Couldn't save the cover. Reopen the post and try again.");
    }
    if (data.previous?.startsWith(`${base}-cover-`)) await storage.remove([data.previous]).catch(() => undefined);
    return { path };
  });
