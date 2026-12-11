import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

/** Voice memos are short; the transcription model is paid per second of audio. */
const VOICE_MAX_BYTES = 25 * 1024 * 1024;
/** OpenAI's transcriber (POST /v1/audio/transcriptions), on the OpenAI key. */
const TRANSCRIBE_MODEL = "gpt-4o-transcribe";

const Input = z.object({
  messageId: z.string().uuid(),
  storagePath: z.string().min(1),
  mime: z.string().optional(),
});

export const transcribeVoiceMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => Input.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase } = context as any;
    // Verify caller can access this message (RLS-scoped client)
    const { data: msg, error: mErr } = await supabase
      .from("messages")
      .select("id, client_id, sender_role, sender_id, attachments, transcript, transcript_status")
      .eq("id", data.messageId)
      .maybeSingle();
    if (mErr || !msg) throw new Error("Message not found or access denied");

    // Verify storagePath belongs to this message's attachments (prevents IDOR
    // via attacker-supplied path being downloaded through service-role client).
    const attachments = Array.isArray((msg as { attachments?: unknown }).attachments)
      ? ((msg as { attachments: Array<Record<string, unknown>> }).attachments)
      : [];
    const pathAllowed = attachments.some(
      (a) => typeof a?.storage_path === "string" && a.storage_path === data.storagePath,
    );
    if (!pathAllowed) throw new Error("Storage path does not belong to this message");
    // The attachments list is the sender's own words, so the path must also be
    // inside this chat's own folder (message-attachments/<client id>/…).
    const clientFolder = `${(msg as any).client_id}/`;
    if (!(msg as any).client_id || !data.storagePath.startsWith(clientFolder) || data.storagePath.includes("..")) {
      throw new Error("Storage path does not belong to this message");
    }

    // One transcription per message: a done or running one is never paid for again.
    const status = (msg as any).transcript_status as string | null;
    if (status === "ready" || status === "empty") {
      return { ok: true as const, transcript: ((msg as any).transcript as string | null) ?? "" };
    }
    if (status === "processing") return { ok: false as const, status: 409 };

    // The recording goes to OpenAI only with the speaker's permission (5.1.2(i),
    // src/lib/ai-consent): a client's memo needs the client's, whoever asks for the transcript;
    // a coach's memo the caller's (staff always pass). Without it the memo stays a memo.
    const { requireAiTransfer, aiFallbackReason } = await import("@/lib/ai-consent/execution.server");
    const speaker = msg.sender_role === "client"
      ? { clientId: msg.client_id }
      : { userId: msg.sender_id ?? "" };
    const allowed = await requireAiTransfer(speaker).then(() => true, (error) => {
      if (aiFallbackReason(error) === "permission") return false;
      throw error;
    });
    if (!allowed) return { ok: false as const, status: 403 };

    // Coach chats are the coaching layer; a member's account has none.
    const { data: chatClient } = await supabaseAdmin
      .from("clients")
      .select("service_tier")
      .eq("id", (msg as any).client_id)
      .maybeSingle();
    if ((chatClient as any)?.service_tier !== "coaching") {
      throw new Error("Voice transcription is part of coaching chats.");
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      await supabaseAdmin.from("messages").update({ transcript_status: "failed" }).eq("id", data.messageId);
      throw new Error("Missing OPENAI_API_KEY");
    }

    // mark processing
    await supabaseAdmin.from("messages").update({ transcript_status: "processing" }).eq("id", data.messageId);

    try {
      // Download audio with admin client
      const { data: blob, error: dErr } = await supabaseAdmin.storage
        .from("message-attachments")
        .download(data.storagePath);
      if (dErr || !blob) throw new Error(dErr?.message ?? "Download failed");
      // A voice memo is a few MB at most; anything far bigger isn't one.
      if (blob.size > VOICE_MAX_BYTES) throw new Error("That recording is too long to transcribe.");
      const mime = (data.mime || blob.type || "audio/webm").split(";")[0].trim() || "audio/webm";
      const ext = mime.includes("mp4") || mime.includes("m4a") ? "m4a"
        : mime.includes("wav") ? "wav"
        : mime.includes("mpeg") || mime.includes("mp3") ? "mp3"
        : mime.includes("ogg") ? "ogg"
        : "webm";
      const audio = new Blob([await blob.arrayBuffer()], { type: mime });

      try {
        await requireAiTransfer(speaker);
      } catch (error) {
        if (aiFallbackReason(error) !== "permission") throw error;
        await supabaseAdmin.from("messages").update({ transcript_status: "failed" }).eq("id", data.messageId);
        return { ok: false as const, status: 403 };
      }
      const form = new FormData();
      form.append("file", audio, `voice.${ext}`);
      form.append("model", TRANSCRIBE_MODEL);
      form.append("response_format", "json");
      const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      });

      if (!res.ok) {
        const errText = await res.text();
        console.error("Transcription error", res.status, errText.slice(0, 300));
        await supabaseAdmin.from("messages").update({ transcript_status: "failed" }).eq("id", data.messageId);
        return { ok: false as const, status: res.status };
      }
      const json = await res.json();
      const text: string = typeof json?.text === "string" ? json.text.trim() : "";
      await supabaseAdmin
        .from("messages")
        .update({ transcript: text || null, transcript_status: text ? "ready" : "empty" })
        .eq("id", data.messageId);
      return { ok: true as const, transcript: text };
    } catch (e: any) {
      console.error("Transcription failed", e);
      await supabaseAdmin.from("messages").update({ transcript_status: "failed" }).eq("id", data.messageId);
      return { ok: false as const, error: e?.message ?? "failed" };
    }
  });