/**
 * What Resend itself says it sent (the account behind RESEND_API_KEY): the last
 * emails' From addresses and delivery events, counts only (no recipients or
 * subjects: the workflow log is public). Proves app email leaves through Resend
 * from support@jfeffect.com, not through Lovable.
 */
import { RESEND_FROM_ADDRESS, sendResendText } from "@/lib/email/resend.server";

export type ResendCheck = {
  keySet: boolean;
  listed: number;
  fromSupport: number;
  fromOther: number;
  events: Record<string, number>;
  newest: string | null;
  oldest: string | null;
  error?: string;
};

const address = (from: string) => (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();

export async function checkResend(apiKey: string | undefined, fetchImpl: typeof fetch = fetch): Promise<ResendCheck> {
  const out: ResendCheck = { keySet: !!apiKey, listed: 0, fromSupport: 0, fromOther: 0, events: {}, newest: null, oldest: null };
  if (!apiKey) return { ...out, error: "RESEND_API_KEY is not set on this Worker" };
  const res = await fetchImpl("https://api.resend.com/emails?limit=50", { headers: { Authorization: `Bearer ${apiKey}` } });
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 200);
    return { ...out, error: `Resend ${res.status}: ${body}` };
  }
  const { data } = (await res.json()) as { data?: Array<{ from?: string; created_at?: string; last_event?: string }> };
  for (const e of data ?? []) {
    out.listed++;
    if (address(e.from ?? "") === RESEND_FROM_ADDRESS) out.fromSupport++;
    else out.fromOther++;
    const ev = e.last_event || "unknown";
    out.events[ev] = (out.events[ev] ?? 0) + 1;
    const at = e.created_at ?? null;
    if (at && (!out.newest || at > out.newest)) out.newest = at;
    if (at && (!out.oldest || at < out.oldest)) out.oldest = at;
  }
  return out;
}

/**
 * One test email through Resend, from support@jfeffect.com to support@jfeffect.com
 * (the founder's own inbox, nobody else). A send-only key can't list what it sent,
 * so Resend accepting this one (it answers with the email's id) is the proof.
 */
export async function sendResendTest(
  apiKey: string | undefined,
  runId: string,
  fetchImpl?: typeof fetch,
): Promise<{ sent: boolean; id: string | null; from: string; to: string; error?: string }> {
  const from = `JF Effect <${RESEND_FROM_ADDRESS}>`;
  const base = { from, to: RESEND_FROM_ADDRESS };
  if (!apiKey) return { ...base, sent: false, id: null, error: "RESEND_API_KEY is not set on this Worker" };
  try {
    const { id } = await sendResendText(
      {
        to: RESEND_FROM_ADDRESS,
        from,
        subject: "JF Effect email check",
        text: `This is the app's email check (GitHub run ${runId}). It was sent through Resend from ${RESEND_FROM_ADDRESS}. Nothing to do.`,
        idempotencyKey: `email-check-${runId}`,
      },
      { apiKey, fetchImpl },
    );
    return { ...base, sent: true, id };
  } catch (err) {
    return { ...base, sent: false, id: null, error: String((err as Error)?.message ?? err).slice(0, 300) };
  }
}

export const EMAIL_CHECK_WORKFLOW = {
  audience: "jfeffect-email-check",
  workflow: ".github/workflows/email-check.yml",
  events: ["workflow_dispatch"],
} as const;
