import type { CleoAttachment } from "@/lib/cleo-attachments";
import { isLocalFollowup } from "@/lib/cleo-local-intent";

export type AttachmentMessage = { id: string; content: string; attachments?: CleoAttachment[] | null };
export type ConversationFile = { messageId: string; attachment: CleoAttachment };

const fileWord = "attachments?|files?|pdfs?|documents?|uploads?|screenshots?|photos?|images?|videos?|clips?";
const reference = new RegExp(`\\b(?:${fileWord})\\b|\\b(?:i (?:sent|uploaded|attached)|you (?:read|received))\\b`, "i");
const recheck = /\b(?:are you sure|(?:double|re)[ -]?check|check (?:that|again)|look (?:again|at it)|try again)\b/i;
const priorReply = /\b(?:your (?:last |previous |earlier )?(?:answer|response|reply)|what (?:did|had) you (?:say|write|mean)|as you (?:said|mentioned))\b/i;
const attachmentFollowup = /\b(?:(?:is|was|were|has|have) (?:it|that|they|those|these) (?:been )?(?:read|processed|queued|uploaded|linked)|(?:did|can|could) you (?:read|see|find|process|open) (?:it|that|them|those|these)|(?:what|which) (?:competition|meet) (?:is|was|are|were) (?:it|this|that|they|these|those))\b/i;

export function asksAttachmentStatus(text: string) {
  return /\b(?:status|which competition|what (?:competition|meet)|which (?:files?|attachments?) (?:did|are|were)|did you (?:get|receive)|list (?:the |my )?(?:files|attachments))\b/i.test(text)
    || /\b(?:is|was|were|has|have) (?:it|that|they|those|these) (?:been )?(?:read|processed|queued|uploaded|linked)\b/i.test(text);
}

export function refersToPriorReply(text: string) {
  return priorReply.test(text) || recheck.test(text) || attachmentFollowup.test(text) || isLocalFollowup(text);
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
    if (/\b(?:attachments|files|pdfs|documents|uploads|screenshots|photos|images|videos|clips|all)\b/i.test(text)) return candidates.slice(0, 5);
    return files(uploads.slice(0, 1));
  }
  const previous = uploads.find(message => message.id === previousQuestionId);
  return previous && refersToPriorReply(text) ? files([previous]) : [];
}

function ordinalFile(text: string): number | null {
  const number = text.match(new RegExp(`\\b(?:${fileWord})\\s*#?([1-5])\\b`))?.[1];
  if (number) return Number(number) - 1;
  const ordinal = text.match(new RegExp(`\\b(first|second|third|fourth|fifth) (?:${fileWord})\\b`))?.[1];
  return ordinal ? ["first", "second", "third", "fourth", "fifth"].indexOf(ordinal) : null;
}
