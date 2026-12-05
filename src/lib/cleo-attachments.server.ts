/**
 * Cleo's attachments on the server: check they're the sender's own files,
 * turn them into what the model sees, keep what was read from them, and
 * clean up files whose message is gone. Server-only.
 *
 * - Photos and video stills go to the model as images.
 * - PDFs can be read by the authorized OpenAI route into a stored digest.
 * - Video analysis uses the recorded stills with their actual timestamps.
 * - Text files are read as text.
 * Files are read with the service key, but only paths inside the sender's
 * own folder are ever accepted.
 */
import {
  ATTACHMENTS_BUCKET, attachmentLabel, attachmentPaths, type CleoAttachment,
} from "@/lib/cleo-attachments";

import type { AiScope } from "@/lib/ai-consent/execution.server";

const TEXT_CHARS = 40_000;
const DIGEST_CHARS = 6_000;

async function admin(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Only files in the sender's own folder. Throws on anything else. */
export function assertOwnAttachments(userId: string, atts: CleoAttachment[]): void {
  for (const a of atts) {
    for (const p of attachmentPaths(a)) {
      if (!p.startsWith(`${userId}/`) || p.includes("..")) throw new Error("That attachment isn't yours.");
    }
  }
}

async function download(path: string): Promise<Uint8Array> {
  const { data, error } = await (await admin()).storage.from(ATTACHMENTS_BUCKET).download(path);
  if (error || !data) throw new Error(error?.message ?? "Attachment not found");
  return new Uint8Array(await data.arrayBuffer());
}

/** Internal document evidence for the authorized conversation. No provider is used. */
export async function internalAttachmentEvidence(userId: string, atts: CleoAttachment[], question: string): Promise<string> {
  assertOwnAttachments(userId, atts);
  const terms = new Set(question.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const out: string[] = [];
  for (const file of atts) {
    if (!file.path || !["pdf", "text"].includes(file.kind)) continue;
    const { data: owned } = await (await admin()).from("summer_attachments").select("path").eq("path", file.path)
      .eq("user_id", userId).not("message_id", "is", null).maybeSingle();
    if (!owned) continue;
    const bytes = await download(file.path).catch(() => null);
    if (!bytes) continue;
    const text = file.kind === "pdf"
      ? await (await import("@/lib/pdf/internal-text.server")).internalPdfText(bytes)
      : new TextDecoder().decode(bytes).slice(0, TEXT_CHARS);
    if (!text) continue;
    const { readInternalMeetReport } = await import("@/lib/athlete-intel/internal-report");
    const relevant = readInternalMeetReport(text).map(fact => fact.quote).filter((line): line is string => !!line);
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line.length >= 12 && line.length <= 400);
    const matching = lines.filter(line => [...terms].some(term => line.toLowerCase().includes(term)));
    const excerpts = [...new Set([...relevant, ...matching, ...lines])].slice(0, 8).map(line => `- ${line}`);
    if (excerpts.length) out.push(`**${file.name}**\n${excerpts.join("\n")}`);
  }
  return out.join("\n\n");
}

const PDF_PROMPT = [
  "Read this whole document for a strength and physique coach's assistant.",
  "Copy out everything that matters exactly: every number with its unit and reference range, dates, names, tables (as simple rows), headings and conclusions. Keep the document's order. Don't summarize away numbers.",
].join("\n");

async function digestPdf(bytes: Uint8Array, name: string, scope: AiScope): Promise<string | null> {
  const { callModelNow } = await import("@/lib/ai/model-client.server");
  const { DEFAULT_ROUTES } = await import("@/lib/ai/routing");
  const route = DEFAULT_ROUTES.competition_extract;
  for (const model of route.models) {
    try {
      const result = await callModelNow(model, {
        system: PDF_PROMPT, prompt: "Read the attached file.", effort: route.effort,
        maxOutputTokens: route.maxOutputTokens, timeoutMs: 55_000, tag: "cleo_pdf", scope,
        files: [{ kind: "pdf", name, mime: "application/pdf", base64: toBase64(bytes) }],
      });
      if (result.text.trim()) return result.text.slice(0, DIGEST_CHARS * 2);
    } catch (error) {
      const { aiFallbackReason } = await import("@/lib/ai-consent/execution.server");
      if (aiFallbackReason(error) === "permission") throw error;
    }
  }
  return null;
}

export type ModelPart = { type: "text"; text: string } | { type: "image"; image: Uint8Array; mediaType: string };

/**
 * What the model sees for this message's attachments: notes (labels, digests,
 * text files) and image parts (photos, video stills). Also returns the
 * attachments with their digests filled in, to save on the message.
 */
export async function readAttachments(atts: CleoAttachment[], scope: AiScope): Promise<{ notes: string; images: ModelPart[]; saved: CleoAttachment[] }> {
  const notes: string[] = [];
  // Per attachment, so the images line up with the notes' order.
  const imagesBy: ModelPart[][] = atts.map(() => []);
  const saved: CleoAttachment[] = [];
  await Promise.all(
    atts.map(async (a, i) => {
      const keep: CleoAttachment = { kind: a.kind, name: a.name, mime: a.mime, size: a.size, path: a.path, frames: a.frames, duration: a.duration };
      const label = `Attachment ${i + 1}: ${attachmentLabel(a)}`;
      try {
        if (a.kind === "image" && a.path) {
          imagesBy[i].push({ type: "image", image: await download(a.path), mediaType: "image/jpeg" });
          notes[i] = `${label}. The photo is attached below.`;
        } else if (a.kind === "video") {
          const stills = await Promise.all((a.frames ?? []).map(async (f) => ({ t: f.t, bytes: await download(f.path).catch(() => null) })));
          const got = stills.filter((s) => s.bytes);
          for (const s of got) imagesBy[i].push({ type: "image", image: s.bytes!, mediaType: "image/jpeg" });
          notes[i] = [
            `${label}.`,
            got.length ? `${got.length} stills from it are attached below, in order, at ${got.map((s) => `${s.t.toFixed(1)}s`).join(", ")}.` : "",
            got.length ? "Describe only what's visible in the stills. Direct the coach to the clip for timing or details between frames." : "Ask the coach to review the clip in the app.",
          ].filter(Boolean).join(" ");
        } else if (a.kind === "pdf" && a.path) {
          const digest = await digestPdf(await download(a.path), a.name, scope);
          if (digest) keep.digest = digest;
          notes[i] = digest ? `${label}. Its contents:\n${digest}` : `${label}. It couldn't be read; say so.`;
        } else if (a.kind === "text" && a.path) {
          const text = new TextDecoder().decode(await download(a.path)).slice(0, TEXT_CHARS);
          keep.digest = text.slice(0, DIGEST_CHARS * 2);
          notes[i] = `${label}. Its contents:\n${text}`;
        }
      } catch (e: any) {
        notes[i] = `${label}. It couldn't be opened (${String(e?.message ?? e).slice(0, 80)}); say so.`;
      }
      saved[i] = keep;
    }),
  );
  return { notes: notes.filter(Boolean).join("\n\n"), images: imagesBy.flat(), saved };
}

/** A past message's attachments, as words (follow-up questions use the digests, not the files). */
export function attachmentsInHistory(atts: CleoAttachment[] | null | undefined): string {
  if (!atts?.length) return "";
  return atts
    .map((a, i) => `[Attachment ${i + 1}: ${attachmentLabel(a)}${a.digest ? `. What it showed: ${a.digest.slice(0, 1500)}` : ""}]`)
    .join("\n");
}

/** Photos from a recent message, re-sent so "what about the second photo?" works. */
export async function recentImages(atts: CleoAttachment[] | null | undefined, max = 4): Promise<ModelPart[]> {
  const paths = (atts ?? []).flatMap((a) => (a.kind === "image" && a.path ? [a.path] : a.kind === "video" && a.frames?.length ? [a.frames[Math.floor(a.frames.length / 2)].path] : [])).slice(0, max);
  const out: ModelPart[] = [];
  for (const p of paths) {
    try {
      out.push({ type: "image", image: await download(p), mediaType: "image/jpeg" });
    } catch {
      // gone: the words are still there
    }
  }
  return out;
}

/** The sent message owns its files now (they live and go with it). */
export async function linkAttachments(userId: string, messageId: string, atts: CleoAttachment[]): Promise<void> {
  const paths = atts.flatMap(attachmentPaths);
  if (!paths.length) return;
  await (await admin()).from("summer_attachments").update({ message_id: messageId }).in("path", paths).eq("user_id", userId);
}

/** Short-lived links to show attachments in the chat: the file, and a thumbnail (a video's middle still). */
export async function withAttachmentUrls<T extends { attachments?: CleoAttachment[] | null }>(messages: T[]): Promise<T[]> {
  const wanted = new Set<string>();
  for (const m of messages) for (const a of m.attachments ?? []) {
    if (a.path) wanted.add(a.path);
    if (a.frames?.length) wanted.add(a.frames[Math.floor(a.frames.length / 2)].path);
  }
  if (!wanted.size) return messages;
  const { data } = await (await admin()).storage.from(ATTACHMENTS_BUCKET).createSignedUrls([...wanted], 60 * 60 * 6);
  const url = new Map<string, string>(((data ?? []) as any[]).filter((d) => d?.signedUrl && d?.path).map((d) => [d.path, d.signedUrl]));
  return messages.map((m) =>
    m.attachments?.length
      ? {
          ...m,
          attachments: m.attachments.map((a) => {
            const still = a.frames?.length ? url.get(a.frames[Math.floor(a.frames.length / 2)].path) : undefined;
            const file = a.path ? url.get(a.path) : undefined;
            return { ...a, digest: undefined, url: file ?? still, thumbUrl: a.kind === "image" ? file : still };
          }),
        }
      : m,
  );
}

/** Delete files now (a chat was deleted). */
export async function removeAttachmentFiles(paths: string[]): Promise<void> {
  if (!paths.length) return;
  const sb = await admin();
  for (let i = 0; i < paths.length; i += 100) await sb.storage.from(ATTACHMENTS_BUCKET).remove(paths.slice(i, i + 100));
  await sb.from("summer_attachments").delete().in("path", paths);
}

/** The daily sweep: files whose message is gone, or that were never sent (a day old). */
export async function sweepAttachments(): Promise<{ removed: number }> {
  const sb = await admin();
  const cutoff = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
  let removed = 0;
  for (let round = 0; round < 20; round++) {
    const { data, error } = await sb.from("summer_attachments").select("path").is("message_id", null).lt("created_at", cutoff).limit(500);
    if (error) throw new Error(error.message);
    const paths = ((data ?? []) as Array<{ path: string }>).map((r) => r.path);
    if (!paths.length) break;
    await removeAttachmentFiles(paths);
    removed += paths.length;
  }
  return { removed };
}
