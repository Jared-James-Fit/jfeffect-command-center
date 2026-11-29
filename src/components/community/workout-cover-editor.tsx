import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { CoverPicker } from "@/components/community/cover-picker";
import { ActivitySpinner } from "@/components/activity-spinner";
import { CENTRED } from "@/lib/photo-frame";
import { useFullMediaUrl, patchPost, POST_LIST_KEYS, communityKeys } from "@/lib/community.queries";
import type { CommunityPost } from "@/lib/community";
import { updateWorkoutCover } from "@/lib/workout-cover.functions";

export function WorkoutCoverEditor({ post, onClose }: { post: CommunityPost; onClose: () => void }) {
  const { data: src, isError } = useFullMediaUrl(post.media_path, true);
  const saveCover = useServerFn(updateWorkoutCover);
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const size = { w: post.media_width || 720, h: post.media_height || 1280 };
  const save = async (blob: Blob | null) => {
    if (!blob || saving || !post.media_path) return;
    setSaving(true);
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const { path } = await saveCover({ data: { postId: post.id, source: post.media_path, previous: post.media_thumb_path, jpeg: btoa(binary) } });
      patchPost(qc, post.id, p => ({ ...p, media_thumb_path: path }));
      for (const queryKey of POST_LIST_KEYS) void qc.invalidateQueries({ queryKey: [...queryKey] });
      void qc.invalidateQueries({ queryKey: communityKeys.post(post.id) });
      void qc.invalidateQueries({ queryKey: ["community-archived"] });
      toast.success("Cover updated");
      onClose();
    } catch (e: any) {
      toast.error(e?.message || "Couldn't update the cover");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
      <DialogContent showBackButton={false} className="!fixed !inset-0 !h-[100dvh] !max-h-none !w-full !max-w-none !translate-x-0 !translate-y-0 overflow-hidden !rounded-none border-0 !bg-black !p-0 text-white">
        <DialogTitle className="sr-only">Edit workout cover</DialogTitle>
        <DialogDescription className="sr-only">Choose a frame from the first workout video.</DialogDescription>
        {src ? <CoverPicker src={src} remote initialFraction={0.4} size={size} aspect={size.w / size.h} framing={CENTRED} onCancel={() => { if (!saving) onClose(); }} onDone={b => void save(b)} /> :
          <div className="grid h-full place-content-center gap-4 text-center">
            {isError ? "Couldn't load the video." : <ActivitySpinner size={28} />}
            <button type="button" onClick={onClose}>Cancel</button>
          </div>}
        {saving && <div className="absolute inset-0 z-40 grid place-content-center bg-black/60" role="status"><ActivitySpinner size={28} /><span>Saving cover…</span></div>}
      </DialogContent>
    </Dialog>
  );
}
