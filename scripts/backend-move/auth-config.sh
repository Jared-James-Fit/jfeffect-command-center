#!/usr/bin/env bash
# Sets the new project's sign-in (auth) settings through the Supabase
# Management API. Prints settings, never secrets.
#
#   MODE=rehearsal  site URL and redirects = staging only, sign-ups off,
#                   send-email hook off (custom SMTP is refused by the
#                   workflow's isolation check). Supabase's built-in
#                   mailer only delivers to the project team's own addresses,
#                   so a reset or invite tried on staging can't reach a client.
#   MODE=cutover    site URL https://jfeffect.com; redirects for jfeffect.com,
#                   www and staging; the send-email hook pointed at
#                   https://jfeffect.com/api/public/hooks/auth-email with a
#                   fresh secret, written to the jfeffect Worker as
#                   SEND_EMAIL_HOOK_SECRET in the same run (needs
#                   CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID); sign-ups
#                   as SIGNUPS (open|closed, to match Lovable's setting).
#
# The native apps load https://jfeffect.com (capacitor.config.ts server.url),
# so they need no extra redirect entries.
#
# Env: SB_TOKEN, REF, MODE; cutover also SIGNUPS, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID.
set -euo pipefail
API="https://api.supabase.com/v1/projects/$REF/config/auth"
case "${MODE:-}" in
  rehearsal)
    body=$(jq -n '{
      site_url: "https://staging.jfeffect.com",
      uri_allow_list: "https://staging.jfeffect.com/**",
      disable_signup: true,
      hook_send_email_enabled: false
    }')
    ;;
  cutover)
    case "${SIGNUPS:-}" in open) ds=false;; closed) ds=true;; *) echo "::error::SIGNUPS must be open or closed"; exit 1;; esac
    secret="v1,whsec_$(openssl rand -base64 32 | tr -d '\n')"
    echo "::add-mask::$secret"
    # Worker first: if this fails, the hook is never switched on with a secret the app doesn't know.
    printf '%s' "$secret" | npx --yes wrangler@4 secret put SEND_EMAIL_HOOK_SECRET --name jfeffect >/dev/null
    echo "  SEND_EMAIL_HOOK_SECRET set on the jfeffect Worker"
    body=$(jq -n --arg s "$secret" --argjson ds "$ds" '{
      site_url: "https://jfeffect.com",
      uri_allow_list: "https://jfeffect.com/**,https://www.jfeffect.com/**,https://staging.jfeffect.com/**",
      disable_signup: $ds,
      hook_send_email_enabled: true,
      hook_send_email_uri: "https://jfeffect.com/api/public/hooks/auth-email",
      hook_send_email_secrets: $s
    }')
    unset secret
    ;;
  *) echo "::error::MODE must be rehearsal or cutover"; exit 1;;
esac

code=$(curl -sS -o /dev/null -w '%{http_code}' -X PATCH "$API" \
  -H "Authorization: Bearer $SB_TOKEN" -H 'Content-Type: application/json' --data "$body")
unset body
[ "$code" = 200 ] || { echo "::error::auth config PATCH answered $code"; exit 1; }

curl -fsS -H "Authorization: Bearer $SB_TOKEN" "$API" | jq -r '
  "  site URL: \(.site_url)",
  "  redirect URLs: \(.uri_allow_list)",
  "  sign-ups open: \((.disable_signup // false) | not)",
  "  send-email hook: \(.hook_send_email_enabled // false) \(.hook_send_email_uri // "")",
  "  custom SMTP host set: \((.smtp_host // "") != "")",
  "  TOTP two-step: enroll \(.mfa_totp_enroll_enabled // "-"), verify \(.mfa_totp_verify_enabled // "-")",
  "  JWT expiry (s): \(.jwt_exp // "-")"'
