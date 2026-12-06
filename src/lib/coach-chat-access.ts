/** Conversations belong to the person, never their plan: coaching accounts always have a coach chat,
 * a self-serve account (handling only, downgraded) has one as soon as messages exist in it. */
export function hasCoachChat(
  c: { id: string; service_tier?: string | null },
  last: Map<string, unknown>,
  states: Map<string, unknown>,
): boolean {
  return c.service_tier !== "self_serve" || last.has(c.id) || states.has(c.id);
}

/** Staff subscriptions can receive a broader stream than the member-facing timeline. */
export function visibleCoachMessage(
  message: { is_internal_note: boolean; delivery_status?: string },
  role: "admin" | "client",
): boolean {
  return (role === "admin" || message.is_internal_note === false)
    && (message.delivery_status === "sent" || message.delivery_status === "sending");
}
