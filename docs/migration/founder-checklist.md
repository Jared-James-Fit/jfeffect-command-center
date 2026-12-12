# Leaving Lovable: what only Jared can do, in order

Production runs on Cloudflare (hosting, DNS) and the own Supabase project `bxenedkkfefgfbenioei` (database, sign-in, files), with email on Resend, AI on OpenAI and backups in R2. Lovable's database has been frozen since 2026-12-11 22:29 UTC (0 of 69 jobs active, no sign-ins or writes since the switch), and every row it took after the export is on the new database.

The app's code no longer calls Lovable, except Google Calendar's fallback, which goes after step 1. Each step below is a dashboard click only Jared can make. Claude does the rest and checks each one.

## 1. Cut the last runtime link (Google Calendar)

1. **jfeffect.com → Admin → Calendar → Booking → Sign in with Google**, with the Google account the calendar uses today. Today no admin Google sign-in exists, so calendar sync goes through Lovable's connector.
2. Claude then removes the connector fallback and deletes `LOVABLE_API_KEY` and `GOOGLE_CALENDAR_API_KEY` from both Workers (`retire-secrets.yml`). `TWILIO_API_KEY` and `GOOGLE_DRIVE_API_KEY` are unused already and go first.

## 2. DNS (Cloudflare → jfeffect.com → DNS)

The Cloudflare token in GitHub can't edit DNS, so these are yours. Email is unaffected: the app sends from `support@jfeffect.com` through Resend, and nothing uses `notify.jfeffect.com` any more.

3. **Lovable → project → Settings → Domains:** disconnect `notify.jfeffect.com`.
4. **Delete:** `notify` (the NS records), `_lovable`, `_lovable.www` and `_lovable-email` (TXT).
5. **Edit `_dmarc`:** change `rua=mailto:dmarcreports@lovable.dev` to an address you own, e.g. `rua=mailto:jared@jfeffect.com`.
6. **Keep:** MX, SPF, `send`, `rsend` and `resend._domainkey` (Resend's), and the `jfeffect.com` / `www` A records (proxied, served by the Worker).

## 3. Rotate the keys Lovable could see

These secrets were copied from Lovable's secret store, so Lovable could read them. Create a new key at each provider, put it on the Worker (**Cloudflare → Workers & Pages → jfeffect → Settings → Variables and Secrets**, type Secret, same name), then revoke the old key. Tell Claude after each one, and Claude checks the app still works.

7. `OPENAI_API_KEY` (platform.openai.com → API keys).
8. `STRIPE_SECRET_KEY` and `STRIPE_SECRET_KEY_TEST` (Stripe → Developers → API keys → roll). For `STRIPE_WEBHOOK_SECRET`, roll the signing secret on the live endpoint and update the Worker within the grace period Stripe gives.
9. `MUX_TOKEN_ID` / `MUX_TOKEN_SECRET`, `SIGNNOW_*`, `FILLOUT_API_KEY` / `FILLOUT_WEBHOOK_SECRET`, `GOOGLE_OAUTH_CLIENT_SECRET`, `IMPORT_SECRET`.
10. **Don't rotate** these two:
    - `VAPID_*`: new keys would cut off every installed app's push notifications.
    - `LINK_SIGNING_KEY`: it signs links already sent and ids already stored. Once the Lovable project is deleted, the old value unlocks nothing.

    `RESEND_API_KEY`, `R2_*`, `SEND_EMAIL_HOOK_SECRET` and `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` were set straight on the Worker and never passed through Lovable.

## 4. Remove Lovable's access

11. **GitHub → your account (or org) Settings → Applications → Installed GitHub Apps → Lovable → Configure → Uninstall.** Lovable then stops building every push (its "Build unsuccessful" messages are expected until then).
12. **GitHub → Branches:** delete `claude/cutover-gap-payload` (the session can't delete branches).
13. **Optional final copy:** Lovable → Cloud → Database → Export (one a day). Download it, then upload it to Cloudflare R2 → `jfeffect-backups` → `exports/`. The Dec 10 export is already there, and the new database holds everything since, so this is only belt and braces.
14. **Lovable → Settings → Plans → cancel the subscription.** Delete the Lovable project once you're sure. That is the one step that can't be undone.

## Housekeeping (any time)

- **Cloudflare Zero Trust → Access → the staging app → add a policy:** action **Service Auth**, include **Service Token**. Put that token in **GitHub → Secrets → Actions** as `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` so staging health checks pass.
- **GitHub → Settings → Environments → staging:** delete `SUPABASE_BACKEND`. Nothing reads it any more.
- **Supabase → Account → Access tokens:** renew `SUPABASE_ACCESS_TOKEN` before it expires (30 days from 2026-12-10). Deploys, backups and restores use it.
- **Twilio:** finish A2P registration for +1 814 929 2674 so texts keep delivering.
