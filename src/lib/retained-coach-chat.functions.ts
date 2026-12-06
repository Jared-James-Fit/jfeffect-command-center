import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { linkedChatAttachment } from "./linked-chat-attachment";
import type { Message } from "./messages";

const reply = z.object({
  id: z.string().uuid(),
  clientId: z.string().uuid(),
  body: z.string().trim().max(20000),
  attachments: z.array(linkedChatAttachment).max(20).default([]),
  replyTo: z.string().uuid().nullish(),
  attachmentIndex: z.number().int().min(0).max(19).nullish(),
  messageType: z.string().max(50).optional(),
}).strict().refine((value) => !!value.body || !!value.attachments.length);
export type MemberChatReply = z.infer<typeof reply>;

/** An active self-serve member can answer their own retained coach conversation. */
export const replyToRetainedCoachChat = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => reply.parse(input))
  .handler(async ({ data, context }): Promise<Message> => {
    const { saveMemberChatReply } = await import("./retained-coach-chat.server");
    return saveMemberChatReply(context, data);
  });
