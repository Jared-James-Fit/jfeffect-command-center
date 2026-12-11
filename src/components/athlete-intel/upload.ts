/**
 * Sending athlete information from the phone (shared by the coach's sheet and
 * the share page): spreadsheets, Word and text are read here, cells as shown
 * (nothing leaves the phone but the file and its text); a fingerprint of the
 * file says when it's already been added; each file goes up through a
 * one-time link the server signed, with real progress, as one canonical type
 * the bucket takes (a photo the model can't read is drawn as a JPEG first);
 * then the server reads it in the background, so leaving the screen loses
 * nothing once it's up. A file that didn't go is reported with why, never
 * dropped.
 */
import { readLocalFile } from "@/lib/program-import/extract";
import { fileKindOf, READ_ON_PHONE } from "@/lib/athlete-intel/uploads";
import { needsPhotoConversion, photoFormatProblem, uploadMimeFor, uploadProblem } from "@/lib/athlete-intel/upload-mime";
import { photoAsJpeg } from "@/lib/photo-for-upload";
import { uploadFileToSignedUrlWithProgress } from "@/lib/upload-with-progress";

export type Picked = { file: File; key: string };
export type Progress = Record<string, { percent: number; state: "hashing" | "uploading" | "reading" | "done" | "duplicate" | "failed"; note?: string }>;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A fingerprint of the file (the whole file; a video's first 4 MB and its size, so a long clip isn't read twice). */
export async function fingerprint(file: File): Promise<string | null> {
  try {
    const video = fileKindOf(file.name, file.type) === "video";
    const bytes = video ? new Uint8Array(await file.slice(0, 4 * 1024 * 1024).arrayBuffer()) : new Uint8Array(await file.arrayBuffer());
    const extra = video ? new TextEncoder().encode(`|${file.size}`) : new Uint8Array();
    const all = new Uint8Array(bytes.length + extra.length);
    all.set(bytes);
    all.set(extra, bytes.length);
    return hex(await crypto.subtle.digest("SHA-256", all));
  } catch {
    return null;
  }
}

const clip = (s: string) => (s.length > 500 ? s.slice(0, 500) : s);

/** What the phone can read itself: text and sheets (cells as shown), within what the server takes. */
export async function readOnPhone(file: File): Promise<{ text: string; sheets: Array<{ name: string; rows: string[][] }> | null } | null> {
  const kind = fileKindOf(file.name, file.type);
  if (!READ_ON_PHONE.includes(kind as any)) return null;
  try {
    const doc = readLocalFile(file.name, kind as "csv" | "xlsx" | "docx" | "text", new Uint8Array(await file.arrayBuffer()));
    return {
      text: doc.text.slice(0, 200_000),
      sheets: doc.sheets
        ? doc.sheets.slice(0, 40).map((s) => ({ name: s.name.slice(0, 120), rows: s.rows.slice(0, 2000).map((r) => r.slice(0, 60).map((c) => clip(String(c ?? "")))) }))
        : null,
    };
  } catch {
    // the server can still keep the original; the reader says what it couldn't do
    return { text: "", sheets: null };
  }
}

export type StartFn = (files: Array<{ name: string; size: number; type: string; hash: string | null }>) => Promise<{
  files: Array<{ name: string; sourceId: string | null; path: string | null; token: string | null; signedUrl?: string | null; duplicateOf: string | null; problem: string | null; kind: string | null }>;
}>;
export type FinishFn = (sourceId: string, extracted: Awaited<ReturnType<typeof readOnPhone>>, failed?: boolean) => Promise<unknown>;

export type Failed = { key: string; name: string; reason: string };
export type SendResult = {
  sent: number;
  duplicates: number;
  /** "name: why" per file that didn't go */
  problems: string[];
  /** files that went or were already on file: nothing more to do for them */
  doneKeys: string[];
  /** files that didn't go, each with why: they stay listed, to retry or remove */
  failed: Failed[];
};

/**
 * What goes up for a picked file: a photo the model can't read is drawn as a
 * JPEG here first (refused with why when this browser can't open it), and
 * every file is sent, and stored, as one canonical type the bucket takes.
 */
async function prepare(file: File): Promise<{ body: File; type: string } | { problem: string }> {
  let body = file;
  if (needsPhotoConversion(file.name, file.type || "")) {
    const jpeg = await photoAsJpeg(file);
    if (!jpeg) return { problem: photoFormatProblem(file.name, file.type) };
    body = jpeg;
  }
  const type = uploadMimeFor(body.name, body.type || "");
  if (!type) return { problem: uploadProblem(body.name, body.type || "") ?? "This file can't be read" };
  return { body, type };
}

/** Up and queued: every file, with progress; problems and duplicates said per file, never thrown for the batch. */
export async function sendFiles(picked: Picked[], start: StartFn, finish: FinishFn, onProgress: (p: Progress) => void): Promise<SendResult> {
  const progress: Progress = {};
  const set = (k: string, v: Progress[string]) => {
    progress[k] = v;
    onProgress({ ...progress });
  };
  let sent = 0;
  let duplicates = 0;
  const problems: string[] = [];
  const doneKeys: string[] = [];
  const failed: Failed[] = [];
  const fail = (p: Picked, reason: string) => {
    problems.push(`${p.file.name}: ${reason}`);
    failed.push({ key: p.key, name: p.file.name, reason });
    set(p.key, { percent: 0, state: "failed", note: reason });
  };
  const going: Array<{ p: Picked; body: File; type: string }> = [];
  const metas: Array<{ name: string; size: number; type: string; hash: string | null }> = [];
  for (const p of picked) {
    set(p.key, { percent: 0, state: "hashing" });
    // the original's fingerprint, so the same photo is caught however it's sent
    const hash = await fingerprint(p.file);
    const ready = await prepare(p.file);
    if ("problem" in ready) {
      fail(p, ready.problem);
      continue;
    }
    going.push({ p, ...ready });
    metas.push({ name: ready.body.name, size: ready.body.size, type: ready.type, hash });
  }
  if (!going.length) return { sent, duplicates, problems, doneKeys, failed };
  let r: Awaited<ReturnType<StartFn>>;
  try {
    r = await start(metas);
  } catch (e: any) {
    // the server didn't take the batch: each file stays listed with why (the ones refused here keep their own reason)
    for (const g of going) fail(g.p, e?.message ?? "It didn't start: try again");
    return { sent, duplicates, problems, doneKeys, failed };
  }
  for (let i = 0; i < going.length; i++) {
    const { p, body, type } = going[i];
    const f = r.files[i];
    if (!f) {
      fail(p, "It didn't start: try again");
      continue;
    }
    if (f.problem) {
      fail(p, f.problem);
      continue;
    }
    if (f.duplicateOf) {
      duplicates++;
      doneKeys.push(p.key);
      set(p.key, { percent: 100, state: "duplicate", note: `Already added (${f.duplicateOf})` });
      continue;
    }
    if (!f.sourceId || !f.path || !f.token) {
      fail(p, "It didn't start: try again");
      continue;
    }
    try {
      const extracted = await readOnPhone(body);
      set(p.key, { percent: 0, state: "uploading" });
      await uploadFileToSignedUrlWithProgress({
        bucket: "athlete-intel",
        path: f.path,
        signedUrl: f.signedUrl ?? "",
        token: f.token,
        file: body,
        contentType: type,
        onProgress: (x) => set(p.key, { percent: x.percent, state: "uploading" }),
      });
      set(p.key, { percent: 100, state: "reading" });
      await finish(f.sourceId, extracted);
      sent++;
      doneKeys.push(p.key);
      set(p.key, { percent: 100, state: "done" });
    } catch (e: any) {
      fail(p, e?.message ?? "Didn't upload");
      await finish(f.sourceId, null, true).catch(() => undefined);
    }
  }
  return { sent, duplicates, problems, doneKeys, failed };
}

/**
 * What a batch says, in one message, and whether its sheet closes. One toast
 * replaces another, so it's all said at once: what didn't go (with the first
 * reason; every one stays listed with its own), what went, what was already
 * on file. The sheet stays open while anything didn't go, so nothing is
 * dropped without the person seeing it.
 */
export function batchOutcome(
  r: Pick<SendResult, "sent" | "duplicates" | "failed">,
  o: { noteAdded?: boolean; noteFailed?: string | null; sentTitle?: (n: number) => string } = {},
): { tone: "success" | "message" | "error" | null; title: string; description: string | null; close: boolean } {
  const added = r.sent + (o.noteAdded ? 1 : 0);
  const failures = [...r.failed.map((f) => `${f.name}: ${f.reason}`), ...(o.noteFailed ? [`Your note: ${o.noteFailed}`] : [])];
  const dups = r.duplicates ? `${r.duplicates} already added` : null;
  if (failures.length) {
    const title = [`${failures.length} didn't go`, added ? `${added} added` : null, dups].filter(Boolean).join(", ");
    return { tone: "error", title, description: failures.length === 1 ? failures[0] : `${failures[0]} (and ${failures.length - 1} more, listed below)`, close: false };
  }
  if (added) {
    const title = o.sentTitle ? o.sentTitle(added) : added === 1 ? "Added: Cleo is reading it" : `${added} added: Cleo is reading them`;
    return { tone: "success", title: dups ? `${title} · ${dups}` : title, description: null, close: true };
  }
  if (r.duplicates) return { tone: "message", title: `${r.duplicates === 1 ? "Already added" : dups}: not read twice`, description: null, close: true };
  return { tone: null, title: "", description: null, close: false };
}
