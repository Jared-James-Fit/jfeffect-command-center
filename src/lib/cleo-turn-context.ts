import type { CleoAttachment } from "@/lib/cleo-attachments";
import { isLocalFollowup } from "@/lib/cleo-local-intent";

export type AttachmentMessage = { id: string; content: string; attachments?: CleoAttachment[] | null };
export type ConversationFile = { messageId: string; attachment: CleoAttachment };

const reference = /\b(?:attachments?|files?|pdfs?|documents?|uploads?)\b|\b(?:i (?:sent|uploaded|attached)|you (?:read|received))\b/i;
const recheck = /\b(?:are you sure|(?:double|re)[ -]?check|check (?:that|again)|look (?:again|at it)|try again)\b/i;
const priorReply = /\b(?:your (?:last |previous |earlier )?(?:answer|response|reply)|what (?:did|had) you (?:say|write|mean)|as you (?:said|mentioned))\b/i;

export function refersToPriorReply(text: string) {
  return priorReply.test(text) || recheck.test(text) || isLocalFollowup(text);
}

export function refersToAttachment(text: string) {
  return reference.test(text);
}

/** Files are newest first, within the active branch of the caller's conversation. */
export function conversationFiles(question: AttachmentMessage, uploads: AttachmentMessage[], previousQuestionId?: string | null): ConversationFile[] {
  const files = (messages: AttachmentMessage[]) => messages.flatMap(message => (message.attachments ?? [])
    .map(attachment => ({ messageId: message.id, attachment })));
  if (question.attachments?.length) return files([question]);
  const text = question.content.toLowerCase();
  const candidates = files(uploads);
  const named = candidates.filter(({ attachment }) => text.includes(attachment.name.toLowerCase()));
  if (named.length) return named.slice(0, 5);
  if (refersToAttachment(text)) {
    const index = ordinalFile(text);
    if (index != null) return files(uploads.slice(0, 1)).slice(index, index + 1);
    if (/\b(?:attachments|files|pdfs|documents|uploads|all)\b/i.test(text)) return candidates.slice(0, 5);
    return files(uploads.slice(0, 1));
  }
  const previous = uploads.find(message => message.id === previousQuestionId);
  return previous && refersToPriorReply(text) ? files([previous]) : [];
}

function ordinalFile(text: string): number | null {
  const number = text.match(/\b(?:attachment|file|pdf|document|upload)\s*#?([1-5])\b/)?.[1];
  if (number) return Number(number) - 1;
  const ordinal = text.match(/\b(first|second|third|fourth|fifth) (?:attachment|file|pdf|document|upload)\b/)?.[1];
  return ordinal ? ["first", "second", "third", "fourth", "fifth"].indexOf(ordinal) : null;
}
