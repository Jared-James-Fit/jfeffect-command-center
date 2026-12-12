import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Camera, Crop as CropIcon, RefreshCw, Upload, X, AlertTriangle, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { compressImage } from "@/lib/image-compress";
import { withRetry, isTransientError } from "@/lib/retry";
import { Progress } from "@/components/ui/progress";
import { AvatarCropper } from "@/components/avatar-cropper";
import { useFilmCamera } from "@/components/camera/use-film-camera";

interface Props {
  userId: string;
  currentUrl?: string | null;
  onUploaded: (url: string) => void | Promise<void>;
  allowFileUpload?: boolean;
  /** "client" enforces camera-only capture, no delete, friendlier instructions. */
  mode?: "client" | "admin";
  /** Hides the inline preview slot — useful when the parent already shows the avatar. */
  hidePreviewThumbnail?: boolean;
  /** Override the source string saved alongside the picture. */
  source?: string;
  /** Called after successful upload with metadata. */
  onMeta?: (meta: { source: string; takenAt: string }) => void;
}

export function ProfilePictureCapture({
  userId,
  currentUrl,
  onUploaded,
  allowFileUpload = false,
  mode = "admin",
  hidePreviewThumbnail = false,
  source,
  onMeta,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [opening, setOpening] = useState(false);
  /** The full photo just taken or picked (kept so "Adjust" can re-crop it). */
  const [raw, setRaw] = useState<string | null>(null);
  const [cropping, setCropping] = useState(false);
  /** The cropped square that gets saved. */
  const [preview, setPreview] = useState<string | null>(null);
  const [previewBlob, setPreviewBlob] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const isClient = mode === "client";
  const effectiveAllowFileUpload = isClient ? false : allowFileUpload;

  useEffect(() => {
    let cancelled = false;
    if (!currentUrl) { setSignedUrl(null); return; }
    (async () => {
      const { data } = await supabase.storage.from("avatars").createSignedUrl(currentUrl, 60 * 60);
      if (!cancelled) setSignedUrl(data?.signedUrl ?? null);
    })();
    return () => { cancelled = true; };
  }, [currentUrl]);

  useEffect(() => {
    if (streaming && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [streaming]);

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const triggerFallback = () => cameraInputRef.current?.click();

  // the app's shared capture camera (media/capture.ts, purpose "profile": the front camera, a square guide), full screen;
  // the inline camera below stays for where it can't open
  const profileCamera = useFilmCamera({
    purpose: "profile",
    onClip: (f) => startCrop(track(URL.createObjectURL(f))),
    onLibrary: effectiveAllowFileUpload ? () => fileInputRef.current?.click() : undefined,
  });

  const startCamera = async () => {
    setCameraError(null);
    if (profileCamera.start()) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
      triggerFallback();
      return;
    }
    setOpening(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: false,
      });
      streamRef.current = stream;
      setStreaming(true);
    } catch (e: any) {
      const name = e?.name ?? "";
      if (name === "NotAllowedError" || name === "SecurityError") {
        setCameraError("Camera access is blocked. Please allow camera access in your browser settings and try again.");
      } else if (name === "NotFoundError" || name === "OverconstrainedError") {
        triggerFallback();
      } else if (name === "NotReadableError") {
        setCameraError("Camera is in use by another app. Close it and try again.");
        triggerFallback();
      } else {
        setCameraError("Camera could not open. Try again or contact Coach Jared.");
        triggerFallback();
      }
    } finally {
      setOpening(false);
    }
  };

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setStreaming(false);
  };

  // Object URLs we made: released when replaced or on unmount.
  const urls = useRef<string[]>([]);
  const track = (u: string) => {
    urls.current.push(u);
    return u;
  };
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  /** A new photo: straight into "Move and scale". */
  const startCrop = (src: string) => {
    setRaw(src);
    setPreview(null);
    setPreviewBlob(null);
    setCropping(true);
  };

  const capture = () => {
    if (!videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    // The whole frame (the crop step frames the face), mirrored so the saved
    // photo matches the live selfie preview exactly.
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0);
    ctx.restore();
    startCrop(canvas.toDataURL("image/jpeg", 0.92));
    stopCamera();
  };

  const retake = () => { setPreview(null); setPreviewBlob(null); setRaw(null); startCamera(); };

  const onFileChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      toast.error("Pick a photo");
      return;
    }
    startCrop(track(URL.createObjectURL(file)));
  };

  const onCropped = (blob: Blob) => {
    setPreviewBlob(blob);
    setPreview(track(URL.createObjectURL(blob)));
    setCropping(false);
  };

  const onCropCancel = () => {
    setCropping(false);
    // cancelled before ever cropping: drop the photo (Retake / pick again)
    if (!previewBlob) setRaw(null);
  };

  const upload = async () => {
    if (!previewBlob) return;
    setBusy(true);
    setProgress(5);
    try {
      const compressed = await compressImage(previewBlob, { maxDimension: 1200, quality: 0.85 });
      const path = `${userId}/avatar-${Date.now()}.jpg`;
      setProgress(35);
      await withRetry(
        async () => {
          const { error } = await supabase.storage
            .from("avatars")
            .upload(path, compressed, { contentType: "image/jpeg", upsert: true, cacheControl: "31536000" });
          if (error) throw error;
        },
        {
          retries: 2,
          shouldRetry: (err) => isTransientError(err),
          onRetry: () => setProgress(35),
        }
      );
      setProgress(85);
      await onUploaded(path);
      setProgress(100);
      onMeta?.({ source: source ?? (isClient ? "camera" : "upload"), takenAt: new Date().toISOString() });
      toast.success("Profile picture updated");
      setPreview(null);
      setPreviewBlob(null);
      setRaw(null);
    } catch (e: any) {
      toast.error(e?.message ?? "Upload failed");
    } finally {
      setBusy(false);
      setProgress(0);
    }
  };

  return (
    <div className="space-y-4">
      {/* Title & instructions */}
      {isClient && !currentUrl && !preview && !streaming && (
        <div className="text-center">
          <h3 className="text-lg font-semibold text-foreground">Add Your Profile Picture</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Use good lighting. Face the camera. Make sure your full face is clearly visible.
          </p>
          <div className="mx-auto mt-3 flex max-w-sm items-start gap-2 rounded-md border border-primary/30 bg-primary/10 p-3 text-left text-xs text-foreground">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              <strong>Required for ID verification.</strong> Your photo confirms your identity for in-person sessions, billing, and waivers. Please use a clear, current photo of yourself — no sunglasses, hats covering your face, or group shots.
            </span>
          </div>
        </div>
      )}

      {/* Small status avatar (only when NOT actively capturing) */}
      {!hidePreviewThumbnail && !streaming && !preview && (
        <div className="flex justify-center">
          {signedUrl ? (
            <Dialog>
              <DialogTrigger asChild>
                <button
                  type="button"
                  className="h-20 w-20 overflow-hidden rounded-full border border-border bg-secondary/40 cursor-zoom-in transition-opacity hover:opacity-90"
                  aria-label="View profile picture"
                >
                  <img loading="lazy" src={signedUrl} alt="Current" className="h-full w-full object-cover" />
                </button>
              </DialogTrigger>
              <DialogContent className="max-w-2xl p-2 border-none bg-transparent shadow-none">
                <img loading="lazy"
                  src={signedUrl}
                  alt="Profile picture"
                  className="w-full rounded-xl object-contain shadow-2xl"
                />
              </DialogContent>
            </Dialog>
          ) : (
            <div className="h-20 w-20 overflow-hidden rounded-full border border-border bg-secondary/40 grid place-items-center text-xs text-muted-foreground">
              No photo
            </div>
          )}
        </div>
      )}

      {/* Live camera preview — large & centered */}
      {streaming && (
        <div className="mx-auto w-full max-w-sm overflow-hidden rounded-xl border-2 border-border bg-black">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className="aspect-square w-full -scale-x-100 object-cover"
          />
        </div>
      )}

      {/* Captured photo preview */}
      {preview && (
        <div className="mx-auto w-full max-w-[260px]">
          <img src={preview} alt="Your new profile picture" className="aspect-square w-full rounded-full border-2 border-border object-cover shadow-sm" />
        </div>
      )}

      {/* Action buttons — centered below preview */}
      <div className="flex flex-col items-center gap-3 pb-2">
        {!streaming && !preview && (
          <Button
            type="button"
            size="lg"
            className="w-full max-w-sm"
            onClick={startCamera}
            disabled={opening}
          >
            {opening ? (
              <Loader2 className="mr-2 h-5 w-5 animate-spin" />
            ) : (
              <Camera className="mr-2 h-5 w-5" />
            )}
            {opening ? "Opening camera…" : isClient ? (currentUrl ? "Take New Profile Picture" : "Take Profile Picture") : "Take photo"}
          </Button>
        )}

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="user"
          className="hidden"
          onChange={onFileChosen}
        />
        {profileCamera.element}

        {effectiveAllowFileUpload && !streaming && !preview && (
          <>
            <Button
              type="button"
              variant="outline"
              className="w-full max-w-sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="mr-2 h-4 w-4" />
              Upload file
            </Button>
            <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={onFileChosen} />
          </>
        )}

        {streaming && (
          <div className="flex w-full max-w-sm flex-col gap-2">
            <Button type="button" size="lg" onClick={capture}>
              <Camera className="mr-2 h-5 w-5" />
              Take Photo
            </Button>
            <Button type="button" variant="outline" onClick={stopCamera}>
              <X className="mr-2 h-4 w-4" />
              Cancel
            </Button>
          </div>
        )}

        {preview && (
          <div className="flex w-full max-w-sm flex-col gap-2">
            <Button type="button" size="lg" onClick={upload} disabled={busy}>
              {busy ? "Uploading…" : isClient ? "Save Profile Picture" : "Save photo"}
            </Button>
            {busy && progress > 0 && (
              <Progress value={progress} className="h-1.5" />
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="outline" onClick={() => setCropping(true)} disabled={busy || !raw}>
                <CropIcon className="mr-2 h-4 w-4" />
                Adjust
              </Button>
              <Button type="button" variant="outline" onClick={retake} disabled={busy}>
                <RefreshCw className="mr-2 h-4 w-4" />
                Retake
              </Button>
            </div>
          </div>
        )}
      </div>

      {cameraError && (
        <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-2">
            <div>{cameraError}</div>
            <Button type="button" size="sm" variant="outline" onClick={triggerFallback}>
              Use device camera instead
            </Button>
          </div>
        </div>
      )}

      <canvas ref={canvasRef} className="hidden" />
      <AvatarCropper src={raw} open={cropping} onCancel={onCropCancel} onDone={onCropped} />
    </div>
  );
}