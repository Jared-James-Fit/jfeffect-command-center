import { Suspense, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Camera, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { UserAvatar } from "@/components/user-avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { setTeamProfilePhoto } from "@/lib/staff-invites.functions";

const PhotoCapture = lazyWithRetry(() =>
  import("@/components/profile-picture-capture").then((module) => ({
    default: module.ProfilePictureCapture,
  })),
);

export function TeamProfilePhoto({
  kind,
  id,
  name,
  src,
  onChanged,
}: {
  kind: "member" | "invite" | "coach";
  id: string;
  name: string;
  src?: string | null;
  onChanged: () => unknown;
}) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const change = useServerFn(setTeamProfilePhoto);
  const queryClient = useQueryClient();
  async function save(path: string | null) {
    await change({ data: { kind, id, path } });
    setOpen(false);
    await Promise.all([
      onChanged(),
      ...[["coaches"], ["coach"], ["team-access"]].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    ]);
  }
  async function remove() {
    setRemoving(true);
    try {
      await save(null);
      toast.success("Team photo removed");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove this photo.");
    } finally {
      setRemoving(false);
    }
  }
  return (
    <>
      <div className="flex items-center gap-3">
        <UserAvatar src={src} name={name} size={48} />
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Camera className="mr-2 h-4 w-4" />
          {src ? "Edit photo" : "Add photo"}
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Profile photo · {name}</DialogTitle>
          </DialogHeader>
          <Suspense
            fallback={
              <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading photo editor" />
            }
          >
            <PhotoCapture
              userId={id}
              currentUrl={src}
              allowFileUpload
              mode="admin"
              onUploaded={save}
              hidePreviewThumbnail
            />
          </Suspense>
          {src && (
            <Button
              type="button"
              variant="ghost"
              className="justify-self-start text-destructive"
              disabled={removing}
              onClick={remove}
            >
              {removing ? "Removing…" : "Remove photo"}
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
