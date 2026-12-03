/** Conversations belong to the person, never their plan: coaching accounts always have a coach chat,
 * a self-serve account (handling only, downgraded) has one as soon as messages exist in it. */
export function hasCoachChat(
  c: { id: string; service_tier?: string | null },
  last: Map<string, unknown>,
  states: Map<string, unknown>,
): boolean {
  return c.service_tier !== "self_serve" || last.has(c.id) || states.has(c.id);
}
