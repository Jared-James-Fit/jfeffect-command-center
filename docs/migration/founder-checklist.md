# Leaving Lovable: what only Jared can do, in order

Everything else is automated or done by Claude. Each step says where to do it and what Claude does next. Nothing irreversible happens before step 9.

## Now (nothing changes for users)

1. **GitHub → PR #1682 → approve the merge.** This ships admin-only two-step, texts for phones already on a login, the build without Lovable's package, and the cutover tooling.
   - Done 2026-12-11: `LINK_SIGNING_KEY` preserved on the production Worker before the move (the copy tool was deleted afterwards).
2. **staging.jfeffect.com → sign in and test** (it runs on the rehearsal copy; don't buy anything).
   - Check sign-in, a workout, messages and a video.
   - Then **GitHub → Settings → Environments → staging** → delete `SUPABASE_BACKEND`.
   - Claude rolls staging back and wipes the copy.
3. **Cloudflare Zero Trust → Access → the staging app → add a policy:** action **Service Auth**, include **Service Token**. Then put that token in **GitHub → Secrets → Actions** as `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`.
   - Staging health checks then pass.
4. **jfeffect.com → Admin → Calendar → Booking → Sign in with Google**, with the account the calendar uses today. This ends the last Lovable connector.
5. **Lovable → Cloud → Auth:** read whether new sign-ups are allowed, and tell Claude. The new project copies that setting. This is reading only, no credits.

## Gate 3: approve the cutover

6. **Pick a 2-hour window you can watch**, at least 24 hours after any Lovable export (Lovable allows one a day). Tell Claude "approved" with the time.

## The cutover window

Claude runs maintenance mode, the write freeze, the restore, the file copy, jobs, sign-in settings and the checks. Your parts:

7. **Lovable → Cloud → Database → Export** when Claude says the freeze holds (about 14 minutes).
8. **GitHub → Settings → Environments → production → add `SUPABASE_BACKEND = own`** when Claude asks. Claude deploys.
9. **Sign in on jfeffect.com** (your password, then Face ID or your authenticator app). Open a workout, a message and a video. Say "good" and Claude lifts maintenance.
   - If it's not good, Claude rolls back. The order is in `phase-2-plan.md`.
10. **Stripe → Developers → Webhooks:** the next deliveries show 200.

## After the cutover (the same day)

11. **Lovable → project → Domains → disconnect `notify.jfeffect.com`.** Lovable Email stops; sign-in emails already come from Resend through the new project.
12. **Cloudflare → jfeffect.com → DNS:**
    - Delete `notify` (NS), `_lovable`, `_lovable.www` and `_lovable-email` (TXT).
    - Edit `_dmarc` so `rua=` names your own address instead of `dmarcreports@lovable.dev`.
    - Keep `send`, `rsend` and `resend._domainkey`: they are Resend's.
    - Claude then opens one PR removing the rest of Lovable's code: the `/lovable/email` routes and their two `@lovable.dev` packages, the Gmail, Drive and Calendar connector fallbacks, and the `LOVABLE_*` Worker secrets. Your OK merges it.
13. **GitHub → Settings → Secrets:** renew `SUPABASE_ACCESS_TOKEN` before it expires (it was made for 30 days on Dec 10). Claude's backup and restore jobs use it.

## Recovery period (14–30 days, old project frozen, read-only)

14. Nothing to do unless something looks wrong. Claude runs a full restore test from the R2 backup into a throwaway project and records the evidence.

## Retire Lovable (after the restore test passes)

15. **GitHub → Settings → Applications (or Integrations) → Lovable → Uninstall / revoke.**
16. **Lovable → Settings → Plans → cancel the subscription.** Delete the project only once you're sure: that is the one step that can't be undone.
17. **Twilio** (whenever convenient, not part of the move): finish A2P registration for +1 814 929 2674 so texts keep delivering.
