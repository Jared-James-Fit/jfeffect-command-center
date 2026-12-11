/**
 * What a picked file goes up as (pure, shared by the phone and the server).
 * The private bucket takes a fixed list of types and Storage checks the
 * upload's Content-Type against it, while browsers name the same file many
 * ways (Windows calls a .csv application/vnd.ms-excel, a .md or a .vtt has no
 * type or text/*, an .m4v is video/x-m4v). So a file is never sent with the
 * browser's own type: each kind goes up as one canonical type the bucket
 * takes, and the server stores that same type, so the worker reads what's
 * really there. A photo the model can't read (HEIC, HEIF, GIF, anything that
 * isn't JPEG, PNG or WebP) is drawn as a JPEG on the phone first; what can't
 * be stored or read is said up front, never after the upload.
 */
import { fileKindOf } from "./uploads";

export const SPREADSHEET_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const WORD_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** The athlete-intel bucket's allowed_mime_types (20270604090000_athlete_intelligence.sql): every upload is one of these. */
export const BUCKET_MIMES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "text/plain",
  "text/csv",
  SPREADSHEET_MIME,
  WORD_MIME,
  "video/mp4",
  "video/quicktime",
  "video/webm",
] as const;

/** The photo types the model reads (OpenAI vision: JPEG, PNG, WebP; GIF never reaches the bucket). */
export const VISION_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;

const extOf = (name: string | null | undefined) => {
  const n = String(name ?? "").toLowerCase();
  return n.includes(".") ? n.split(".").pop() ?? "" : "";
};

/** A photo's type as the model takes it (from its declared type, else its name); null for anything else (HEIC, GIF…). */
export function visionMime(type: string | null | undefined, name: string | null | undefined): string | null {
  const t = String(type ?? "").toLowerCase().trim();
  if (t === "image/jpg" || t === "image/pjpeg") return "image/jpeg";
  if ((VISION_MIMES as readonly string[]).includes(t)) return t;
  if (t && t !== "application/octet-stream") return null;
  const e = extOf(name);
  if (e === "jpg" || e === "jpeg") return "image/jpeg";
  if (e === "png") return "image/png";
  if (e === "webp") return "image/webp";
  return null;
}

/** A photo the phone draws as a JPEG before it's sent (HEIC, HEIF, GIF, BMP, TIFF…). */
export function needsPhotoConversion(name: string, type: string): boolean {
  return fileKindOf(name, type ?? "") === "image" && visionMime(type, name) == null;
}

function videoMime(name: string, type: string): string | null {
  const e = extOf(name);
  if (e === "mp4" || e === "m4v") return "video/mp4";
  if (e === "mov") return "video/quicktime";
  if (e === "webm") return "video/webm";
  const t = String(type ?? "").toLowerCase();
  if (t === "video/mp4" || t === "video/x-m4v") return "video/mp4";
  if (t === "video/quicktime") return "video/quicktime";
  if (t === "video/webm") return "video/webm";
  return null;
}

/** The Content-Type a file goes up (and is stored) as; null when it can't be stored or read as it is. */
export function uploadMimeFor(name: string, type: string): string | null {
  switch (fileKindOf(name, type ?? "")) {
    case "pdf":
      return "application/pdf";
    case "csv":
      return "text/csv";
    case "xlsx":
      return SPREADSHEET_MIME;
    case "docx":
      return WORD_MIME;
    case "text":
      return "text/plain";
    case "image":
      return visionMime(type, name);
    case "video":
      return videoMime(name, type ?? "");
    default:
      return null;
  }
}

/** Why a file can't go up as it is, in words; null when it can. */
export function uploadProblem(name: string, type: string): string | null {
  if (uploadMimeFor(name, type)) return null;
  const kind = fileKindOf(name, type ?? "");
  if (kind === "xls") return "Old Excel (.xls): save it as .xlsx and add it again";
  if (kind === "image") return photoFormatProblem(name, type);
  if (kind === "video") return "Videos as MP4, MOV or WebM: save it as one of those and add it again";
  return "This kind of file can't be read: use a spreadsheet, CSV, PDF, Word, a photo, a video or text";
}

/** A photo format that can't be read here, named. */
export function photoFormatProblem(name: string | null | undefined, type?: string | null): string {
  const e = extOf(name);
  const fromType = String(type ?? "").toLowerCase().replace(/^image\//, "").replace(/^x-/, "");
  const label = (e && e.length <= 5 ? e : fromType || "photo").toUpperCase();
  return `This photo format (${label}) can't be read here: add it again as a JPEG, PNG or a screenshot`;
}
