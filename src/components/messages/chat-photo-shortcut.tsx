import { useEffect, useRef, useState } from "react";
import { Camera, RotateCcw, Send } from "lucide-react";
import { toast } from "sonner";
import { useFilmCamera } from "@/components/camera/use-film-camera";
import { fileTypeOf } from "@/lib/documents/documents";
import { shotFile } from "@/lib/media/capture-file";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Props = {
  recipient?: string | null;
  disabled?: boolean;
  /** The thread takes ownership once queued. Returning false keeps the preview open. */
  onSend: (file: File) => boolean | void | Promise<boolean | void>;
};

export function ChatPhotoShortcut({ recipient, disabled, onSend }: Props) {
  const systemCamera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [decoded, setDecoded] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  useEffect(() => {
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  const review = (photo: File | undefined) => {
    if (!photo) return;
    const mime = photo.type.startsWith("image/") ? photo.type : fileTypeOf(photo.name)?.mime;
    if (!mime?.startsWith("image/")) {
      toast.error("Choose a photo to send.");
      return;
    }
    setUrl("");
    setDecoded(false);
    setFile(mime === photo.type ? photo : new File([photo], photo.name, { type: mime, lastModified: photo.lastModified }));
  };
  const camera = useFilmCamera({
    purpose: "chatPhoto",
    onClip: review,
    onShot: (shot) => {
      // A confirmed retake replaces the old photo before the new crop has finished encoding.
      setProcessing(true);
      setFile(null);
      setDecoded(false);
      void shotFile(shot).then(review)
        .catch(() => toast.error("Couldn’t open this photo. Try taking it again."))
        .finally(() => setProcessing(false));
    },
    onLibrary: () => library.current?.click(),
    onSystemCamera: () => systemCamera.current?.click(),
  });
  const takePhoto = () => {
    if (disabled || processing || sending.current) return;
    if (!camera.start()) systemCamera.current?.click();
  };
  const sendPhoto = async () => {
    if (!file || !decoded || disabled || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      if (await onSend(file) !== false) setFile(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t send this photo. Try again.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0 rounded-full text-primary"
        aria-label="Take a chat photo" aria-busy={processing} disabled={disabled || processing} onClick={takePhoto}>
        <Camera className="h-5 w-5" aria-hidden />
      </Button>
      <input ref={systemCamera} type="file" accept="image/*" capture="environment" className="hidden"
        onChange={(event) => { review(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />
      <input ref={library} type="file" accept="image/*" className="hidden"
        onChange={(event) => { review(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />
      {camera.element}
      <Dialog open={file !== null && !camera.element} onOpenChange={(open) => { if (!open && !sending.current) setFile(null); }}>
        <DialogContent className="max-w-md gap-3" aria-describedby={undefined}>
          <DialogHeader><DialogTitle className="truncate">{recipient ? `Photo to ${recipient}` : "Chat photo"}</DialogTitle></DialogHeader>
          {url && <img src={url} alt="Photo ready to send" className="mx-auto max-h-[58dvh] w-full rounded-lg bg-black object-contain"
            onLoad={() => setDecoded(true)} onError={() => {
              setFile(null);
              toast.error("This photo couldn’t be opened. Take another photo or choose one from your library.");
            }} />}
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="flex-1 gap-2" disabled={busy} onClick={takePhoto}>
              <RotateCcw className="h-4 w-4" aria-hidden /> Retake
            </Button>
            <Button type="button" className="flex-1 gap-2" disabled={disabled || busy || !decoded} onClick={() => void sendPhoto()}>
              <Send className="h-4 w-4" aria-hidden /> Send
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
