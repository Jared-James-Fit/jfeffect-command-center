/**
 * The key that signs the app's own links and ids (invites, booking links, setup
 * and activation links, intel and handling links, swap receipts, OAuth state,
 * reading and revision ids).
 *
 * These used to be signed with the database service key directly. That key
 * changes when the backend moves to a new Supabase project, which would break
 * every link already sent. LINK_SIGNING_KEY holds the old service key's value
 * (copied server to server before the move, never shown anywhere), so links
 * keep verifying after the move. Without it, the service key is used, exactly
 * as before.
 */
export function linkSigningKey(): string | undefined {
  return process.env.LINK_SIGNING_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
}
