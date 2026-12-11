/**
 * Maintenance mode for the backend move's write freeze. When the Worker has
 * JF_MAINTENANCE=on, every request gets 503 + Retry-After, except the hooks the
 * move itself needs (file links for the copy, sign-in emails for the smoke test).
 * Stripe and other webhook senders retry a 503, so their events wait for the new
 * backend instead of landing on the frozen one.
 */
const ALLOWED = ["/api/public/hooks/backend-export", "/api/public/hooks/auth-email"];
export const MAINTENANCE_RETRY_AFTER_S = 600;

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>JF Effect: back shortly</title><style>body{font-family:system-ui,sans-serif;background:#0b0b0c;color:#f4f4f5;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center}main{max-width:28rem}h1{font-size:1.4rem}p{color:#a1a1aa;line-height:1.5}</style></head><body><main><h1>We're upgrading JF Effect</h1><p>The app is briefly offline while we move it to new servers. Nothing you've logged is lost: workouts saved on this device will sync when we're back. Please try again in a few minutes.</p></main></body></html>`;

export function maintenanceResponse(request: Request, flag: string | undefined): Response | null {
  if (flag !== "on") return null;
  let path = "/";
  try {
    path = new URL(request.url).pathname;
  } catch {
    /* treat as a page */
  }
  if (ALLOWED.some((p) => path === p || path.startsWith(p + "/"))) return null;
  const wantsHtml =
    request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
  const headers = {
    "retry-after": String(MAINTENANCE_RETRY_AFTER_S),
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
    "content-type": wantsHtml ? "text/html; charset=utf-8" : "application/json",
  };
  return new Response(
    wantsHtml
      ? PAGE
      : JSON.stringify({ error: "maintenance", retryAfter: MAINTENANCE_RETRY_AFTER_S }),
    {
      status: 503,
      headers,
    },
  );
}
