import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("fast media upload paths", () => {
  const storage = readFileSync("src/lib/lift-video-storage-upload.ts", "utf8");
  // Chat uploads: shared uploader (compression) + background draft queue (concurrency, progress).
  const chatUpload = readFileSync("src/components/chat-shared.tsx", "utf8");
  const draftUploads = readFileSync("src/hooks/use-draft-uploads.ts", "utf8");
  const progress = readFileSync("src/components/progress/progress-section.tsx", "utf8");
  const progressLib = readFileSync("src/lib/progress.ts", "utf8");

  it("uses one direct storage request for small media and TUS only for larger files", () => {
    // one direct request up to 6 MB (40 MB for a chat attachment that isn't resumable,
    // "Speed up messenger video uploads"); a resumable upload goes by TUS over 6 MB (#631)
    expect(storage).toMatch(
      /const DIRECT_UPLOAD_MAX_BYTES =\s*bucket === "message-attachments" && !args\.resume \? 40 \* 1024 \* 1024 : 6 \* 1024 \* 1024;/,
    );
    expect(storage).toContain("const directLimit = args.uploadSignature ? 6 * 1024 * 1024 : DIRECT_UPLOAD_MAX_BYTES;");
    expect(storage).toContain("if (args.file.size <= directLimit && typeof XMLHttpRequest !== \"undefined\")");
    expect(storage).toContain("uploadDirectWithProgress");
    expect(storage).toContain('xhr.open(args.uploadSignature ? "PUT" : "POST", url, true);');
    expect(storage).toContain('new tus.Upload');
  });

  it("shows upload feedback immediately", () => {
    expect(storage).toContain("args.onProgress?.(1)");
    expect(draftUploads).toContain("store.reset(id, 1)");
    expect(progress).toContain("requestAnimationFrame");
    expect(progress).toContain('"Preparing…"');
  });

  it("compresses chat photos and uploads multiple attachments with bounded concurrency", () => {
    expect(chatUpload).toContain("compressImage(file");
    expect(draftUploads).toContain("const MAX_PARALLEL = 2;");
    expect(draftUploads).toContain("while (active < maxParallel && waiting.length)");
  });

  it("starts progress storage and submission work concurrently", () => {
    expect(progress).toContain("const subPromise = getSubId()");
    // (a video takes its own trimmed, checked path, still alongside the submission)
    expect(progress).toContain("const uploadPromise = video\n        ? uploadProgressVideo({");
    expect(progress).toContain(": uploadProgressFile({");
    // a small grid thumbnail goes up alongside the photo, best effort
    expect(progress).toContain("Promise.all([subPromise, uploadPromise, thumbPromise])");
    expect(progress).toContain("compressImage(f, { maxDimension: 480, quality: 0.78, skipUnder: 0 })");
    expect(progress).toContain("thumbnail_path: thumbPath ?? res.path,");
  });

  it("reuses the hybrid uploader for progress photos and videos", () => {
    expect(progressLib).toContain('bucket: "progress-media"');
    expect(progressLib).toContain("uploadLiftFileToStorage");
    expect(progressLib).not.toContain('endpoint: `${SUPABASE_URL}/storage/v1/upload/resumable`');
  });
});
