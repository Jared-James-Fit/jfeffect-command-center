# Leaving Lovable: what only Jared can do, in order

Production has run on Cloudflare (hosting) and the own Supabase project `bxenedkkfefgfbenioei` (database, sign-in, files) since the outage cutover on 2026-12-11. Each step below is a dashboard click only Jared can make, or a decision. Claude does the rest.

## Now

1. **GitHub → PR #1686 → approve the merge.** It removes the last Lovable code paths (email packages and routes, the secret copy tool, lovable.app return URLs) and adds the nightly database backup to R2. Merging redeploys jfeffect.com.
2. **Stripe → Developers → Webhooks → the live endpoint.** Resend any event sent between 2026-12-10 23:43 UTC and the cutover; the restored copy predates them, and the webhook ignores events it already applied. Confirm the next delivery shows 200.
3. **jfeffect.com → Admin → Calendar → Booking → Sign in with Google**, with the account the calendar uses today. Claude then deletes the Lovable connector fallback.
4. **Decide on Lovable's database when it comes back** (down since about 18:00 UTC 2026-12-11):
   - whether Claude may switch off its scheduled jobs and lock its login (reversible; its data stays exactly as it is);
   - whether to merge the rows it took between 2026-12-10 23:43 UTC and the outage into the new database. Claude writes that plan first.

## Housekeeping (any time)

5. **Cloudflare Zero Trust → Access → the staging app → add a policy:** action **Service Auth**, include **Service Token**. Put that token in **GitHub → Secrets → Actions** as `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`. Staging health checks then pass.
6. **GitHub → Settings → Environments → staging:** delete `SUPABASE_BACKEND`. Staging then follows the production default, the own project.
7. **Supabase → Account → Access tokens:** renew `SUPABASE_ACCESS_TOKEN` before it expires (30 days from 2026-12-10). Deploys, backups and restores use it.
8. **Twilio:** finish A2P registration for +1 814 929 2674 so texts keep delivering.

## Recovery period (14–30 days of clean use)

9. Nothing to do unless something looks wrong. Claude checks real use (renewals and checkouts with webhook 200s, sign-ins from installed apps, workouts, messages, uploads) and runs a restore drill from the nightly backup into a throwaway project. A throwaway Supabase project bills by the hour, so Claude asks before creating it.

## Retire Lovable (after the restore drill passes)

10. **Cloudflare → Workers & Pages → jfeffect → Settings → Variables and Secrets:** delete `LOVABLE_API_KEY` and any other `LOVABLE_*` secret.
11. **Lovable → project → Domains:** disconnect `notify.jfeffect.com`. Then **Cloudflare → jfeffect.com → DNS:**
    - delete `notify` (NS), `_lovable`, `_lovable.www` and `_lovable-email` (TXT);
    - edit `_dmarc` so `rua=` names your own address instead of `dmarcreports@lovable.dev`;
    - keep `send`, `rsend` and `resend._domainkey`: they are Resend's.
12. **GitHub → Settings → Applications (or Integrations) → Lovable → Uninstall / revoke.**
13. **Lovable → Settings → Plans → cancel the subscription.** Keep the final export and file copy in R2 (`jfeffect-backups/exports/` and the storage mirror). Delete the Lovable project only once you're sure: that's the one step that can't be undone.
