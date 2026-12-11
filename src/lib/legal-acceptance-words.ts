/**
 * The words a person agrees to when they accept a legal document, shown next
 * to the box or name field and recorded word for word with the acceptance
 * (legal.functions.ts recordAcceptance builds them on the server; the screen
 * shows the same). Pure.
 */
export function acceptanceWords(title: string, method: string): string {
  const t = title.trim() || "this document";
  if (method === "typed_name") return `By typing my full legal name, I sign and accept ${t}.`;
  if (method === "link_only") return `I was shown ${t}.`;
  return `I have read and accept ${t}.`;
}

/** Consent keys a person can switch (Account → Privacy & data): lowercase words and underscores. */
export const CONSENT_KEY_RE = /^[a-z][a-z0-9_]{1,59}$/;
