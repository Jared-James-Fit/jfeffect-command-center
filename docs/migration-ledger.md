# Migration ledger: jfeffect.com off Lovable

No secrets or personal data in this file. Update it after every milestone.

- **Branch:** `claude/compassionate-cerf-maitzk` (the session's assigned branch; stands in for `migration/off-lovable`).
- **Status:** Phase 0 done (2026-12-09). Waiting on **Gate 1**.
- **Next action:** founder answers the Gate 1 questions at the bottom.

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
| `SUPABASE_SERVICE_ROLE_KEY` | Injected by Lovable; repo docs say Lovable Cloud does not surface it | **Blocker for Phase 1** unless retrievable |
| `LOVABLE_API_KEY` | Auth + transactional email, connector gateway, AI gateway fallback | Needed by any host until replaced |
| Lovable Email (`@lovable.dev/email-js` → `api.lovable.dev`; routes `/lovable/email/*`, Supabase auth email hook) | **Sign-up, password reset, magic-link emails** and the transactional queue | **Replace** (Phase 2) with own provider; keep routes until then |
| `@lovable.dev/webhooks-js` | Verifies Lovable's signed email-suppression webhook | Goes with Lovable Email |
| Connector gateway (`connector-gateway.lovable.dev`) | **Twilio SMS**, **Resend**, **Gmail**, **Google Drive** (lift/progress archives), **Google Calendar** (PT session sync, Meet) | **Replace** with direct API calls + founder-owned keys/OAuth |
| AI gateway (`ai.gateway.lovable.dev`) | Fallback/override path in 9 files; defaults already on `OPENAI_API_KEY` | **Replace** or prove unused, then remove |
| `@lovable.dev/vite-tanstack-config` | Build config (see §2) | **Keep** |
| `lovable.app` / `lovableproject.com` allowlists (security-headers, plans return-URL check, sms link regex, SW preview guard, preview auth storage) | Allow Lovable editor/preview | Keep during overlap; remove after Gate 4 (optional) |

## 6. Database → Lovable host coupling (critical)

- **35 distinct hook endpoints** are called by the database (pg_cron + queue triggers via `pg_net`) at **`https://project--5f1f340c-…lovable.app/api/public/hooks/…`**, with `x-hook-secret` from Vault. Only one migration (`20271213100100`) targets `jfeffect.com`.
- After a hosting cutover these still run on **Lovable's deployment** of the app, not ours. Same database, so no data split, but: (a) jobs break the moment Lovable stops serving that host; (b) jobs run whatever build Lovable last published.
- **Required:** repoint every job/function to `jfeffect.com` (one migration) right after hosting cutover, inside Gate 2's runbook.

## 7. DNS, TLS, domain (read-only; via the repo's `site-health` workflow log, run 48239932583)

- Nameservers: **Google Cloud DNS** (`ns-cloud-a1..a4.googledomains.com`), not Cloudflare.
- Apex and `www` → `185.158.133.1` (Lovable). Cert: Google Trust Services WE1, valid to 2027-02-25.
- **Domain registration expires 2027-01-14 (36 days).** Confirm auto-renew before any DNS work.
- MX / SPF / DKIM / DMARC / `_lovable` / `_cf-custom-hostname` records: **not captured** (DNS lookups are blocked from this sandbox). Must be exported from the DNS provider before any change.
- Implication: a Workers Custom Domain needs the zone on Cloudflare. Plan = add `jfeffect.com` as a Cloudflare zone (Free plan is enough), recreate every record, then switch nameservers. Whether Lovable's SaaS custom hostname must be removed first (Error 1014/1001 risk) is **unverified**; to be tested on a staging hostname before Gate 2.

## 8. PWA, stale clients, Capacitor

- SW (`sw.js`, Workbox `generateSW`) never answers navigations and never caches JS/CSS/HTML; only icons. `skipWaiting` + `clientsClaim`. Live headers: `sw.js` and `manifest.json` `no-cache`; `/assets/*` `immutable`. Manifest is `/manifest.json` (no `.webmanifest`; correct for this app).
- Missing chunks after a deploy recover by one reload (`chunk-recovery.ts`, `app-freshness.ts`). **Hosting swap risk to stale clients: low.**
- Supabase client uses the default storage key `sb-ojrsinmwkqfuukfmtryx-auth-token`. **A new Supabase project signs everyone out** (Lovable docs confirm: password hashes carry over, sessions don't). Offline workout queue (`workout-offline-queue.ts`, IndexedDB) must be tested to replay after re-login against the new project.

## 9. Stripe and duplicate writes

- Webhook `POST /api/public/stripe-webhook` on `jfeffect.com` (live returns 401 without signature: route reachable). Raw-body HMAC verification, `processed_stripe_events` dedupe with stale-claim reclaim. Idempotent.
- Hosting swap: same URL, same secret, same DB → no Stripe change needed if the new Worker gets `STRIPE_WEBHOOK_SECRET`.
- Backend swap: duplicates are prevented only if exactly one backend has pg_cron/triggers enabled. Rehearsal staging must have `pg_cron` and outbound `pg_net` hooks disabled.
- Stripe dashboard endpoint URL not verified (Stripe connector not authorized in this session).

## 10. Traffic (Lovable analytics, 2026-11-09 → 12-09)

3,111 visitors, 13,913 page views, 96% Canada, 77% mobile. Plus ~30 HTTP cron jobs (several every minute). Estimated Worker requests well under 10 M/month.

## 11. Cost model (monthly, USD unless noted; ranges until usage numbers come in)

| Item | Phase 1 only (keep Lovable Cloud) | After Phase 2 (own Supabase) |
|---|---|---|
| Cloudflare Workers Paid | $5 | $5 |
| Cloudflare DNS zone (Free) | $0 | $0 |
| GitHub Actions build/deploy (public repo) | $0 | $0 |
| Supabase Pro + compute | (still Lovable) | $25 + $0–25 compute; disk/storage/egress overage **unknown until sizes are read** |
| PITR (optional) | — | ~$100+ (price not verified) |
| Email (auth + transactional) | Lovable | Resend free tier or ~$20 |
| SMS, Google APIs, OpenAI, Mux, ElevenLabs | already usage-billed to founder's accounts or via connectors; unchanged | same, billed directly |
| Lovable plan during 14–30 day overlap | current plan (amount unknown to me) | current plan |

Vercel Pro ($20/user + usage) and Railway were considered: both would need the Nitro preset changed and re-verified, with no benefit over Cloudflare for a build that already targets Workers. Fallback trigger: if the Worker exceeds 64 MiB or a hook needs >5 min CPU, move to a Node host (Railway/Fly) with `node-server` preset.

## 12. Risks

1. Service-role key / `LOVABLE_API_KEY` may not be retrievable → Phase 1 can't run alone.
2. Domain expiry 2027-01-14.
3. Worker size headroom ~15 MB.
4. 35 DB→Lovable-host hooks.
5. Auth emails depend on Lovable Email until Phase 2.
6. Everyone signs out on backend switch.
7. Build memory ~12 GB; any CI runner change below 16 GB breaks deploys.

## 13. Approval log

| Date | Gate | Decision |
|---|---|---|
| — | Gate 1 | pending |

## 14. Deferred optional improvements (not part of migration)

- Cut build memory (split SSR chunk, silence `inputValidator` deprecations, profile).
- Replace `@lovable.dev/vite-tanstack-config` with an explicit Vite config.
- Remove Lovable preview/editor allowlists after Gate 4.
- Supabase custom domain (e.g. `api.jfeffect.com`) on the new project to avoid future backend-URL lock-in.
- Bump GitHub Actions off Node 20 actions.
- Reconsider the repo being public (not a migration blocker).
