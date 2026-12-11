# Phase 2: off Lovable Cloud (plan, 2026-12-10)

Goal: own Supabase project, own email/SMS/AI/Google accounts, `LOVABLE_API_KEY` unused, Lovable cancelled. Every account, user ID, workout record and file carried over unchanged. Evidence below is from read-only aggregate queries (no personal data read).

## 1. Can the data move?

| What | How it moves | Evidence |
|---|---|---|
| Tables, functions, RLS, triggers, realtime, `auth.users` **with password hashes**, MFA factors, identities | Lovable → Cloud → Database → Export (pg_dump custom format; one per 24 h, 5 GB cap) → `pg_restore` into the new project | Lovable's export docs (ledger §5, backup-and-restore.md). Size 1.44 GB, of which 1.23 GB is old cron logs (excluded); ~210 MB real data. Proven in the rehearsal: 52 logins, each with a hash, sign in with an existing password. |
| Storage files (12.4 GB, 1,481 objects, 28 buckets) | Not in the export. Copied object by object with service-role keys of both projects (old key never leaves the servers: one-off OIDC-authenticated job, like the secret copy). Most of it copied before the window; only the delta during it. | Per-bucket count + bytes + checksum must match. Order matters: 1 of the 93 storage policies checks `owner`, and 54 check the path, so the `storage.objects` rows (owner, metadata, timestamps) come from the database export and only the file bytes from R2's verified copy. An API upload alone would reset `owner` and lock that policy's files. |
| Vault secrets (`cron_hook_secret`, `payment_reminder_hook_secret`, `email_queue_service_role_key`) | Not portable (encrypted per project). Recreated in the new Vault; values set server-side. | Cron hooks return 200 on the new project. |
| Cron jobs (70) | Restored with the schema if the dump carries `cron.job`; otherwise recreated from `docs/migration/hook-repoint-before-2026-12-09.json` and migrations. Kept **inactive** until cutover. | Count and fingerprints equal. |
| Edge function `sync-discount-code-to-stripe` | In Git; deploy with the Supabase CLI. | Invoked once in rehearsal. |
| Auth settings (Site URL, redirect URLs, email templates/hook, SMTP) | Not exported; set on the new project. | Password reset email arrives, link opens jfeffect.com. |
| Stored backend URLs | 9 rows (`messages.attachments` 7, `chat_sounds.media_url` 2) rewritten by one `UPDATE … replace()`. | 0 rows still name the old project. |

**Sessions do not carry over**: the new project signs everyone out once (same password, same account, same history). Native apps load jfeffect.com remotely (`capacitor.config.ts` `server.url`), so they follow the web deploy and can never keep writing to the old backend.

**Fallback if the export ever lacked hashes:** users are created with the **same UUIDs** through the admin API (`id` preserved), all their data restored as-is, and each gets a password-reset email. No account or history lost; only a new password needed.

## 2. What runs through `LOVABLE_API_KEY` today

| Feature | Lovable path | Usage (30 d unless noted) | Replacement | Already held |
|---|---|---|---|---|
| Coaching AI, Cleo, programs, nutrition (model-client) | `openai:` models direct | **1,063 calls, all `openai`, US$48.79**; 0 gateway calls | none needed | `OPENAI_API_KEY` ✅ |
| Voice-note transcription | gateway chat completions | not logged | OpenAI transcription API | `OPENAI_API_KEY` ✅ |
| Cleo admin assistant hearing/voice (`summer.server.ts`) | gateway (STT; Gemini voice presets) | not logged | OpenAI STT/TTS (OpenAI voices already in presets) | `OPENAI_API_KEY` ✅ |
| Taxes & Books chat (`business-books.server.ts`) | gateway | not logged | model-client `openai:` | `OPENAI_API_KEY` ✅ |
| Post pictures | OpenAI first, gateway fallback | — | drop the fallback | `OPENAI_API_KEY` ✅ |
| **All email**: auth (signup, recovery, codes) + transactional (membership, invites, agreements, plan changes) | Lovable Email (`@lovable.dev/email-js`, pgmq queues, `notify.jfeffect.com`) | ~60 sent/30 d; 5 in dead-letter | Resend API in the same queue worker (auth emails already arrive through it); after the backend move, the new project's Send Email hook targets the same route | founder's Resend account (jfeffect.com verified): **needs an API key** |
| SMS (session reminders, reminders, account texts, manual) | Twilio via Lovable connector gateway | 90 d: 148 sent, US$2.85 | Twilio REST API direct | none: **needs Twilio credentials** |
| Owner's Google Calendar (booking availability, session events, import) | Google Calendar connector gateway | live | the app's existing per-coach Google OAuth (`google_calendar_connections`) | `GOOGLE_OAUTH_CLIENT_ID/SECRET` ✅ |
| Lift/progress video archive to Google Drive (best-effort copy; originals stay in Storage) | Google Drive connector gateway | — | direct Drive OAuth with the same Google client, **or drop** | `GOOGLE_OAUTH_CLIENT_*` ✅ |
| Gmail / Resend connector send paths | gateway | **not linked** (no keys) | removed with the email change | — |

Not set anywhere, so unused: `ANTHROPIC_API_KEY`, `ELEVENLABS_*`, `OURA_*`, `KLIPY_API_KEY`, `SIGNNOW_USERNAME/PASSWORD`.

## 3. SMS

Used, small: session texts 61, reminders 67, account texts 15, manual 4, automation 1 (90 days, US$2.85). Two automations active. Account texts duplicate emails that also go out. Cutting SMS loses only these texts; nothing else depends on it.

## Decisions (founder, 2026-12-10)

- **SMS cut.** Session texts and reminders move to push + email first; then SMS sending is switched off (`sms_settings.enabled = false`, account texts off) and the Twilio connector path removed. `sms_log` history stays.
- **Video backup → Cloudflare R2** (existing account) instead of Google Drive. The same bucket holds a mirror of every Storage object (Supabase keeps no file backups), the final Lovable export (encrypted with `age` before upload) and the final file copy, so both stay outside the new project. R2 S3-API keys go in as Worker secrets. Cost at 12.4 GB: about US$0.20/month (first 10 GB free).
- **Email → Resend, right after the hosting switch** (revised 2026-12-10). Founder's Resend account already has **`jfeffect.com` Verified since 2026-11-23** (region us-east-1, Forge Ready): `resend._domainkey` TXT, `send` and `rsend` CNAMEs to `send/rsend.forge.rmta.net` are the founder's Resend records; leave them as they are. App email sends from **`support@jfeffect.com`** on that domain; no `notify` swap and nothing email-related in the backend window. Both auth emails (Lovable's auth hook → `/lovable/email/auth/webhook` → `enqueue_email`) and transactional emails already pass through one sender, `/lovable/email/queue/process`, so replacing `sendLovableEmail` there with the Resend API moves all app email at once, still on Lovable Cloud. The Resend API key goes in as a Worker secret (founder creates it). Once nothing sends through Lovable Email: delete the `notify` NS delegation (`ns3/ns4.lovable.cloud`) and move `_dmarc` `rua` (today `dmarcreports@lovable.dev`) to an address the founder owns. At the backend cutover the new project's Send Email hook points at the same route.
- **Sign-in emails after the backend move** (added 2026-12-10). On Lovable Cloud, sign-up, invite, recovery, email-change and reauthentication emails start in Lovable Email's auth hook (`/lovable/email/auth/webhook`, signed with `LOVABLE_API_KEY`), which can't be repointed. So **`notify.jfeffect.com` stays connected in Lovable until the cutover**: disconnecting it earlier would most likely stop password-reset and invite emails. Ready on the branch: `/api/public/hooks/auth-email` (`src/lib/auth-email.server.ts`), a Supabase Send Email hook verified with Standard Webhooks, rendering the same templates onto the same `auth_emails` queue. At cutover: new project → Auth → Hooks → Send Email → HTTPS `https://jfeffect.com/api/public/hooks/auth-email`, generate the secret, store it on both Workers as `SEND_EMAIL_HOOK_SECRET`; then send a password reset and an invite to a test address before writes resume. After that, disconnect `notify.jfeffect.com`, delete the `notify` NS delegation and the `/lovable/email/auth/webhook` route.
- **Before cancelling Lovable:** final export and file copy kept in R2, outside the new project.
- **Supabase:** founder creates Pro project `jfeffect`, `ca-central-1`.
- **Hosting switch first.**

## 4. Order (each step shipped and verified while still on Lovable Cloud, so the backend move is data only)

1. **Accounts** (founder): Supabase org on **Pro** + project `jfeffect` in `ca-central-1`; Resend API key for the app (existing account, domain verified); R2 enabled on the Cloudflare account + bucket `jfeffect-backups` + an S3 API token scoped to it; a Supabase access token for GitHub Actions. No Twilio.
2. **Decouple integrations in production on Lovable Cloud** (PRs, each verified live): AI gateway uses → OpenAI; session texts and reminders → push + email, then SMS off; owner calendar → own Google OAuth; Drive archive → R2, plus a Storage mirror to R2; all email → Resend from `support@jfeffect.com` (right after the hosting switch). Then `LOVABLE_API_KEY` has no callers, and the backend window moves data only.
3. **Rehearsal** in a throwaway project in the same org (billed hourly, deleted after): export → encrypted → restore → storage copy → Vault + cron (inactive) → auth settings + email hook → Worker staging pointed at it. Checks: row counts per table; per-user counts of workouts, sets, nutrition logs, messages equal to the old project; 52 logins with hashes; existing password signs in; MFA user challenged; RLS tests; storage counts/bytes/checksums; URL rewrite; offline workout queue replays after re-login. Every step timed → the window.
4. **Cutover window** (measured, expected well under an hour): freeze writes on the old database (read-only), cron off there; final export → restore → storage delta → Vault, cron on, auth hook → Worker secrets/`VITE_SUPABASE_*` → deploy → smoke test → writes on. Rollback until writes resume on the new project: Worker rollback (35 s) + unfreeze the old database.
5. **Recovery window** 14–30 days: old project read-only, cron off, export kept encrypted offline. Then delete Lovable Cloud data and cancel Lovable.

## Built so far (branch `claude/compassionate-cerf-maitzk`, PR #1654, held until after the hosting switch)

- **Email → Resend.** The queue processor (sign-in and app emails) sends through `api.resend.com` from `support@jfeffect.com` once `RESEND_API_KEY` is a Worker secret; until then Lovable keeps sending.
- **The four admin email paths** (billing alerts, coaching-application alerts, the email-sender test, missing-maxes alerts) used `RESEND_API_KEY` as a *Lovable connector* key and sent it to `connector-gateway.lovable.dev`. Setting the account's own key would have handed it to Lovable and failed. They now send straight to Resend when the key is set (any provider setting), and never send it to the gateway (a test checks the source). Today the live setting is `gmail` through Lovable's Gmail connector, whose key isn't set on Lovable, so those four paths already fail; Resend fixes them.
- **Storage → R2 mirror.** `src/lib/r2.server.ts` (S3 SigV4 with WebCrypto, checked against AWS's published examples), `src/lib/storage-mirror.server.ts` and the OIDC-protected hook `/api/public/hooks/storage-mirror`. `.github/workflows/storage-backup.yml` runs it nightly once the repo variable `R2_BACKUP_ENABLED=true`, or by hand. Copies new or changed files to `storage/<bucket>/<path>` in `jfeffect-backups`, never deletes, keeps a manifest at `_manifest/storage.json`, logs counts only.
  - Needs (founder): R2 enabled, bucket `jfeffect-backups`, an R2 API token with Object Read & Write on that bucket only; `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` as `jfeffect` Worker secrets (`wrangler secret put ... --name jfeffect`); then `R2_BACKUP_ENABLED=true`.
  - The Drive archive replacement (lift/progress videos) rides on this mirror: every video in Storage is copied. The 22 media items that live only in Google Drive still need copying out while the Lovable Drive gateway works (next PR).
- **AI → OpenAI.** No code calls `ai.gateway.lovable.dev` any more. Gateway and Gemini/Claude model names in settings run on OpenAI (`openai/X` as X; Google/Anthropic as `gpt-5-mini`, or `OPENAI_TEXT_MODEL` when set). Noticeable changes: form AI and receipt scanning move from Gemini 3 Flash to GPT-5 Mini, voice-note transcripts from Gemini 2.5 Flash to `gpt-4o-transcribe`, and there is no Gemini fallback for post pictures. Production traffic in the last 30 days was already 100% OpenAI direct.
- **SMS off (except security).** `SMS_ENABLED = false` in `src/lib/sms-gateway.server.ts`. Session reminders and last-minute changes go by push plus email (`src/lib/client-notice.server.ts`, same idempotency keys as the texts); appointment reminders by push plus email to attendees and push to the host; unread-message nudges fall back to email instead of a text; meet-prep nudges by push plus email; staff alerts by push (admins already got pushes for applications and bookings). Manual, bulk, automation and payment texts report "Texts are switched off"; past `sms_log` stays readable.
  - **Still on Twilio via Lovable:** security texts (two-step codes, recovery, setup and invite links) and admin test texts. They need `TWILIO_API_KEY` + `LOVABLE_API_KEY` until they move to email (or a direct Twilio account). Next step before cancelling Lovable.
- **Google Calendar → own Google sign-in.** `calendarAccess()` in `src/lib/google-cal.server.ts` uses the business owner's own OAuth token (full calendar scope) when one exists, else Lovable's connector. Today's owner row has no token, so nothing changes until the owner signs in: Admin → Calendar → Booking → Google Calendar → **Sign in with Google**, with the same Google account the connector uses. Redirect URI (must be on the Google OAuth client): `https://jfeffect.com/api/public/google/oauth/callback`; the coach/owner flow now uses the fixed site address instead of the request host. Remove `GOOGLE_CALENDAR_API_KEY` only after the badge reads "Connected (Google sign-in)".
- **Security texts → email; Twilio never called.** `SENT_WHILE_DISABLED = []`. Two-step codes for a phone method go to the login's confirmed email (same code rules); adding a phone is refused; recovery, admin reset, staff invites and coach-sent links go by email; phone-only clients/members without an email get a clear error and "Copy setup link" still works. Trade-off: for the 2 logins whose only second step is a phone, the code now goes to the same inbox that can reset the password; they should add Face ID or an authenticator app.


## Rehearsal 1 result and what rehearsal 2 adds (2026-12-11)

Rehearsal 1 (database only, run 48710937389): 649/649 tables match the export, 173,463 rows, restore 378 s, verify 17 s; wiped after (run 48715265717). Details in the ledger.

Built for rehearsal 2 and the cutover (PR from `claude/compassionate-cerf-maitzk`):

- **Files** (`scripts/backend-move/copy-files.py`, workflow step `copy-files`): restore brings back the 1,486 `storage.objects` rows but not the bytes. The job loads each file from the R2 backup (15-minute links from the backend-export hook; it never holds the R2 keys), checks size and MD5 against R2, upserts it into the new project (keeps the row id), reads it back and checks the MD5 again, then puts owner, owner_id, user_metadata and created_at back from a snapshot. Raises the project file size limit to 500 MiB (largest file 369 MiB; 57 over 50 MiB) and lifts bucket limits during the copy, restoring them even if the run stops. Restartable: progress lives in `backend_move.copied`, so the cutover window copies only files added since the rehearsal. Logs bucket names and counts only. Tested against a local Postgres with a mock Storage/R2 (missing file reported and failed; owners and limits restored; rerun copies nothing).
- **Wipe deletes the bytes too** (`scripts/backend-move/wipe-files.py`): every file is deleted through the Storage API before `wipe.sh` clears the rows, so no client file stays orphaned in the new project.
- **Sessions survive the switch**:
  - `AUTH_STORAGE_KEY` pins the browser session key to `sb-ojrsinmwkqfuukfmtryx-auth-token`, the name supabase-js derives today, so a new project URL doesn't orphan stored sessions.
  - `session-handover.ts`: when the stored access token was issued by another backend than the current one, the session is marked expired before the client starts, so supabase-js swaps the carried-over refresh token for a fresh session at once. No-op today (issuer = current backend).
  - Unproven until rehearsal 2 signs in through staging against the restored copy.

Checked, nothing to do:
- **Edge function `sync-discount-code-to-stripe`:** no caller in the app, the database (functions, triggers) or scheduled jobs; discount codes sync to Stripe from the app's own server code. It isn't deployed to the new project; the folder can go in the final cleanup.
- **Realtime:** the restore keeps the dump's 59 `PUBLICATION TABLE` entries (schema `public`), so the same tables publish changes on the new project.

- **Scheduled jobs and Vault** (`scripts/backend-move/jobs-and-vault.sh`): the restore leaves out the 69 pg_cron jobs and the 3 Vault secrets. In a rehearsal the jobs are re-created from the export inactive (created and switched off in one transaction), Vault stays empty, and the copy's push subscriptions are cleared, so staging pointed at the copy can't run a job, call the live app with a valid secret, or push to a real client's phone. At cutover the jobs keep their original active flag (68 of 69), `cron_hook_secret` and `payment_reminder_hook_secret` are fresh random values (the app reads both from its own database), and `email_queue_service_role_key` is the new project's service key. The wipe now unschedules jobs and empties Vault. Tested locally in both modes against a stand-in pg_cron and Vault.
- **Staging during rehearsal 2** still holds the live Stripe key: billing actions must not be tested on staging while it points at the copy.

- **Sign-in settings** (`scripts/backend-move/auth-config.sh`): in a rehearsal the new project's site URL and redirects are staging only, sign-ups are off and the email hook is off; Supabase's built-in mailer only delivers to the project team, so nothing reaches a client. At cutover: site URL `https://jfeffect.com`, redirects for jfeffect.com, www and staging, the email hook → `/api/public/hooks/auth-email` with a fresh secret written to the Worker as `SEND_EMAIL_HOOK_SECRET` first, and sign-ups matching Lovable's current setting (founder to read it in Lovable → Cloud → Auth).
- **Native apps need no update:** `capacitor.config.ts` loads `https://jfeffect.com` (`server.url`), so installed iOS/Android apps follow the backend switch with the website.

- **Backend switch per environment** (`deploy-cloudflare.yml` step "Backend selection", `prepare-wrangler.mjs` `backend` option): set the GitHub *environment* variable `SUPABASE_BACKEND=own` (on `staging` for rehearsal 2, on `production` at cutover) and the next deploy builds the browser app with the new project's URL and public key, sets the Worker's `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` vars, and uploads its service key with the same Worker version (`--secrets-file`), all fetched from the Management API, never printed. **Going back is a Worker version rollback**, not a redeploy: deploys never delete secrets, so a redeploy without the variable would pair Lovable's URL with the new project's service key. Rolling back to the version before the switch restores URL, public key and service key together (seen on Dec 10, when a rollback restored that version's secrets). Note each environment's live version id before switching it.

Rehearsal 2 order: merge → `backend-move` restore (rehearsal sign-in settings, jobs inactive, push subscriptions cleared) → `copy-files` → note staging's live version → `SUPABASE_BACKEND=own` on the staging environment → deploy staging → sign-in tests on staging.jfeffect.com (no billing actions) → roll staging back to the noted version and remove the variable → `wipe`.

## Cutover plan (draft for Gate 3, 2026-12-11)

Checked read-only on the live database for this plan: PostgreSQL 17.6; the `postgres` role (what the no-credit SQL tool runs as) owns the database and has ADMIN on `authenticator` (the login role behind every browser and server API call), but not on `supabase_auth_admin` or `supabase_storage_admin`. 69 scheduled jobs, 68 active (`forms-scheduled-send-worker` is the one off); 29 of them write with SQL only (no call to the app), so a maintenance page alone does not stop writes.

**Write freeze (old project), all plain SQL through the no-credit tool, all reversible:**
1. Worker maintenance mode on `jfeffect.com` (to build): every page and server call answers 503 with Retry-After, except the OIDC-guarded backend-move hooks. Stripe retries 503s for days, so webhooks wait for the new backend instead of landing on the old one.
2. Every active job off with `cron.alter_job` (68 jobs; `docs/migration/cutover-freeze.sql`).
3. `alter role authenticator nologin` and end its open connections: no API read or write reaches the old database from browsers, installed apps or the Worker.
   - Not covered: sign-ins and direct file uploads (Auth and Storage use roles the tool can't lock). With the app showing maintenance, only an already-open page could do either. Sign-ins only cost that person a fresh sign-in later. Uploads are caught by a straggler sweep after the switch (old `storage.objects` newer than the export → copy from the old project).
4. Founder starts Lovable's export (about 14 minutes). Lovable allows one export a day, so the cutover can't be within 24 hours of a rehearsal export.

**Move:** copy the export to R2, then:
- `restore`: 6–17 minutes measured.
- `copy-files`: 52 minutes measured for all 1,483 files with read-back, one at a time. Now copies 6 at once (`WORKERS`); to be timed in the next rehearsal, target under 15 minutes.
- `jobs` in cutover mode with `JOBS_OFF=forms-scheduled-send-worker`.
- `auth-config` in cutover mode: sign-up setting to read from Lovable first.
- `SUPABASE_BACKEND=own` on the production environment, then a production deploy (about 5 minutes).
- Smoke test: sign-in, a workout save, a message, a video, a scheduled-job run, a password-reset email.
- Then lift maintenance.

**Old project afterwards:** stays frozen (authenticator locked, jobs off) for the 14–30 day recovery window. An un-updated page or app still pointing at it can't write anything there. The workout queue keeps failed saves in the browser and retries every 10 seconds until the new build loads, then the session handover moves the person to the new backend with the same account.

**Rollback (same order every time, so the two backends never run jobs together):**
1. `backend-move` step `jobs-off`: every scheduled job on the new database off, checked at 0 active. Skip it if the `jobs` step hasn't run yet.
2. If production was already switched: Worker version rollback to the pre-switch version (35 s; restores Lovable's URL, public key and service key together). Note that version id before the switch.
3. `cutover-freeze.sql` step 3 on the old database: `authenticator` login back, the 68 jobs back on by name.
4. Maintenance off (`deploy-cloudflare`, target production, maintenance `off`).
- Before maintenance lifts nothing was written anywhere new, so this loses nothing. After it lifts, writes made on the new backend in between would have to be copied back by hand, which is why the smoke test happens first.

**Also in place for the window:**
- A deploy made while maintenance is on is still health-checked: the maintenance page names the build it came from (`jf-release-revision`), and the static files (`sw.js` included) are served before the Worker runs, so they stay 200.
- Signed links already sent (invites, booking, setup, activation, intel and handling links, swap receipts, Google sign-in state) keep working: before the switch, `secret-transfer` action `preserve-link-key` stores today's signing key as `LINK_SIGNING_KEY` on both Workers, and the code prefers it over the new project's service key.

**After the switch:**
- `resign-links`: the 9 rows that stored a full signed link on the old host (voice notes, chat sounds) point at the same files on the new project. Tested on the rehearsal copy: 9 rows, 2 files, 0 left on the old host.
- File reconciliation: `cutover-freeze.sql` step 5 on both databases (count, bytes and a fingerprint per bucket must match), then step 4 for anything uploaded to the old project during the window.
- **Staging afterwards** points at the same new project as production, behind Access, exactly as it shares Lovable's database today: `SUPABASE_BACKEND=own` on the staging environment, set at cutover. A separate staging database would be a new cost (a second project or Supabase branching); deferred, not needed for independence. The rehearsal copy is wiped before the cutover restore, which reuses the same project.

**Window estimate from measured steps:** about 75 minutes with a parallel file copy, 1h50 without. To be confirmed by one timed rehearsal of the whole sequence, which needs its own export day.
