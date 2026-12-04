/**
 * The server's check before anyone's personal data reaches an AI model
 * (consent.ts has the rules and the words). Fails closed: if the answer
 * can't be read, nothing is sent.
 *
 *   await requireOwnAiConsent(userId);      // the person's own AI feature
 *   await requireClientAiConsent(clientId); // coach-side drafting from a client's records
 *
 * Staff logins always pass (their own data, their own work); a client record
 * with no login is the coach's own record keeping and passes too
 * (`ai_consent_ok_for_client`).
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { AI_CONSENT_VERSION, coachConsentMessage, selfConsentMessage } from "./consent";

export class AiConsentError extends Error {
  readonly aiConsent = true;
}

/** Explicit decline or withdrawal also applies to the owner's linked athlete login. */
async function explicitDenial(userId: string): Promise<{ denied: boolean; unavailable: boolean }> {
  const { data, error } = await (supabaseAdmin as any).from("ai_data_consents")
    .select("granted, text_version").eq("user_id", userId).maybeSingle();
  return {
    unavailable: !!error,
    denied: !!data && (data.granted !== true || Number(data.text_version) < AI_CONSENT_VERSION),
  };
}

export async function userAllowsAi(userId: string): Promise<boolean> {
  if (!userId) return false;
  try {
    const { data, error } = await (supabaseAdmin as any).rpc("ai_consent_ok", { _user: userId, _version: AI_CONSENT_VERSION });
    if (error || data !== true) return false;
    const decision = await explicitDenial(userId);
    return !decision.unavailable && !decision.denied;
  } catch {
    return false;
  }
}

export async function clientAllowsAi(clientId: string): Promise<{ ok: boolean; name: string | null; unavailable?: boolean }> {
  if (!clientId) return { ok: false, name: null };
  try {
    const { data, error } = await (supabaseAdmin as any).rpc("ai_consent_ok_for_client", { _client: clientId, _version: AI_CONSENT_VERSION });
    if (error) return { ok: false, name: null, unavailable: true };
    const name = (data?.name as string | null) ?? null;
    if (data?.ok !== true) return { ok: false, name };
    const { data: client, error: clientError } = await (supabaseAdmin as any).from("clients").select("user_id").eq("id", clientId).maybeSingle();
    if (clientError || !client) return { ok: false, name, unavailable: true };
    if (!client.user_id) return { ok: true, name };
    const decision = await explicitDenial(client.user_id);
    return { ok: !decision.unavailable && !decision.denied, name, unavailable: decision.unavailable };
  } catch {
    return { ok: false, name: null, unavailable: true };
  }
}

/** The signed-in person's own AI feature: refused with a message the app turns into its inline request (useAiConsentInline). */
export async function requireOwnAiConsent(userId: string): Promise<void> {
  if (!(await userAllowsAi(userId))) throw new AiConsentError(selfConsentMessage());
}

/** Coach-side work on a client's records: refused with words for the coach. */
export async function requireClientAiConsent(clientId: string): Promise<void> {
  const r = await clientAllowsAi(clientId);
  if (!r.ok) throw new AiConsentError(r.unavailable
    ? "External AI permission couldn’t be verified. You can continue with the saved records in the app."
    : coachConsentMessage(r.name));
}
