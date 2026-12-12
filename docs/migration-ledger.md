# Migration ledger: jfeffect.com off Lovable

No secrets or personal data in this file. Update it after every milestone.

- **Branch:** `claude/compassionate-cerf-maitzk` (the session's assigned branch; stands in for `migration/off-lovable`).
- **Status (2026-12-09):** Phase 0 done. Gate 1 approved. Phase 1 code and runbooks ready on the branch; nothing deployed, no production change made.
- **Next action (founder, needs your logins):** see §15.

## 1. Parity: live vs GitHub vs Lovable (verified 2026-12-09)

| Source | Revision |
|---|---|
| Live `jfeffect.com` `<meta name="jf-release-revision">` | `f2c62aa54cc46d91f96c029fded04ac17078bf6b` |
| `origin/main` and local HEAD | `f2c62aa…` |
| Lovable project `latest_commit_sha` | `f2c62aa…` |
| Live `jf-release-source` fingerprint vs `fingerprintWorkingSource()` locally | both `e670153b…1a3b03` |

**No drift.** Workspace clean, no stashes, no unpushed work.

## 2. What the stack actually is

- TanStack Start 1.168 + Vite 7 + Nitro 3 (beta) with preset **`cloudflare-module`**. The build already emits a Cloudflare Worker (`.output/server/index.mjs`, `wrangler.json`, `nodejs_compat`, assets binding). Lovable hosting runs it on Cloudflare today (`server: cloudflare`, `x-deployment-id: psr2.…`).
- `@lovable.dev/vite-tanstack-config` (devDependency) is **the build config**, not cosmetics: it wires tanstackStart, React, Tailwind, tsconfig paths, Nitro with the Cloudflare preset, `VITE_*` injection and the `@` alias. It builds fine outside Lovable (proven locally and in GitHub CI). **Keep as-is** for Phase 1; replacing it is optional.
- Backend: **Lovable Cloud** (Lovable-managed Supabase project `ojrsinmwkqfuukfmtryx`; `get_database_status` = enabled/supabase). The founder does not hold the Supabase organization (docs/SECURITY_AUDIT_2026-11.md).
- Capacitor iOS/Android load **`server.url: https://jfeffect.com`** remotely. A host swap reaches native apps with no app-store build, as long as the domain stays the same.
- Repo is **public** (so GitHub's standard runner is 4 vCPU / 16 GB, free).

## 3. Measured build (this container, 4 vCPU / 15 GB, Node 22)

| Run | Result | Peak RSS (process tree, threads excluded) | Wall |
|---|---|---|---|
| `npm run build` (heap cap 12 GB) | pass | **12.4 GB** | **255 s** |
| same, heap cap 6 GB | **OOM** (`Ineffective mark-compacts`) | 6.9 GB at death | 166 s |

- Real need is between ~7 and ~12 GB. **Cloudflare Workers Builds (8 GB) is not viable as-is.** GitHub Actions `ubuntu-latest` on this public repo (16 GB) already builds it in `web-build-check.yml` (~8 min including tests).
- Likely causes (not yet profiled, optional work): client + SSR + Nitro environments in one process, ~3,000 modules, a 2.2 MB SSR router chunk, 3,174 deprecation warnings logged per build.
- Output: server **52 MB uncompressed** (~11.2 MB gzip), 2,019 server files; public 60 MB, 1,217 files, none over 25 MiB.

## 4. Platform limits (checked 2026-12-09 via search of developers.cloudflare.com; the docs host itself is blocked from this sandbox, re-read before Gate 2)

- Worker size: **64 MiB uncompressed, all plans** (changelog 2026-09-04; compressed limit removed). JF Effect: 52 MB. **Headroom ~15 MB. Real risk as the app grows.**
- 128 MB memory per isolate; 1 s startup; CPU **30 s default, 5 min max on Paid** (set `limits.cpu_ms` if any hook needs more); 10,000 subrequests default on Paid.
- Paid: US$5/month, 10 M requests and 30 M CPU-ms included; $0.30/M requests, $0.02/M CPU-ms over. Static-asset requests free.
- Video uploads go **browser → Supabase Storage directly** (TUS `/storage/v1/upload/resumable`, `lift-video-storage-upload.ts`), so the Worker request-body limit does not apply to them.

## 5. Lovable dependency inventory

| Dependency | What it really does | Required action |
|---|---|---|
| Hosting of `jfeffect.com` (Cloudflare-for-SaaS on Lovable's zone, `185.158.133.1`) | Serves the app | **Replace** (Phase 1) |
| Lovable Cloud Supabase | DB, Auth, Storage, Realtime | **Replace** (Phase 2) |
| `SUPABASE_SERVICE_ROLE_KEY` | Injected by Lovable | **Resolved:** a copy is in the DB's Vault (`email_queue_service_role_key`); its public claims checked: `ref ojrsinmwkqfuukfmtryx`, `role service_role`, expires 2036. Value never read into chat or Git |
| `LOVABLE_API_KEY` | Auth + transactional email, connector gateway, AI gateway fallback | Needed by any host until replaced |
| Lovable Email (`@lovable.dev/email-js` → `api.lovable.dev`; routes `/lovable/email/*`, Supabase auth email hook) | **Sign-up, password reset, magic-link emails** and the transactional queue | **Replace** (Phase 2) with own provider; keep routes until then |
| `@lovable.dev/webhooks-js` | Verifies Lovable's signed email-suppression webhook | Goes with Lovable Email |
| Connector gateway (`connector-gateway.lovable.dev`) | **Twilio SMS**, **Resend**, **Gmail**, **Google Drive** (lift/progress archives), **Google Calendar** (PT session sync, Meet) | **Replace** with direct API calls + founder-owned keys/OAuth |
| AI gateway (`ai.gateway.lovable.dev`) | Fallback/override path in 9 files; defaults already on `OPENAI_API_KEY` | **Replaced** on the branch (PR #1654, held until after the hosting switch): every caller now goes to OpenAI directly; old Gemini/Claude settings run as `gpt-5-mini` (`OPENAI_TEXT_MODEL` overrides), voice notes use `gpt-4o-transcribe` |
| `@lovable.dev/vite-tanstack-config` | Build config (see §2) | **Keep** |
| `lovable.app` / `lovableproject.com` allowlists (security-headers, plans return-URL check, sms link regex, SW preview guard, preview auth storage) | Allow Lovable editor/preview | Keep during overlap; remove after Gate 4 (optional) |

## 6. Database → Lovable host coupling (critical)

- Live (queried 2026-12-09): **40 pg_cron jobs (39 active) + 16 functions** (14 hook callers plus `email_queue_dispatch` / `email_queue_wake`, which call `/lovable/email/queue/process`) call **`https://project--5f1f340c-…lovable.app/…`** with `x-hook-secret` from Vault; 1 job already calls `jfeffect.com` and succeeds; 29 jobs are SQL-only. Every hook response in the last 24 h was 200.
- After a hosting cutover these still run on **Lovable's deployment** of the app, not ours. Same database, so no data split, but: (a) jobs break the moment Lovable stops serving that host; (b) jobs run whatever build Lovable last published.
- **Done (code):** `drizzle/migrations/0048_hooks_follow_site_domain.sql` (renumbered from 0043; runs last so it also repoints the job 0047 creates) repoints all of them to `jfeffect.com`, backing up old definitions in `hook_host_repoint_backup`. Tested on local Postgres 16 with real definitions: repointed, idempotent, owner/grants/SECURITY DEFINER/search_path/schedules kept. Safe to apply now (jfeffect.com serves the same app today), so hooks follow the domain at cutover. **Applied 2026-12-09 20:39 UTC** (step 5, below): no job or function calls Lovable's host any more; 41 jobs + 16 functions backed up.

## 7. DNS, TLS, domain (read-only; via the repo's `site-health` workflow log, run 48239932583)

- Nameservers: **Google Cloud DNS** (`ns-cloud-a1..a4.googledomains.com`), not Cloudflare.
- Apex and `www` → `185.158.133.1` (Lovable). Cert: Google Trust Services WE1, valid to 2027-02-25.
- **Domain registration expires 2027-01-14 (36 days).** Confirm auto-renew before any DNS work.
- Registrar **Squarespace Domains** (`clientTransferProhibited`, DNSSEC unsigned).
- Full record set captured from the authoritative servers by a temporary GitHub workflow (since removed); table in docs/runbooks/deploy-and-rollback.md. Inbound mail: **ImprovMX** (MX + SPF). Auth emails: `notify.jfeffect.com` **delegated to `ns3/ns4.lovable.cloud`** (Mailgun EU). `send` → CNAME `send.forge.rmta.net`. `resend._domainkey` DKIM. DMARC `p=none`, reports to `lovable.dev`. No `_cf-custom-hostname` record.
- Plan (docs/runbooks/deploy-and-rollback.md): **step A** moves DNS to a free Cloudflare zone with identical records still pointing at Lovable (no user-visible change, reversible at Squarespace). **Step B** pre-deploys the Worker, then swaps the two A records for Workers Custom Domains (seconds; rehearsed first on `staging.jfeffect.com`). Lovable keeps the domain verified, so **rollback = remove the custom domains and restore the A records**, never reconnecting Lovable. Whether Lovable's SaaS hostname interferes is checked in that rehearsal.

## 8. PWA, stale clients, Capacitor

- SW (`sw.js`, Workbox `generateSW`) never answers navigations and never caches JS/CSS/HTML; only icons. `skipWaiting` + `clientsClaim`. Live headers: `sw.js` and `manifest.json` `no-cache`; `/assets/*` `immutable`. Manifest is `/manifest.json` (no `.webmanifest`; correct for this app).
- Missing chunks after a deploy recover by one reload (`chunk-recovery.ts`, `app-freshness.ts`). **Hosting swap risk to stale clients: low.**
- Supabase client uses the default storage key `sb-ojrsinmwkqfuukfmtryx-auth-token`. **A new Supabase project signs everyone out** (Lovable docs confirm: password hashes carry over, sessions don't). Offline workout queue (`workout-offline-queue.ts`, IndexedDB) must be tested to replay after re-login against the new project.

## 9. Stripe and duplicate writes

- Webhook `POST /api/public/stripe-webhook` on `jfeffect.com` (live returns 401 without signature: route reachable). Raw-body HMAC verification, `processed_stripe_events` dedupe with stale-claim reclaim. Idempotent.
- Hosting swap: same URL, same secret, same DB → no Stripe change needed if the new Worker gets `STRIPE_WEBHOOK_SECRET`.
- Backend swap: duplicates are prevented only if exactly one backend has pg_cron/triggers enabled. Rehearsal staging must have `pg_cron` and outbound `pg_net` hooks disabled.
- Stripe dashboard endpoint URL not verified (Stripe connector not authorized in this session).

## 9b. More hidden Lovable couplings found while building the pipeline

- **The service worker is not in Nitro's output.** VitePWA writes `sw.js` + `workbox-*.js` to `dist/`; Lovable's publish step merges them into the served assets. A self-host without that loses `/sw.js` (push notifications). `scripts/deploy/prepare-wrangler.mjs` copies them; deploy health check fetches `/sw.js`.
- **`bun.lock` resolves 960 packages from Lovable's private npm mirror.** CI already rewrites them to the public registry (same integrity hashes); the deploy workflow does the same.

## 10. Traffic (Lovable analytics, 2026-11-09 → 12-09)

3,111 visitors, 13,913 page views, 96% Canada, 77% mobile. Plus ~30 HTTP cron jobs (several every minute). Estimated Worker requests well under 10 M/month.

## 10b. Database and storage (read-only, 2026-12-09)

PostgreSQL 17.6. 1.44 GB total, **1.23 GB of it `cron.job_run_details`** (old cron logs), ~210 MB real data. 52 logins (email/password; 1 MFA). **12.4 GB of files**, 1,481 objects, 28 buckets (message-attachments 6.1 GB, lift-videos 4.0 GB, progress-media 1.1 GB; largest file 369 MB). Only **9 stored absolute backend URLs** (messages.attachments 7, chat_sounds.media_url 2). Lovable workspace plan: Pro. Details and the rehearsal plan: docs/runbooks/backup-and-restore.md.

## 11. Cost model (monthly, USD unless noted; ranges until usage numbers come in)

| Item | Phase 1 only (keep Lovable Cloud) | After Phase 2 (own Supabase) |
|---|---|---|
| Cloudflare Workers Paid | $5 | $5 |
| Cloudflare DNS zone (Free) | $0 | $0 |
| GitHub Actions build/deploy (public repo) | $0 | $0 |
| Supabase Pro + compute | (still Lovable) | $25 + $0–15 compute. 0.2 GB DB and 12.4 GB files sit inside Pro's 8 GB disk / 100 GB storage |
| PITR (optional) | — | ~$100+ (price not verified) |
| Email (auth + transactional) | Lovable | Resend free tier or ~$20 |
| SMS, Google APIs, OpenAI, Mux, ElevenLabs | already usage-billed to founder's accounts or via connectors; unchanged | same, billed directly |
| Lovable plan during 14–30 day overlap | current plan (amount unknown to me) | current plan |

Vercel Pro ($20/user + usage) and Railway were considered: both would need the Nitro preset changed and re-verified, with no benefit over Cloudflare for a build that already targets Workers. Fallback trigger: if the Worker exceeds 64 MiB or a hook needs >5 min CPU, move to a Node host (Railway/Fly) with `node-server` preset.

## 12. Risks

1. `LOVABLE_API_KEY` must be copied from Lovable → Cloud → Secrets for Phase 1 (auth emails, SMS, Google). If it can't be, Phase 2's email/connector replacements must land before hosting cutover. (Service-role key: resolved.)
2. Domain expiry 2027-01-14.
3. Worker size: wrangler dry run **47.5 MiB** uncompressed / 10.8 MiB gzip of 64 MiB. ~16 MiB headroom.
4. 35 DB→Lovable-host hooks.
5. Auth emails depend on Lovable Email until Phase 2.
6. Everyone signs out on backend switch.
7. Build memory ~12 GB; any CI runner change below 16 GB breaks deploys.

## 13. Approval log

| Date | Gate | Decision |
|---|---|---|
| 2026-12-09 | Gate 1 | Approved by founder ("do this all for me", "always allow for everything"): Cloudflare Workers Paid (US$5/mo), read-only DB size checks, Phase 1 preparation |
| 2026-12-09 | Steps 6–7 | Founder said "continue" to: publish `main` from Lovable once its build passed; then Claude ran the secret copy (3 runs, last one complete) and published #1643 |
| 2026-12-09 | Step 5 | Approved by founder ("Approved for step 5", "you do it"): migrations 0042–0048 applied through Lovable's managed runner with the required `0049` `SELECT 1;` marker (6.7 Lovable credits) |
| — | Gate 2 (production cutover) | pending: needs founder's Cloudflare and Squarespace logins |

## 14. Deferred optional improvements (not part of migration)

- Cut build memory (split SSR chunk, silence `inputValidator` deprecations, profile).
- Replace `@lovable.dev/vite-tanstack-config` with an explicit Vite config.
- Remove Lovable preview/editor allowlists after Gate 4.
- Supabase custom domain (e.g. `api.jfeffect.com`) on the new project to avoid future backend-URL lock-in.
- Bump GitHub Actions off Node 20 actions.
- Reconsider the repo being public (not a migration blocker).

## 15. Done on 2026-12-09 and what's left

Done (branch `claude/compassionate-cerf-maitzk`):
- `docs/migration-ledger.md` (this), `docs/runbooks/deploy-and-rollback.md`, `docs/runbooks/backup-and-restore.md`.
- `.github/workflows/deploy-cloudflare.yml`: build on GitHub, deploy staging/production with wrangler, PR previews, health check, one-click rollback. Inert until Cloudflare credentials exist; production also needs `CF_PRODUCTION_ENABLED=true`.
- `deploy/cloudflare/worker-settings.json`, `deploy/cloudflare/_headers`, `deploy/cloudflare/secrets.env.example` (names only), `scripts/deploy/prepare-wrangler.mjs` + `src/test/deploy-prepare-wrangler.test.ts`.
- `src/lib/security-headers.ts`: HSTS on jfeffect.com pages; `X-Robots-Tag: noindex, nofollow` everywhere except jfeffect.com/www.
- `drizzle/migrations/0043`–`0048` (not applied; see §16).
- Verified: unit tests, whole-project `tsc`, wrangler dry run with the production config.

Founder-only steps: superseded by §16.

## 16. The one ordered sequence (2026-12-09)

### Production migration state (live catalog + ledger, read-only)

- Live Drizzle ledger: 43 records, newest timestamp `1796669214554` (= `0041`). **Not applied:** `0042_coach_pov_add_client` and four features that existed only as timestamped `supabase/migrations` files, which Lovable's runner never reads: `cleo_control_center`, `cleo_tasks_activity`, `staff_direct_registered_accounts`, `calls_and_meetings` (+ `_schedule`). Their key objects are absent in production (`cleo_config`, `activity_feed`, `chat_staff_recipient_ok`, `coaching_sessions.deck`, `tg_pt_sessions_host_guard`, the meeting-suggestions job). `external_activity_recovery` **is** applied (`0018`, table present).
- Recorded as Drizzle entries the way `0018` was (byte-identical copies, verified with `cmp`): `0043_cleo_control_center`, `0044_cleo_tasks_activity`, `0045_staff_direct_registered_accounts`, `0046_calls_and_meetings`, `0047_calls_and_meetings_schedule`, then `0048_hooks_follow_site_domain`. Journal timestamps `…214555`–`…214561`, strictly after the live maximum, so the runner applies them in exactly this order. Order is by journal timestamp, not file name; the `supabase/migrations` timestamps play no part.
- `node scripts/release/preflight.mjs` against the live ledger with `--expect-pending 0042…0048`: **0 problems**, 7 unapplied in that order. Known pre-existing notes unchanged (1 unmatched record `1790442574536`, 15 unjournaled historical files).
- No statement in 0042–0048 refuses to run inside a transaction. Drizzle applies the pending set in one transaction: one failure rolls all back.
- Two unmerged branches carry a *different* `0042` (`0042_league_adherence_crew`, `0042_reusable_linked_messaging`); they must be renumbered after 0048 if ever merged.

- **Velocity (#1462 and its sibling), checked 2026-12-09:** `20271209110000_velocity_estimate_on_the_set` and `20271209111000_velocity_wait_for_logged_set` (the only migration in #1462) have no ledger entry, but their logic is live: `velocity_worker_claim` is byte-identical; `_apply_video_velocity` and `velocity_worker_watch` match exactly once comments and whitespace are removed (applied without comments); grants are service_role only as the files set; both one-time backfills have 0 rows left to change. **Not** recorded as Drizzle entries on purpose: replaying 111000 would requeue current set-velocity jobs. They stay applied-outside-the-ledger, verified by catalog.
- **Published state, 2026-12-09:** live `jf-release-revision` = `2df8b9a` = tip of `main` (#1636, #1637 published after f2c62aa). Nothing on `main` is unpublished. The unmigrated features are already live code and fail safe (Cleo Control Center falls back to recommended settings; Activity says unavailable; Calls & Meetings is off by `CALLS_MEETINGS_RELEASED = false`) except two staff-only actions that error today: an admin starting a direct message with a registered account that has no client record (the 3-argument `chat_staff_direct_start(uuid,text,uuid)`, 0045; the 2-argument version for messaging a client exists and works) and a coach adding a client in coach view (`coach_pov_prepare_client`, 0042). No client screen depends on the missing objects.
- Cloudflare: account `e10958b17e19c8651d2257cab987c666`; both Workers created in the dashboard (2026-12-09); `jfeffect` workers.dev and Preview URLs off; GitHub has `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; staging Access and `CF_ACCESS_*` pending.

### Step 5 result (2026-12-09, verified read-only)

- Lovable applied 0042–0048 in one transaction through its managed runner. The runner can only run a pending queue by adding a `SELECT 1;` marker migration, so it committed `0049_managed_release_marker_0042_0048` + snapshot + journal entry + regenerated `types.ts` (commit `b69d508`), same as `0041` did for `0040`. Ledger: **51 rows**, 44–50 = the seven journal hashes in order, 51 = marker `1796848775780`.
- `verify-step5.sql` (ledger count adjusted to 51): **all 23 checks ok**: every feature's objects exist; 0 jobs and 0 functions contain `lovable.app`; backup 41 cron + 16 function rows, unreadable by `authenticated`; velocity functions unchanged.
- Per-object comparison with `hook-repoint-before-2026-12-09.json`: **56/56 match** (schedule, active, owner, database; function owner, SECURITY DEFINER, config, ACL; and the exact expected new body). Extras at `jfeffect.com`: the new `meeting-suggestions-tick` (0047), plus `community-daily-visuals` and three functions that already used it.
- First minutes after the switch: 21 hook jobs ran against `jfeffect.com`, 57 cron runs all `succeeded`, HTTP responses all 200.
- The future-migration rule: Lovable's runner always adds a marker entry, so expect ledger = journal entries + markers.

### Step 6 result (2026-12-09 ~20:56 UTC)

- Published `main` @ `9be0dc1` from Lovable (deployment `45516584…`), after its "Build production web app" check passed. Shipped #1638 (copy hook, headers), #1639, #1640, #1642 and the coach add-client hand-off.
- Live check: `x-deployment-id` is the new deployment; `POST /api/public/hooks/secret-transfer` returns 401 without a workflow token (a `GET` gets the page shell, the hook never runs); `jfeffect-command-center.lovable.app` 301-redirects.
- `jf-release-revision` reads `unknown` on Lovable's builds (Lovable doesn't stamp it); use `x-deployment-id` or a route fingerprint to confirm a Lovable publish.

### Step 7 result (copy runs 48405450042, 48405695433)

- Lovable has **24** of the 47 listed names. The other 23 are not set on Lovable at all, so there is nothing to copy. Every link and invite signer (`SETUP_/BOOKING_/HANDLING_INVITE_SECRET`, `INTEL_LINK_SECRET`) falls back to `SUPABASE_SERVICE_ROLE_KEY` when unset, which is how live links are signed today, so that key is the one that must be identical. `GOOGLE_OAUTH_STATE_SECRET` and `WEARABLES_OAUTH_STATE_SECRET` are unset on Lovable too, so those connect flows don't work there today either; parity, not a regression.
- Cloudflare answered random writes with HTTP 500 / code 10013 (each write deploys a Worker version; rapid writes collide). After two runs every staging secret had landed at least once; `jfeffect` still lacked `TWILIO_API_KEY`, `VAPID_SUBJECT`, `SIGNNOW_WEBHOOK_SECRET`. Fix: paced writes with retry (PR #1643), then a third run.
- **Run 48410610684 (after publishing #1643, deployment `f886ee38…`): `jfeffect-staging` 24 copied, 0 failed; `jfeffect` 24 copied, 0 failed.** Step 7 done. Step 8: founder set `CF_STAGING_ENABLED=true`; `CF_STAGING_URL` stays the workers.dev URL until jfeffect.com DNS is on Cloudflare; `CF_ACCESS_*` secrets pending (the Actions variables/secrets API is blocked from this sandbox).
- Runbook DNS table completed 2026-12-09 from the authoritative nameserver (`ns-cloud-a1.googledomains.com`, temporary capture run 48412581280): added `_lovable.www` TXT, `_lovable-email` TXT, `rsend` CNAME `rsend.forge.rmta.net` (DNS only).
- **DNS step A pre-check (2026-12-09, runs 48416800164 + re-check):** founder built the Cloudflare zone (14 records, all DNS only; nameservers `sky.ns.cloudflare.com`, `tosana.ns.cloudflare.com`). Queried non-recursively against Google (`ns-cloud-a1/a2.googledomains.com`) and `sky`: **every record identical** (apex A, MX 10/20, SPF; www A; `_dmarc`, `_lovable`, `_lovable.www`, `_lovable-email`, `resend._domainkey` TXT; `send`, `rsend` CNAME; `notify` NS delegation to `ns3/ns4.lovable.cloud`). `tosana` identical to `sky` on all 12 checked names. A sweep of ~60 common names (mail, autodiscover, DKIM selectors, `_acme-challenge`, `_cf-custom-hostname`, `staging`, …) found nothing else on Google (one Google timeout on `click` re-checked: NXDOMAIN on both). No CAA anywhere; **no DS record at .com** (no DNSSEC to break). Google TTLs 14400 s; Cloudflare's `notify` NS TTL 300 s (harmless). Safe to change nameservers.
- **DNS step A done (founder, 2026-12-09 18:20 ET):** Squarespace nameservers changed to `sky`/`tosana.ns.cloudflare.com` (auto-renew already on). Checked minutes later: `a`, `b`, `m.gtld-servers.net` all delegate to Cloudflare (TTL 172800); no DS; 1.1.1.1, 8.8.8.8 and 9.9.9.9 already return the Cloudflare NS with unchanged apex A (`185.158.133.1`, Lovable) and MX (ImprovMX). Cloudflare zone still "pending" in the dashboard at that time. Site still served by Lovable (unchanged).
- **Zone Active 18:34 ET.** Re-verified through 1.1.1.1, 8.8.8.8, 9.9.9.9: all 13 records as expected (38/39 lookups clean; the 39th returned the right value plus a resolver timeout). Apex still Lovable.
- **Staging rehearsal (custom-domain method), probe run 48432236963, UTC:** 23:42:01 founder adds `A staging 185.158.133.1` (DNS only); public resolver has it by 23:42:06, but the runner's own resolver kept answering NXDOMAIN (cached from its 23:37 lookup) until 23:42:41. Founder deletes the A and attaches the Custom Domain 23:42:41–58 (ET 18:42:41–58); Cloudflare's nameserver switches straight to proxy IPs at 23:43:02 with no empty sample (5 s sampling); 1.1.1.1 nodes all on the proxy IPs within ~20 s. Access (302) enforced from 23:42:41, before the domain was attached: in an active zone, Access applies to non-SaaS names even DNS only. Founder's Chrome showed an error page afterwards: negative-cache, same as the runner.
- **Decision (founder's proposal, adopted):** production switches by **proxying the existing A records with zone routes** `jfeffect.com/*` and `www.jfeffect.com/*` (deploy flag `CF_ATTACH_ROUTES`, replaces Custom Domains / `CF_ATTACH_DOMAINS`). No record is deleted, so no negative-cache gap; rollback is proxy off. Rehearsal moves to `www`, a real Lovable custom hostname: it is the only safe way to prove our zone route wins over Lovable's Cloudflare-for-SaaS hostname once proxied. `staging.jfeffect.com` stays attached to `jfeffect-staging` as its permanent name (custom-domain rollback not timed: production won't use it).
- **`www` rehearsals (2026-12-10 UTC), result: the proxy toggle does NOT move traffic while Lovable holds the hostname.** Routes `jfeffect.com/*` and `www.jfeffect.com/*` on `jfeffect` (version `6cc7f8e7`, `ffb6124`). Rehearsal 1: founder proxied `www` 00:03:37, back to DNS only 00:05:45 (Confirm Change dialog, confirmed 00:05:52); probe used the runner's cached DNS, inconclusive. Rehearsal 2 (pinned-IP probe run 48437686832, every request forced to a fixed IP): proxied 00:15:12, back 00:18:17/00:18:22. While Cloudflare's authoritative answer for `www` was our proxy IP (`104.21.87.55` at 00:15:20), requests pinned to `104.21.87.55` and `172.67.141.230` got Lovable's `301 → https://jfeffect.com/`, identical to requests sent straight to Lovable's `185.158.133.1`; never our Worker. The apex sent to our proxy IPs also returned Lovable (`x-deployment-id: psr2…`). Cloudflare gives the hostname to Lovable's Cloudflare-for-SaaS custom hostname ahead of our zone's Worker route. The founder's Chrome redirect to `jfeffect.com/admin/community` was Lovable's www→apex redirect (the app has no such redirect). **Consequence:** step B must remove `jfeffect.com` and `www` from the Lovable project; proxying first is a safe no-op (proven), so detaching is what actually switches traffic. Rollback after detach is the Worker version rollback, not Lovable.
- **Worker rollback rehearsal (production Worker, no traffic), run 48440220713:** dispatch → `wrangler rollback` → `6cc7f8e7` replaced by `2b6943c7` at 100%: **35 s from dispatch to done**, job 20 s. Redeployed forward from `main` (`ffb6124`) in run 48440330630: version `abf58713`, routes intact.
- **Which build Lovable serves (2026-12-10 ~00:50 UTC):** deployment `b8161de5`. Lovable stamps no commit, so identified by content: a crawl of 800 live JS files finds `80f0155`'s clients-list scope ("Whose clients", `clients.index-DTawsDzG.js`). Commits after `8114b98` touch no app code (only the deploy workflow, `scripts/deploy`, a test and docs), so the live app code = `8114b98` = `ffb6124` = the `jfeffect` Worker's `abf58713`. No pin needed today; the runbook's step B checks it again at the switch.
- **`main`'s Web Build Check red since `8114b98`:** only `src/test/coach-creation-workspace.test.ts` still asserted the pre-`80f0155` wiring (`search.coachId`); the route now filters by `effCoachId` on purpose. Test updated (app code untouched); all 101 test files the check runs pass locally (1,336 tests) and full `tsc` passes. Production builds of the same code already succeeded in the deploy workflow.
- **Rollback plan decided (founder, 2026-12-10):** Worker version rollback for bad releases (35 s), `www` canary before the apex, re-adding the domain in Lovable as the documented last resort. No pass-through fallback Worker: `jfeffect-command-center.lovable.app` redirects to jfeffect.com while it is the primary domain, and `project--5f1f340c-….lovable.app` answers browsers `403 Forbidden` (text/plain, noindex) on `/`, `/sw.js`, `/favicon.ico`, `/login`. Switch window: founder picks one they can watch.
- **Freeze broken by other work (2026-12-10 ~02:30 UTC):** `713a012`, `ba20c93`, `e5d3327` merged to `main` (exercise search, clients/members lists) with migration `0050_exercise_usage_counts_and_shorthand_aliases`, applied in production (ledger 52 rows, newest `1796869311462`). Lovable still serves `b8161de5` (unpublished); the Worker auto-deployed `e5d3327`. `0050` is additive (new SECURITY DEFINER `exercise_usage_counts()` for `authenticated`/`service_role`; five `exercise_aliases` rows, `ON CONFLICT DO NOTHING`), and Lovable's live build already runs against it. **Founder decision:** right before step 1, roll the Worker back to `ed37e6fd` (`d9de868`, Lovable's code), then `CF_PRODUCTION_ENABLED=false` until the post-switch release (`main` + #1653). Deploy workflow changed so rollback (now with an optional `version_id`) ignores `CF_PRODUCTION_ENABLED`; plan step simulated for push/dispatch × flag on/off. Switch moved to the morning of 2026-12-11. Stray branch `claude/email-resend` deleted by the founder.
- Production Worker `jfeffect`: version `aaf490a4` (run 48416786200, health check wrongly aimed at staging, fixed in #1646), then `2b6943c7` from `8fc1148` (run 48419574999, green, check skipped: no production URL yet). No domain attached.

- **Switch, 2026-12-10 (UTC times from the founder, ET clock):** records proxied 09:42:08 (`www`) and 09:42:22 (apex); post-proxy check passed, both still Lovable (no user-visible change). `www` disconnected in Lovable 09:51:30 (Lovable lists it as "www included" under the apex). Cutover check `www` (run 48573828624): `www` served by the Worker at `d9de868`, `/sw.js` `/push-sw.js` `/manifest.json` 200 no-cache, HSTS, indexable, `/auth` 200 (the check used `/login`, which is 404 on Lovable too; fixed to `/auth`); apex still Lovable. Secret verify against `www` (run 48573831477): **24 of 24 match, none different, none missing: VERIFIED.** `notify.jfeffect.com` stays connected in Lovable (sender domain for Lovable Email) until email moves to Resend.

- **Apex switched, 2026-12-10 09:57:47 ET (14:57:47 UTC): `jfeffect.com` is served by Cloudflare.** Founder's browser at 09:58:22: `/`, `/auth`, `/sw.js`, `/push-sw.js` 200 with no Lovable header, signed-in app loads (the browser's `/manifest.json` came from the service worker's cache; fetched directly it is the Worker's, `no-cache`). Cutover check `apex` (run 48574563682): both hosts served by the Worker at `d9de868`, all checks pass. Secret verify against the apex (run 48574568245): 24 of 24 match, VERIFIED. Scheduled jobs after the switch: 51 runs succeeded, every app hook answered 200; 2 "connection failed" at 15:00 UTC are pg_cron's own database connection, the same top-of-hour pattern as before the switch (3–4 an hour on Dec 9 and 10). Stripe webhook route on the Worker rejects an unsigned POST with 401 "Invalid signature" (signature check intact); no Stripe event has arrived since (last processed 2026-12-09 14:22 UTC), so a real delivery is still to be confirmed in Stripe's dashboard. `notify.jfeffect.com` stays on Lovable (Lovable Email sender) until email moves to Resend. `CF_PRODUCTION_ENABLED=false`.

- **Post-switch releases, 2026-12-10:** founder set `CF_PRODUCTION_URL=https://jfeffect.com`, `CF_PRODUCTION_ENABLED=true`. Released `main` alone (run 48576218327, version `b91900af`, healthy at `acffda1`; apex check passed). Then merged #1654 (`f89cadf`: Resend email path, AI straight to OpenAI, texts off except security, own Google Calendar with connector fallback, R2 backup hook): push deploy run 48577587388, version `7427122e`, healthy; apex check passed at `f89cadf` (`/auth` 200). After release: 142 scheduled runs succeeded, every app hook 200; AI calls go to `openai:` (one refusal was the client's AI consent off, as designed). Stripe: live endpoint "JF Membership Live Webhook" 10/10 deliveries 200 this week, none since the switch yet (no event); Bot Fight Mode off; founder disabling the sandbox destination "Test Mode (lovable)" that pointed at the live webhook. Decision: security texts move to email, no Twilio.
- **R2 backup and Resend, 2026-12-10:** founder put `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` on the `jfeffect` Worker (version `ee136fc4`; token "jfeffect Worker - backups", Object Read & Write on `jfeffect-backups` only) and set `R2_BACKUP_ENABLED=true`. First mirror (run 48623770359): 53 batches, all **1,483 files / 17 buckets / 11.5 GiB copied, 0 failed**. Check (`storage-verify` hook, run 48645635512): every bucket's file count, bytes and **MD5 match, 1,483 of 1,483** (473 multipart sources hashed once and remembered in `_manifest/verify.json`); nightly runs mirror then check, retrying a transient GitHub token or R2 5xx. Email: the Worker's Resend key is send-only (can't list sends); `email-check` with `send_test` (run 48644474839) had Resend accept one email from `JF Effect <support@jfeffect.com>` to support@ (id `01a261b8-9c6c-7c9e-8a1e-a3720631e89b`). The queue worker sends through Resend whenever `RESEND_API_KEY` is set (it is).

- **Email queue back on the Worker, Drive clips backed up, 2026-12-10 evening:** a queued test email (21:34 UTC) failed with Lovable's email API error: Lovable's email setup had re-created `email_queue_dispatch()` / `email_queue_wake()` byte-identical to their pre-`0048` versions, so the queue was processed by the old Lovable-hosted build through Lovable Email, not by the Worker through Resend. Migration `0051_email_queue_follows_site_domain` (#1661, merged `57006bf`, deployed version `fb70ffb3`, healthy) repoints them; preflight against the live ledger: 0 problems, only `0051` pending. **Founder rule: no Lovable AI messages or credits**, so `0051` was applied as plain SQL via `query_database`: the merged file byte for byte (sha256 `44268ea9…`), guarded on the ledger max still being `1796869311462`, plus the ledger row (`created_at` 1796939671523) in the same statement, as the runner records it. Result: both functions call `jfeffect.com` (owner, SECURITY DEFINER, search_path kept); 0 functions and 0 cron jobs name `lovable.app`; ledger 53 rows ending `…671523`. Next: founder disconnects `notify.jfeffect.com` in Lovable so Lovable Email stops rebuilding the functions; then re-check them and re-send the test through Resend. Also learned: the morning rollback to `ed37e6fd` restored that version's secrets and dropped the R2 keys added at 13:58 UTC (runbook updated: re-verify secrets after any rollback). Drive-only media (`media_items`, 22 clips, ~840 MiB): new step in the backup workflow (`drive-mirror` hook) copied all 22 to `drive/media_items/<id>`, **22 of 22 MD5-matched against Drive** (run 48663322596); the same run re-checked Storage, 1,483 of 1,483 MD5 matches.

- **Resend confirmed; `notify` must stay until cutover, 2026-12-10 late:** re-sent test (message `aa42157e…`, support@ → jared@jfeffect.com): pending 22:39:30, **sent 22:39:31 UTC** through the Worker and Resend (the identical payload failed on Lovable's path earlier). Both queue functions still call `jfeffect.com`. Found: sign-in emails (recovery, invite, sign-up, email change, codes) start in **Lovable Email's auth hook** (`/lovable/email/auth/webhook`, signed with `LOVABLE_API_KEY`); last sent: recovery 2026-12-04, invite 2026-12-01. That hook can't be repointed on Lovable Cloud, so disconnecting `notify.jfeffect.com` before the backend move would most likely stop them. Built (branch, unmerged): `/api/public/hooks/auth-email`, a Supabase Send Email hook (Standard Webhooks signature, secret `SEND_EMAIL_HOOK_SECRET`) rendering the same templates onto the same `auth_emails` queue; 10 tests, lint and the full type check pass. Founder rule reaffirmed: **no Lovable credits** (no messages, publish or deploy via Lovable).

- **Drive archive retired, sign-in email hook merged, 2026-12-10 23:5x UTC:** founder approved #1663 (squash `481908c`; production deploy run 48674914726, version `e683363e`, healthy at `481908c`). Migration `0052_retire_drive_archive_jobs` applied as plain SQL via `query_database` (no Lovable credits): merged file sha256 `0835104c…`, guarded on ledger max `1796939671523`, ledger row `1796944669191`. Result: ledger 54 rows ending `0052`; `lift-archive-tick-2m` and `media-archive-nightly` gone (69 cron jobs, 0 name `lovable.app`). Admin settings show a File backups card (R2) instead of the Drive cards. `/api/public/hooks/auth-email` is live but unused until the new project's Send Email hook points at it. Founder is now creating the Supabase Pro project `jfeffect` (ca-central-1) and taking the Lovable database export.

- **Lovable database export copied to R2 and inventoried, 2026-12-11 ~01:00 UTC:** Lovable saved the export in its Cloud Storage (private bucket `database_export_10_12_26`, one file `jfeffect-command-center_261210.backup`, 54,917,305 bytes), not as a download. #1666 (founder-approved fix to #1665; squash `18c544a`, production deploy run 48685382646, healthy at `18c544a`) added a server-to-server import to the `backend-export` hook (OIDC, backend-move workflow on main only; only `database_export_*` buckets) and kept those buckets out of the nightly storage mirror, so no second copy of every record lands in `storage/`. Run 48686027528: Worker copied it Storage → R2 `exports/database_export_10_12_26/jfeffect-command-center_261210.backup` in 6 s; the runner's download **MD5 `0e3709f0…` = R2 ETag**, and its 6 MiB-part multipart ETag reproduces the **source's `051e3b10…-9`**, so the R2 copy is byte-identical to Lovable's file (sha256 `63f2d9ed…`). Copy on the runner shredded. Inventory (names and counts only): PostgreSQL **custom** format v1.16, zstd, created 2026-12-10 23:43:40 UTC, server **17.6**, dumped by **pg_dump 18.7**; 11,359 TOC entries (684 tables, 679 with data: public 620, auth 27, storage 10, realtime 9, pgmq 8, cron 2, vault 1, drizzle 1, supabase_migrations 1; 1,571 functions, 1,276 policies, 635 triggers, 11 extensions, 61 publication entries). **Data present for every key table:** `auth.users`, `auth.identities`, `auth.mfa_factors`, `auth.sessions`, `storage.buckets`, `storage.objects`, `cron.job`, `vault.secrets`, `drizzle.__drizzle_migrations`, so logins (with password hashes), two-step factors and file records restore from it. Read by pg_restore 17.12; for the rehearsal, restore with **pg_restore 18** (matches the dumper) into the PG17 target and keep cron inactive. The file stays in Lovable's bucket too until Lovable is cancelled.

- **Restore rehearsal into the new Supabase project, 2026-12-11 04:08–04:46 UTC (founder-approved):** target `jfeffect` (ref `bxenedkkfefgfbenioei`, ca-central-1, **PostgreSQL 17.6**, checked before restoring). Isolation checked first: the new project's send-email hook off, no custom SMTP, pg_cron not installed; no Worker secret, app build or Stripe endpoint references it (live bundle still points at the Lovable Cloud backend). Tooling: `backend-move.yml` step `restore` → `scripts/backend-move/restore.sh` + `restore-filter.py` + `roles-used.py` (#1668, #1670–#1673). Three attempts rolled back cleanly in their single transaction and were fixed: partition `ATTACH` entries on `realtime.messages` (filter misparse), a too-strict schema guard, and grants to Lovable's `sandbox_exec` role (now created NOLOGIN). **Run 48710937389 succeeded:** 649 tables / 173,463 rows restored, **649 of 649 row counts equal the export**; 57 logins (56 with password hashes), 57 identities, 1 two-step factor, 83 sessions, 4,715 refresh tokens, 1,483 file records, 29 buckets, 620 public tables, 1,517 public functions, 1,278 policies, 53 app migrations, 4 queues (empty), **0 scheduled jobs, 0 vault secrets**. **Against the live database** (read-only counts at ~04:20 UTC): 594 tables identical, 55 grew or shrank by activity since the export (export 23:43 UTC; e.g. `pl_exercise_rows` +355, `analytics_events` +224, `storage.objects` +4, `drizzle.__drizzle_migrations` +1 = `0052`, applied after the export); totals 173,463 vs 174,800 (+1,337, 0.8%). So a cutover needs a fresh export taken inside the write freeze. **Timings:** Lovable export generation ~14 min (archive 23:43:40 → stored 23:57:34), copy into R2 6 s, download 1 s, plan 1 s, **restore 378 s**, verify 17 s; whole job ~7 min. **Wiped afterwards** (`wipe` step, #1674; first try hit lock limits and rolled back): run 48715265717, 108 s → public tables 0, functions 0, logins 0, sessions 0, refresh tokens 0, file records 0, buckets 0, app policies 0. The runner's copies of the export and restore script were shredded each run.
- **Rehearsal 2, 2026-12-11 (founder-approved), in progress.** Tooling #1677 (squash `d5bdc80`; production deploy healthy at `d5bdc80`), fixes #1678 (export search after restore; `step=jobs`) and #1679 (named User-Agent: Cloudflare's bot protection 403s Python's default; rollback job takes `target=staging`).
  - **Restore** run 48723074382 (05:45–06:04 UTC): rehearsal sign-in settings applied first (site URL and redirects staging only, sign-ups off, email hook off, no SMTP); PostgreSQL 17.6; **649 of 649 tables match the export**, 57 logins (56 with hashes), 620 public tables; **restore 1,043 s** (vs 378 s in rehearsal 1: same export, so the variance is the target/pooler; budget the window on the slower figure), verify 45 s.
  - **Jobs** run 48726818594: 71 jobs in the Dec 10 export (incl. the 2 Drive archive jobs `0052` later removed), **71 created, 0 active**, definitions identical; Vault empty; push subscriptions and queued pushes cleared in the copy.
  - **Files** run 48729083943 (06:32–07:24 UTC): **1,483 of 1,483 files, 12,442,233,594 bytes**, each download = R2 size + MD5 and each upload read back with the same MD5; 0 failed; row ids unchanged, owner fields put back on 482 rows (0 differ); project file limit raised to 500 MiB; bucket limits restored. **Copy with read-back 3,119 s (52 min)**: at cutover only files added since this copy are copied (restartable), so the window carries a delta, not 52 min.
  - Next: staging pointed at the copy (`SUPABASE_BACKEND=own` on the `staging` environment, founder), sign-in tests, staging rolled back (`target=staging, rollback=true`), `wipe` (now deletes file bytes through the Storage API, unschedules jobs, empties Vault).

### Unrelated work that landed on `main` during step 5

- `claude/elegant-ride-rjoqyz` (another session) merged straight into `main`: coach add-client hand-off. It first called a missing `default_coach_id()` RPC (typecheck failed on `b69d508`); `03481ea` replaced it with app code and deleted the unapplied `supabase/migrations/20271217090000_assign_clients_to_default_coach.sql` (which would have reassigned every coaching client's coach). Behaviour change: an admin adding a client without picking a coach now gets the owner's coach record, not "Unassigned".

### Order

| # | Who | Step | Check |
|---|---|---|---|
| 1 | Founder | Cloudflare account, Workers Paid. Send the Account ID. | — |
| 2 | Claude | Put the Account ID in `CLOUDFLARE_ACCOUNT_ID` (src/lib/secret-transfer.ts), push. | unit tests |
| 3 | Founder | Dashboard: create `jfeffect-staging` and `jfeffect` (Hello World). `jfeffect`: workers.dev and Preview URLs off. Staging: Access on. | Claude confirms both exist via the API check inside the tool |
| 4 | Founder | Merge the PR to `main`. Nothing publishes; the deploy workflow stays inert (no token yet). | GitHub CI |
| 5 | Founder | **Apply migrations 0042–0048** through Lovable's recorded runner (one Lovable request; spends credits, needs your OK). Must come before any publish: the app on `main` needs these tables. | Claude: `docs/migration/verify-step5.sql` all ok (ledger 50 rows ending `…214561` with the journal hashes (51 with the runner's marker) ✅ done 2026-12-09, every feature's objects, nothing on the Lovable host, backup 41 jobs + 16 functions = 57 rows, velocity unchanged) and each repointed object matches `docs/migration/hook-repoint-before-2026-12-09.json` |
| 6 | Founder | **Publish** in Lovable. Meetings, Activity, Cleo Control Center and staff messages go live with their tables; the copy tool goes live. | Claude: live `jf-release-revision` = merged commit; smoke-check those screens |
| 7 | Claude or founder | Actions → "Copy secrets to Cloudflare (one-off)" → `copy` (GitHub OIDC; uses the repo's `CLOUDFLARE_API_TOKEN`; no human sees a value). | Log: copied counts per Worker, failures named, names Lovable doesn't have |
| 8 | Founder | GitHub secret/variables (runbook setup step 4). Run workflow → `staging`. | health check: staging serves the commit and `/sw.js` |
| 9 | Claude or founder | Same workflow → `verify`. | prints VERIFIED (every keyed fingerprint equal) |
| 10 | Founder | `CF_PRODUCTION_ENABLED=true`, run workflow → `production` (unreachable: no domain). | workflow green |
| 11 | Claude | PR deleting the copy hook, workflow and module (`src/lib/secret-transfer*.ts`, `src/routes/api/public/hooks/secret-transfer.ts`, `.github/workflows/secret-transfer.yml`, the test); ledger records VERIFIED. | — |
| 12 | Both | DNS step A, rehearsal on `staging.jfeffect.com`, step B (runbook). | runbook checks |

The `jfeffect` Worker can't be reached before step 12, so its secrets are confirmed by Cloudflare accepting each write in the same run that wrote staging's (same bytes from one loop), and by step 9 on staging. A fingerprint check on jfeffect.com after step B needs the tool back; if wanted, delay step 11 until after cutover.

- **Two-step codes, 2026-12-11:** sign-in codes now go straight to Resend from the Worker (queue only as fallback), so they arrive even where the database's scheduled jobs are off (the rehearsal copy on staging). Texts move off Lovable: `sms-gateway.server.ts` calls `api.twilio.com` directly with the founder's own Twilio account (Worker secrets `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`; Basic auth), never `connector-gateway.lovable.dev`. Only two-step codes (category `security`) are texted, and only once both secrets are set; until then they're emailed as before. Every other text stays off (`SMS_ENABLED = false`); recovery, setup and invitation links stay on email. The sender number is still `sms_settings.from_phone` (must belong to that Twilio account). `LOVABLE_API_KEY` / `TWILIO_API_KEY` are no longer read for texts.

### Own Vite config, no Lovable build package (2026-12-11)

- **What `@lovable.dev/vite-tanstack-config` 2.28.0 did outside Lovable's sandbox** (read from its `dist/index.js`):
  - Plugins in this order: Tailwind, tsconfig paths, TanStack Start (with import protection), Nitro (build only, `defaultPreset: "cloudflare-module"`), React.
  - `VITE_*` values defined as `import.meta.env.*`, lightningcss, the `@` alias, the React/Query dedupe, optimizeDeps, and a dev server on `::`:8080 with a watch debounce.
  - Everything else in it is gated on Lovable's sandbox (`LOVABLE_SANDBOX` / `DEV_SERVER__PROJECT_PATH`) or on the dev server only.
- **`vite.config.ts`** now builds exactly that with the plain plugins (`jfeffectViteConfig`). Both configs resolve to the same plugin list, defines, aliases, dedupe, CSS transformer and build options.
- **Build evidence** (`APP_BUILD_ID=parity`, same route tree, local machine):
  - Lovable config: 270 s. Own config: 248 s.
  - Both produce **3,430 files with byte-identical content** once content hashes and the source fingerprint are normalised.
  - The only differences are Nitro's build date and file mtimes inside the server bundle. A second own-config build differs from the first in exactly those two files, so that is build-to-build noise.
  - An earlier comparison showed 11 files differing. That came from `routeTree.gen.ts` being re-sorted by the first build, not from the config.
- **Packages:**
  - `@lovable.dev/vite-tanstack-config` removed, along with its 29 now-unused sub-dependencies (devtools-vite, oxc-parser and others). No other resolved version changed.
  - `lightningcss@1.32.0` is now a direct dev dependency (same version as before).
  - `bunfig.toml`'s age-check exemption for the Lovable package is gone.
- **Registry:** `bun.lock` and `package-lock.json` no longer reference Lovable's private npm mirror. Same tarballs, same integrity hashes, from registry.npmjs.org. The seven CI workflows no longer rewrite the lockfile.
- **Guard:** `src/test/lovable-independence.test.ts` fails if a Lovable import, package or mirror URL comes back.
- **Still to remove (after the backend cutover):** `@lovable.dev/email-js` and `@lovable.dev/webhooks-js`, used only by the `/lovable/email/*` routes that Lovable Email calls while auth still runs on Lovable Cloud.

### Cutover risks closed, editor hooks removed, founder checklist (2026-12-11)

- **Maintenance-mode health checks:** the 503 page carries `jf-release-revision`, and the deploy check reads it without `curl -f`. Static files, `sw.js` included, are served before the Worker and stay 200.
- **Scheduled-job rollback:** `backend-move` step `jobs-off` turns the new database's jobs off, and fails unless 0 are left. The rollback order is now jobs-off, then Worker rollback, then old-database unfreeze, then maintenance off.
- **Stored signed links:** `resign-links` was run on the rehearsal copy: 9 rows (2 files) now point at the new project, 0 left on the old host.
- **Signed links already sent:** `LINK_SIGNING_KEY`, preserved from today's service key by `secret-transfer` → `preserve-link-key` before the switch.
- **Storage reconciliation:** `file-summary` on the new database, against the same query on the old one (`cutover-freeze.sql` step 5).
  - The fingerprint uses name and size: the new project computes different eTags for large uploads.
  - The copy matched live except for 4 files uploaded after the Dec 10 export (2 headshots, 1 avatar, 1 community post).
- **Staging after the cutover:** it shares the new project behind Access, as it shares Lovable's database today. A separate staging database is deferred (it's a new cost).
- **Two-step (founder's call):**
  - Required for admins only, and only Face ID or an authenticator app counts.
  - A phone already on a login is texted again through the account's own Twilio, and Twilio's error is shown when a text fails.
  - Admins without a strong way: Jared. Non-admins with two-step on: Jarrett Simard (coach). His setup is untouched pending Jared's decision.
- **Lovable editor hooks removed:**
  - The preview auth broker became `browser-storage.ts`: same localStorage and same key on our hosts.
  - The `__lovableEvents` error hook.
  - Editor framing on non-production hosts.
  - Preview-host checks, and the dead "Use Lovable AI" toggle.
- **Founder-only steps:** now one ordered list, `docs/migration/founder-checklist.md`.
- **Still on Lovable until the cutover:** the database, auth, realtime and storage; Lovable Email's auth hook (`notify.jfeffect.com`); the `/lovable/email` routes and their two packages; and the Calendar connector fallback.

### Gmail and Drive connectors gone, own migration runner (2026-12-11)

- **Gmail connector:** the four admin emails (billing alerts, coaching applications, sender test, missing maxes) send only through Resend. With no `RESEND_API_KEY` they fail loudly instead of calling Lovable.
- **Drive connector:** the code that called it now refuses with "no longer connected"; R2 holds the copies. No UI reaches it, `lift_videos` is empty and no progress photo has a Drive id.
- **Guard:** the only `connector-gateway.lovable.dev` caller allowed in `src/lib` and `src/routes` is `google-cal.server.ts`, until Google sign-in is connected under Admin → Calendar → Booking.
- **Migrations without Lovable:** `scripts/release/migrate.sh` + `.github/workflows/db-migrate.yml` (environment `database`, secret `NEW_SUPABASE_DB_URL`). Preflight against the live ledger, exact approved queue, one transaction with the ledger rows, preflight again. `drizzle.config.ts` reads `DATABASE_URL`, not `LOVABLE_DB_MIGRATION_URL`.
  - Evidence (backend-move `migrations-check`, rehearsal copy): 53 ledger rows, `0052_retire_drive_archive_jobs` pending because the copy predates it, and the runner refused because that wasn't the approved queue.
  - `db-migrate.yml` can only be dispatched once it's on `main` (#1682).
- **Release check:** `site-health` no longer asks for "the SHA shown in the Lovable editor"; `docs/PRODUCTION_RELEASE.md` now describes Cloudflare deploys and the runner.

### Backend cutover under outage (2026-12-11, founder-approved)

Lovable Cloud's database (Mini, 1 GB, disk near its 2 GB) stopped answering around 18:00 UTC: sign-in and data API 522, Lovable's SQL tool "database_unreachable", no restart option, no public incident. Jared chose the fallback: production onto the own project from the Dec 10 23:43 UTC export, accepting that later data is missing until merged.

- 18:30 #1682 merged (maintenance mode, cutover tooling, two-step for admins, build without Lovable); deployed `33b1c13`.
- 18:33 `wipe` of the rehearsal copy: 0 tables, logins, files left (files deleted through the Storage API, 28 s; DB 141 s).
- 18:37 `preserve-link-key`: production Worker stored `LINK_SIGNING_KEY` (old service key); staging failed (Cloudflare 10215; behind Access, no users).
- 18:39 maintenance on (503 page).
- 18:39–18:57 `cutover` (new backend-move step): restore 990 s, 649/649 tables match the export (173,463 rows); 71 jobs created, 70 active (`forms-scheduled-send-worker` off), fresh `cron_hook_secret` / `payment_reminder_hook_secret` / `email_queue_service_role_key` in Vault; auth site URL jfeffect.com, sign-ups open (accounts are created server-side; open matches Lovable), send-email hook → `https://jfeffect.com/api/public/hooks/auth-email`, `SEND_EMAIL_HOOK_SECRET` written to the Worker in the same run.
- 18:58 `db-migrate` applied `0052` on the new DB (53 → 54 ledger rows, nothing pending).
- 18:59 #1684: deploys use the own project unless `SUPABASE_BACKEND=lovable` (GitHub variables can't be set from the session). Deploy `0a8b64d` built against `bxenedkkfefgfbenioei`; secrets inherited (`JF_MAINTENANCE` survived). Its health check failed only because curl didn't ask for HTML during maintenance; fixed (Accept: text/html).
- 19:07 maintenance off: `/`, `/auth`, `/sw.js` 200; the browser bundle names only `bxenedkkfefgfbenioei.supabase.co`; Stripe webhook answers 401 to an unsigned request.
- 19:11 `copy-files` from R2: 1,483/1,483 files, 12,442,233,594 bytes, read back, 0 failed, 795 s.
- `resign-links`: 9 rows (2 files) re-pointed, 0 rows left naming the old host.

Open: founder smoke test (sign-in, workout, Messages), Stripe deliveries since Dec 10 23:43 (resend any the copy lacks), merge of data written to the old database after the export once it answers (old DB stays untouched until Jared says otherwise; its jobs can no longer call the app because the Vault secrets changed).

### Lovable leftovers removed after the cutover (2026-12-11)

- Email: the queue processor sends only through Resend; `@lovable.dev/email-js` and `@lovable.dev/webhooks-js` removed from package.json and both lockfiles (only their own entries; no other version changed). Lovable Email's auth webhook and suppression routes deleted (only Lovable called them; the new project's auth hook is `/api/public/hooks/auth-email`). Resend bounce/complaint handling is a backlog item.
- The one-off secret copy tool (workflow, hook, libs, tests) deleted; `LINK_SIGNING_KEY` stays on the production Worker.
- Velocity worker default hook: `https://jfeffect.com/...` (it was still calling Lovable's hosted copy, on the dead database).
- `.env`, `deploy/cloudflare/worker-settings.json` and `supabase/config.toml` name the own project (`bxenedkkfefgfbenioei`), so PR previews and local builds no longer use Lovable's. `AUTH_STORAGE_KEY` keeps the old ref on purpose (session handover).
- Site health: a runner without IPv6 no longer fails the check (Cloudflare serves IPv6); hints point at Cloudflare, not Lovable. Release preflight wording no longer mentions Lovable.
- Still Lovable-related: the Google Calendar connector fallback (until Google sign-in is connected), `LOVABLE_*` Worker secrets (delete after the recovery period), DNS (`notify` NS, `_lovable*` TXT, DMARC `rua`), the old database itself (down; untouched).

### Independent backups and the last code leftovers (2026-12-11, evening)

- Nightly database backup independent of Lovable: `.github/workflows/db-backup.yml` (07:41 UTC). `pg_dump` of the own project (`public`, `auth`, `storage`, `drizzle`, `cron`, `pgmq`), manifest with rows per table and SHA-256, uploaded through the OIDC-guarded `/api/public/hooks/db-backup` to `jfeffect-backups/backups/db/<date>/`, read back and checked (SHA-256 and `pg_restore -l`). Never overwrites a day's backup. PR run against the live own project: 40,909,067 bytes in 58 s, 432 tables with rows, 174,153 rows (173,463 at restore; growth since cutover). Files are already mirrored nightly by `storage-backup.yml`.
- Removed: Lovable's two email preview routes (only Lovable's API called them, gated by `LOVABLE_API_KEY`), the `*.lovable.app` allowance in checkout return URLs, and the stale `@lovable.dev/vite-tanstack-config` entries left in `package-lock.json` (package.json and bun.lock already had none).
- Kept on purpose: `meet-checklist-sql.ts` still renders the historical migration's Lovable URL (it must match the applied migration; the live job was repointed by `0048`). Applied migrations under `supabase/migrations` keep their historical text.
- Still Lovable-related in code: the Google Calendar connector fallback and the inert Drive archive code (`drive*.server.ts`, `*-archive*`; their jobs were dropped by `0052`, and both need `LOVABLE_API_KEY`). Both go in one follow-up PR once Google sign-in is connected.
- Old Lovable database: still unreachable (521 at 20:33 UTC); untouched.

### Cutover gap: writes the export missed (2026-12-11, late evening)

- Found from a client report (logged workouts showed on his phone, not in admin POV or the league). The cutover restored the Dec 10 export (archive 23:43 UTC), and the old database kept taking writes until it went down at ~17:51 UTC Dec 11. Those ~18 hours are missing on the own project for every account: about 1,070 new rows and 27 changed rows. No logins are missing (newest login and client on both: Dec 10 15:35). 4 files uploaded after the export are not on the new project yet (2 account headshots, 1 avatar, 1 community photo).
- The league is computed live from workouts, so restored workouts count without any other change (on the old database that client is ranked 3rd for December, 170 points, 11 workouts).
- Tooling: `.github/workflows/cutover-gap.yml` (manual). `report` lists rows on the new DB since a time; `diagnose` replays the POV reads for one admin and one client inside rolled-back transactions; `apply` decrypts a catch-up payload from a temporary branch and runs it in one transaction (`session_replication_role = replica`, insert-if-missing, update only where the old row is newer and the new row wasn't changed after the switch), `dry_run` rolls back.
- Catch-up payload: rows from the old database with any timestamp from Dec 10 23:00 UTC, 1,754 rows in 103 tables (page views, analytics, two-step codes/sessions, notification dedupe/queues and similar logs excluded).
- Second, unrelated finding: the admin's current sign-in session (created 22:13 UTC) has no two-step confirmation, so admin reads return nothing until two-step is confirmed on that session (an aal2 read of the same client returns his rows). Working as designed; confirm two-step after each sign-in.
- 22:29 UTC: the old database's scheduled jobs switched off (`cutover-freeze.sql` step 1, jobs only; `authenticator` left as is). Before: 68 active, `forms-scheduled-send-worker` off. After: 0 active. They had kept running after the cutover and calling `jfeffect.com` hooks, which run against the new database, so each tick was running twice. Undo is step 3.
- **Applied 2026-12-11 22:33 UTC** (`cutover-gap` apply, run 48890008808, after two rolled-back dry runs 48889563311 / 48889764549): one transaction, COMMIT. Largest: `pl_exercise_rows` +393, `client_activity_log` +107, `pl_days` +77, `athlete_xp_events` +52, `pl_row_results` +48, `pl_schedule_audit` +47, `league_prescription_snapshots` +34, `messages` +18, `progress_bodyweight` +12, `pl_day_completions` +9, `pl_scheduled_workouts` +8; updates where the old copy was newer: `nutrition_targets` 16, `nutrition_roadmaps` 13, `competition_competitors` 20, `push_subscriptions` 8, `clients` 4. Stripe: both gap events were already on the new DB.
- **Verified** (`diagnose`, run 48893014430): the reported member has 14 scheduled / 11 completed (was 7 / 6); admin reads as the live session return them; December league: rank 5, 170 points, 11 workouts, qualified (same points as on the old database); every top-15 member has at least the points the old database showed.
- Temporary branch `claude/cutover-gap-payload`: payload removed (tip is a README only; the session can't delete branches). Delete the branch in GitHub. The one-off passphrase was shredded locally but is visible in the three apply runs' inputs, so the old commit holding the encrypted file should go with the branch.
- **Post-export files copied 2026-12-12** (founder-approved; `cutover-gap` step `files`, run 48904440596): 15-minute signed links made inside the old database (its key stayed there), each download matched the old object's MD5, uploaded to the same bucket and path, owner put back, read back: 4 of 4 (2 account headshot files, 1 avatar, 1 community daily photo). Workout history check: all 59 `workout_versions` rows the old database wrote since Dec 9 12:00 UTC are on the new one. Left out on purpose: notification dedupe/queue, funnel and email-log rows (old queued pushes would send stale notifications).
- **Log rows, 2026-12-12** (founder-approved; `cutover-gap` apply run 48908876845 after dry run 48908612768, COMMIT): `membership_funnel_events` +58 (inserted without their old ids, which the new database had reused since the cutover; skipped if the same time, visitor and event exists), `email_send_log` +4 and `notification_dedupe` +2 (the rest were already there). Left out on purpose: `push_notification_queue` (5 old queued pushes would send stale notifications) and `push_notification_dedupe` (all dated Dec 10–11, no effect now). Temporary branch `claude/cutover-gap-payload` holds only a README again; delete it in GitHub.
- **Unrelated bug found on the same report, fixed** (commit `71f0200`, deployed healthy): the Workouts Split (list) view left out every workout in the logged-workouts block, so a member who logs their own sessions showed Rest Day all week there (own view and POV) while the strip and month showed them. It now lists them; at-home backup sessions stay out.

## Cutover gap restored (2026-12-11, late evening)

- The other session's `cutover-gap.yml` apply (run 48890008808, committed) restored the rows written to the old database between the Dec 10 export and the 19:07 UTC cutover. That includes Jarrett Simard's program for his client: pl_preps 2, pl_blocks 5, pl_days 77, pl_exercise_rows 393, messages 18.
- Independent check: `backend-move.yml gap-plan` (run 48893170734, rolled back) read 70,463 old-database rows created or updated from Dec 9 12:00 UTC to the cutover. Every program and message row matches the live database. 139 log-type rows remain unmerged on purpose: funnel events, push dedupe, 16 workout_versions snapshots, 5 queued pushes (stale, must not be sent), email log. `gap-merge` was not run, so one merge path stays authoritative.
- The program builder save error (null `manual_override`) was fixed in #1686.

## Last Lovable code removed (2026-12-12)

- #1710 merged as a6a33da, deployed to production (run 48930461192, success). Live `jf-release-revision` is a6a33da; `/`, `/auth`, `/sw.js` all 200.
- What it removed: the old-database delta hook and gap job, `lovable.app` from the sign-in link allow-list, the `SUPABASE_BACKEND=lovable` branch in the deploy workflow, `notify.jfeffect.com` as the email domain, the cutover-check workflow, and Lovable wording in admin messages. A test now fails if code points at the old project again.
- Added `retire-secrets.yml`: it deletes one named Worker secret from both Workers, and refuses if code still reads that name.
- One runtime link to Lovable is left: Google Calendar goes through Lovable's connector until the owner signs in with Google (Admin → Calendar → Booking). The check on 2026-12-12 found no admin Google connection with a refresh token.
- Not yet run: retiring TWILIO_API_KEY and GOOGLE_DRIVE_API_KEY (no code reads either). LOVABLE_API_KEY and GOOGLE_CALENDAR_API_KEY go after the calendar fallback is removed. LINK_SIGNING_KEY stays as it is (stored ids depend on it).
- Founder steps (DNS, notify disconnect, key rotation, GitHub app, cancel): docs/migration/founder-checklist.md.

## App fully off Lovable at runtime (2026-12-12)

- Owner signed in with Google from the app at 12:09 UTC. The database shows 1 owner connection with a refresh token, the full calendar scope and Fitness Coaching selected.
- #1715 merged as b59b3cb and deployed (run 48974479990, success; live `jf-release-revision` b59b3cb). The calendar uses only the owner's Google sign-in. The Lovable connector code is gone, and a test fails if any app code reads LOVABLE_API_KEY, GOOGLE_CALENDAR_API_KEY or connector-gateway.lovable.dev.
- Also fixed in #1715: `/admin/google-calendar?connected=1` crashed right after sign-in (the router reads `1` as a number). Regression test added.
- Retired: LOVABLE_API_KEY (run 48975065801) and GOOGLE_CALENDAR_API_KEY (run 48975154758), deleted from production. On staging they're removed from its newest version and drop off at its next deploy. TWILIO_API_KEY and GOOGLE_DRIVE_API_KEY were retired earlier today.
- The app now makes no calls to Lovable and holds no Lovable key. What's left is account housekeeping (docs/migration/founder-checklist.md): DNS cleanup, rotate keys Lovable could see, uninstall the Lovable GitHub app, cancel, delete the project. Before deleting the project, point the apex and www A records at 192.0.2.1 (proxied). The Worker routes `jfeffect.com/*` and `www.jfeffect.com/*` already serve every path, so nothing reaches 185.158.133.1 today.
