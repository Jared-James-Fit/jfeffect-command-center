/**
 * What deserves the Messages badge (pure, tested in inbox-attention.test.ts).
 *
 * The inbox's Unread chip and the blue dot on a chat say "something new here".
 * The tab badge says "something needs you": a recent message from a person you
 * work with, in a chat you haven't muted or finished. Old unread chats, busy
 * group chats, muted chats and chats marked Done stay as a blue dot in the list
 * (nothing is hidden) but never pile up on the badge.
 */

/** An unread chat older than this stops counting toward the badge (it's still unread in the list). */
export const BADGE_FRESH_DAYS = 7;
/** A personal 1:1 (a teammate, a member's DM) matters for less time than a client's chat. */
export const BADGE_FRESH_DAYS_PERSONAL = 3;

export type AttentionChat = {
  kind: "client" | "support" | "direct" | "group";
  unread: boolean;
  /** When the newest unread message arrived (ISO). Unknown = counted, so a missing date never hides a message. */
  lastInboundAt?: string | null;
  archived?: boolean;
  /** My own settings for this chat (Hide Alerts / deleted from my list). */
  muted?: boolean;
  hidden?: boolean;
  /** Workflow status "done": the coach already dealt with it. */
  done?: boolean;
};

export type AttentionOptions = { now?: number; freshDays?: number };

/** Whether one chat counts toward the badge. */
export function countsTowardBadge(chat: AttentionChat, opts: AttentionOptions = {}): boolean {
  if (!chat.unread || chat.archived || chat.muted || chat.hidden || chat.done) return false;
  // Group chats are busy by nature: blue dot and the Unread chip, never the badge.
  if (chat.kind === "group") return false;
  const days = opts.freshDays ?? (chat.kind === "direct" ? BADGE_FRESH_DAYS_PERSONAL : BADGE_FRESH_DAYS);
  if (!chat.lastInboundAt) return true;
  const at = Date.parse(chat.lastInboundAt);
  if (!Number.isFinite(at)) return true;
  return (opts.now ?? Date.now()) - at <= days * 86_400_000;
}

/** The badge's number: chats that count, once each (by key). */
export function badgeCount(items: { key: string; chat: AttentionChat }[], opts: AttentionOptions = {}): number {
  const seen = new Set<string>();
  let n = 0;
  for (const { key, chat } of items) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (countsTowardBadge(chat, opts)) n += 1;
  }
  return n;
}

/** How many unread chats the badge leaves out, said in words for the "Mark all read" line. */
export function quietCount(total: number, counted: number): number {
  return Math.max(0, total - counted);
}
