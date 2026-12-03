/**
 * A photo the server can't read as it is (HEIC from an iPhone or a Mac, HEIF,
 * GIF, BMP, TIFF…) drawn as a JPEG on the phone before it's sent. Big enough
 * for a dense screenshot or a page of a program to stay legible (3000 px on
 * the long side), a white background under anything transparent. Null when
 * this browser can't open the photo (HEIC in Chrome on Windows or Android):
 * the caller says so up front instead of uploading something unreadable.
 */

/** A converted photo's name: the same name, as a .jpg. */
export const jpegName = (name: string) => `${String(name ?? "").replace(/\.[^./\\]+$/, "") || "photo"}.jpg`;

export async function photoAsJpeg(file: File, o: { max?: number; quality?: number } = {}): Promise<File | null> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  try {
    const max = o.max ?? 3000;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", o.quality ?? 0.88));
    if (!blob || !blob.size) return null;
    return new File([blob], jpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return null;
  } finally {
    bitmap.close?.();
  }
}
