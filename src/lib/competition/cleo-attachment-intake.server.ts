import { createHash } from "node:crypto";
import { ATTACHMENTS_BUCKET, type CleoAttachment } from "@/lib/cleo-attachments";
import type { ConversationFile } from "@/lib/cleo-turn-context";

type Meet = { id: string; name: string };
type Message = { id: string; content: string; attachments: CleoAttachment[] | null };
const competitionText = /\b(?:meet prep|powerlifting|game ?plan|comp(?:etition)? strategy|athlete progress|coaching report|warm[- ]?ups?|qualify(?:ing|ication)?|projected attempts?|attempt selection|attempts? (?:for|at) (?:this|the) meet)\b/i;
const coachText = /\b(?:from|written by|sent by)\s+(?:(?:my|her|his|their|the athlete.s|the external|the primary)\s+)?coach\b/i;
const coachSent = /\b(?:this is|here is|attached is) what (?:her|his|their|my|[\p{L}\p{M}]+(?:[ .-][\p{L}\p{M}]+){0,3}['’]s) coach (?:sent|wrote|shared|provided|gave)\b/iu;
const clean = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Use a staff member's explicit attribution, never the document's title by itself. */
export function coachAttributedAttachment(content: string): boolean {
  const text = content.replace(/\s+/g, " ").trim();
  return coachText.test(text) || coachSent.test(text);
}

export function meetForCleoAttachment(meets: Meet[], text: string, fileName: string, selectedId?: string) {
  const combined = `${text} ${fileName}`;
  const normalized = ` ${clean(combined)} `;
  const named = meets.filter(meet => {
    const label = clean(meet.name);
    return label.length >= 4 && normalized.includes(` ${label} `);
  });
  const attributedMeet = coachAttributedAttachment(text) && /\b(?:meet|competition)\b/i.test(combined);
  const eligible = named.length ? named : competitionText.test(combined) || attributedMeet ? meets : [];
  return eligible.length === 1 && (!selectedId || eligible[0].id === selectedId) ? eligible[0] : null;
}

const cleoOrigin = (messageId: string, path: string) =>
  `From Cleo conversation attachment ${messageId}:${createHash("sha256").update(path).digest("hex").slice(0, 20)}`;

export type CleoCompetitionFile = {
  context: string; competition_id: string; status: string;
  competition: { name: string } | null;
};

/** Match the original message and path, even when several uploads share a name. */
export async function readCleoCompetitionFiles(db: any, clientId: string, files: ConversationFile[]) {
  const origins = files.flatMap(({ messageId, attachment }) => attachment.path ? [cleoOrigin(messageId, attachment.path)] : []);
  if (!origins.length) return [];
  const { data, error } = await db.from("athlete_intel_sources")
    .select("context,competition_id,status,competition:competitions!athlete_intel_sources_competition_id_fkey(name)")
    .eq("client_id", clientId).in("context", origins).not("status", "in", "(deleted,replaced)");
  if (error) throw new Error(error.message);
  return (data ?? []) as CleoCompetitionFile[];
}

export function matchesCleoCompetitionFile(source: CleoCompetitionFile, file: ConversationFile) {
  return !!file.attachment.path && source.context === cleoOrigin(file.messageId, file.attachment.path);
}

const processingStatus: Record<string, string> = {
  ready: "processed", uploading: "upload in progress", queued: "queued for processing", reading: "processing",
  waiting_consent: "external analysis unavailable under athlete permissions", waiting_ai: "waiting for the analysis service",
  stored: "stored for manual review", failed: "processing failed",
};

export function describeCleoCompetitionFiles(files: ConversationFile[], sources: CleoCompetitionFile[] | null) {
  return files.map((file, index) => {
    const linked = sources?.filter(source => matchesCleoCompetitionFile(source, file)) ?? [];
    return `${index + 1}. ${file.attachment.name.replace(/[<>\[\]*`\r\n]/g, " ")} — ${linked.length
      ? linked.map(source => `${source.competition?.name ?? "Competition"} (${processingStatus[source.status] ?? source.status})`).join(", ")
      : sources ? "saved in this conversation. No competition link was found." : "saved in this conversation."}`;
  }).join("\n");
}

/** Call only after the signed-in staff member has been authorized for this athlete. */
export async function importCompetitionChatFiles(db: any, actor: string, clientId: string, selectedId?: string, messageId?: string) {
  // Registration is internal, just like an upload from the competition screen.
  // The existing worker checks consent before an external model can read it.
  const { data: meets, error } = await db.from("competitions").select("id,name").eq("client_id", clientId)
    .eq("status", "upcoming").eq("internal_test", false).limit(20);
  if (error || !meets?.length) return [];
  const { data: chats } = await db.from("summer_chats").select("id").eq("client_id", clientId).eq("user_id", actor).limit(30);
  if (!chats?.length) return [];
  let messages = db.from("summer_messages").select("id,content,attachments").in("chat_id", chats.map((chat: { id: string }) => chat.id))
    .eq("user_id", actor).eq("role", "user").is("superseded_at", null).not("attachments", "is", null);
  if (messageId) messages = messages.eq("id", messageId);
  const { data } = await messages.order("created_at", { ascending: false }).limit(messageId ? 1 : 8);
  const { INTEL_BUCKET, startUploads, finishUpload } = await import("@/lib/athlete-intel/intel.server");
  const { assertOwnAttachments } = await import("@/lib/cleo-attachments.server");
  const refs: string[] = [];
  for (const message of (data ?? []) as Message[]) {
    for (const file of message.attachments ?? []) {
      if (!file.path || !["pdf", "text", "image"].includes(file.kind) || file.size > 25 * 1024 * 1024) continue;
      const meet = meetForCleoAttachment(meets, message.content, file.name, selectedId);
      if (!meet) continue;
      assertOwnAttachments(actor, [file]);
      const origin = cleoOrigin(message.id, file.path);
      const { data: imported } = await db.from("athlete_intel_sources").select("id").eq("client_id", clientId)
        .eq("competition_id", meet.id).eq("context", origin).not("status", "in", "(deleted,replaced)").limit(1).maybeSingle();
      if (imported) continue;
      const { data: registered } = await db.from("summer_attachments").select("path").eq("path", file.path)
        .eq("user_id", actor).eq("message_id", message.id).maybeSingle();
      if (!registered) continue;
      const { data: stored, error: readError } = await db.storage.from(ATTACHMENTS_BUCKET).download(file.path);
      if (readError || !stored || stored.size > 25 * 1024 * 1024) continue;
      const bytes = new Uint8Array(await stored.arrayBuffer());
      const hash = createHash("sha256").update(bytes).digest("hex");
      const identity = createHash("sha256").update(`${clientId}:${meet.id}:${hash}`).digest("hex");
      const intakeId = `${identity.slice(0, 8)}-${identity.slice(8, 12)}-4${identity.slice(13, 16)}-8${identity.slice(17, 20)}-${identity.slice(20, 32)}`;
      const { files: [source] } = await startUploads(db, {
        clientId, competitionId: meet.id, provider: coachAttributedAttachment(message.content) ? "primary_coach" : "unknown",
        providerName: null, purposes: [], context: origin,
        files: [{ name: file.name, size: bytes.length, type: file.mime, hash, intakeId }],
        uploadedBy: actor, viaLinkId: null, replacesId: null,
      });
      if (!source?.sourceId || !source.path) continue;
      const bucket = db.storage.from(INTEL_BUCKET);
      const { error: uploadError } = await bucket.upload(source.path, bytes, { contentType: file.mime, upsert: false });
      if (uploadError) {
        await finishUpload(db, { id: source.sourceId, status: "uploading" }, { failed: true });
        continue;
      }
      await finishUpload(db, { id: source.sourceId, status: "uploading", file_path: source.path, kind: source.kind, client_id: clientId, competition_id: meet.id },
        { extracted: file.kind === "text" ? { text: new TextDecoder().decode(bytes).slice(0, 200_000) } : undefined });
      refs.push(file.name);
      if (refs.length >= 3) return refs;
    }
  }
  return refs;
}
