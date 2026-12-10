# Deploy, cutover and rollback (Cloudflare Workers)

How jfeffect.com is built, deployed, moved off Lovable hosting, and rolled back.
Status of each step: docs/migration-ledger.md.

## Everyday deploys (after setup)

| What | How |
|---|---|
| Verify locally | `npx vitest run src/test/deploy-prepare-wrangler.test.ts` then `npm run build` (needs ~12 GB RAM) |
| Preview a PR | open a PR: `Deploy to Cloudflare` uploads a preview version of `jfeffect-staging` (alias `pr-<number>`) |
| Deploy production | merge to `main` (needs repo variable `CF_PRODUCTION_ENABLED=true`) |
| Deploy by hand | Actions → Deploy to Cloudflare → Run workflow → target |
| Roll back | Actions → Deploy to Cloudflare → Run workflow → target `production`, rollback ✓ (runs `wrangler rollback --name jfeffect`) |
| Roll back from a laptop | `npx wrangler@4 rollback --name jfeffect` |

**Rollback restores the target version's secrets too.** A Worker version is a snapshot of code *and* secrets, and every later `wrangler deploy` copies the secrets of the version then live. So any secret added after the version you roll back to disappears, and stays gone through later deploys. Seen 2026-12-10: `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` were added at 13:58 UTC (version `ee136fc4`); the pin to `ed37e6fd` that morning dropped them, so the backup kept answering `not_configured`. After any rollback: run Secret transfer → verify (target `apex`) and re-add every secret missing from its list with `npx wrangler secret put NAME --name jfeffect`.

Builds run on GitHub (16 GB runner). Cloudflare's own builders (8 GB) can't build this app.

## One-time setup (the full ordered sequence is in docs/migration-ledger.md §16)

1. **Cloudflare account** → Workers & Pages → subscribe to **Workers Paid** (US$5/month). Send Claude the **Account ID** (right sidebar; not a secret): it goes into `CLOUDFLARE_ACCOUNT_ID` in `src/lib/secret-transfer.ts`, the only account the copy tool may write to.
2. **Create both Workers in the dashboard** (Workers & Pages → Create → Start with Hello World), named exactly `jfeffect-staging` and `jfeffect`. On `jfeffect`: Settings → Domains & Routes → turn **off** workers.dev and Preview URLs. On `jfeffect-staging`: workers.dev → **Enable Cloudflare Access** (your email only). Secrets set on a Worker stay when later deploys replace its code.
3. **Copy the secrets server to server** (after the release that ships the hook is published): Actions → "Copy secrets to Cloudflare (one-off)" → Run workflow → `copy`. Lovable's server reads its own secrets and writes them to both Workers with the repository's `CLOUDFLARE_API_TOKEN`; the hook answers only that workflow, hand-started on main (GitHub OIDC). The log shows names and counts only. After staging is deployed: run it again with `verify` (keyed fingerprints compared inside the job; prints VERIFIED or the names that differ). Fallback only: `npx wrangler@4 secret bulk .env.cloudflare --name <worker>` from `deploy/cloudflare/secrets.env.example`.
4. **GitHub** → repo Settings → Secrets and variables → Actions: secret `CLOUDFLARE_API_TOKEN` (a separate deploy token: Edit Cloudflare Workers template), variable `CLOUDFLARE_ACCOUNT_ID`, variable `CF_STAGING_URL` (the `jfeffect-staging` workers.dev URL until jfeffect.com DNS is on Cloudflare, then `https://staging.jfeffect.com`), secrets `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` (an Access service token, for the health check). The token only gets through if the staging Access application has its own policy for it: Zero Trust → Access → Applications → the staging app → Policies → Add a policy → Action **Service Auth** → Include **Service Token** = that token. Keep the existing Allow policy for people; an Allow policy (e.g. "Cloudflare account members") does not admit a service token.
5. Once staging is behind Access: variable `CF_STAGING_ENABLED=true` (also turns on PR previews), then Actions → Deploy to Cloudflare → Run workflow → `staging` (the workflow file must be on `main`). Then run the secret-transfer workflow with `verify`.
6. Variable `CF_PRODUCTION_ENABLED=true`, run the workflow with `production`. Safe before cutover: `jfeffect` has no workers.dev and no domain; `CF_ATTACH_ROUTES=true` adds zone routes, which still do nothing until the DNS record is proxied (step B).
7. Test on staging with test logins only (reserved test domains, e.g. `@example.com`). **Staging talks to the live database in Phase 1**: no real client accounts, no live Stripe checkouts. Every non-jfeffect.com host sends `X-Robots-Tag: noindex, nofollow`.

## Cutover, step A: DNS to Cloudflare (no change for users)

Today: registrar **Squarespace Domains**, DNS on Google Cloud DNS (`ns-cloud-a1..a4.googledomains.com`). Registration expires **2027-01-14**: turn on auto-renew in Squarespace first.

1. Cloudflare → Add a domain → `jfeffect.com` → Free plan. Delete whatever the import guessed and create exactly these (captured 2026-12-09 from the authoritative servers):

   | Name | Type | Value | Proxy |
   |---|---|---|---|
   | `jfeffect.com` | A | `185.158.133.1` | **DNS only** |
   | `www` | A | `185.158.133.1` | **DNS only** |
   | `jfeffect.com` | MX 10 | `mx1.improvmx.com` | — |
   | `jfeffect.com` | MX 20 | `mx2.improvmx.com` | — |
   | `jfeffect.com` | TXT | `v=spf1 include:spf.improvmx.com ~all` | — |
   | `_dmarc` | TXT | `v=DMARC1; p=none; pct=100; rua=mailto:dmarcreports@lovable.dev` | — |
   | `_lovable` | TXT | `lovable_verify=b7985c6a36c399bcb4893076e6f9d8d6e75a9c1d737b18e880d3034f44b54085` | — |
   | `_lovable.www` | TXT | `lovable_verify=10e25cde3c75003ddce5ef250bf065d66188f31ffce7f4e07063fdc1a99d160f` | — |
   | `_lovable-email` | TXT | `lovable_email_verify=f7689e3a2be2f7be00b01b394788f9f5cdd5e4f558cdca737244bed6f3cda34c` | — |
   | `resend._domainkey` | TXT | `p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC3wE03rF399WkNnjS03XulUaS139+Qe9WlGwU5Qsu627vsos376fCyE70jRr/Xp6AfT8ioGDqezGsH0izSu0c/u/T6yV7YzoWtOQLW1WYRMYMYm2irFhA2Z4JF9zQjgXLFlAtTuMS+Rks71mF/E3w1w0dHNthG1Lo2m1p1ONSS5QIDAQAB` | — |
   | `send` | CNAME | `send.forge.rmta.net` | **DNS only** |
   | `rsend` | CNAME | `rsend.forge.rmta.net` | **DNS only** |
   | `notify` | NS | `ns3.lovable.cloud` | — |
   | `notify` | NS | `ns4.lovable.cloud` | — |

   `notify` is Lovable Email's sending domain (auth emails). Its NS delegation must be copied or password-reset emails stop.
2. Compare against Squarespace's own DNS page (Domains → jfeffect.com → DNS) in case a record exists that the capture didn't probe. Add anything missing.
3. Squarespace → Domains → jfeffect.com → DNS → Nameservers → **Use custom nameservers** → the two Cloudflare gives you.
4. Wait until `dig NS jfeffect.com` shows only Cloudflare on several resolvers (up to 48 h). Both providers serve the same records meanwhile, so nothing changes for users.
5. Cloudflare → SSL/TLS: mode **Full (strict)**; Edge Certificates → HSTS on (max-age 1 year, include subdomains), matching what's served today.

Rollback of step A: set Squarespace nameservers back to the Google ones (Google's zone is untouched).

## Cutover, step B: point jfeffect.com at the Worker (the real switch)

Before: staging verified in a browser (sign in, workout, message, video) and by `verify`; secrets in `jfeffect`; migration `0048_hooks_follow_site_domain` applied (database hooks call jfeffect.com, so they follow automatically); Stripe webhook endpoint confirmed as `https://jfeffect.com/api/public/stripe-webhook`; production Worker on the current `main` with routes `jfeffect.com/*` and `www.jfeffect.com/*` (`CF_ATTACH_ROUTES=true`).

**What the `www` rehearsals proved (2026-12-10, ledger §16):** while Lovable's project has a domain, Cloudflare hands that hostname to Lovable's Cloudflare-for-SaaS custom hostname even when our record is proxied and our Worker route matches. So proxying alone changes nothing for users (safe), and **removing the domain from the Lovable project is the switch**. No record is ever deleted (no negative-cache gap).

0. SSL/TLS → Edge Certificates: Universal certificate **Active**. **Same code on both hosts, so the switch changes hosting only:** the `jfeffect` Worker's deployed commit and the build Lovable serves must carry identical app code. Lovable builds stamp no commit, so check by bundle content (ledger §16 method) and `git diff --name-only <lovable commit> <worker commit> -- src public index.html vite.config.ts package.json bun.lock` must print nothing. From here until step 3 is done, merge nothing that changes app code, and don't publish in Lovable.
0b. **Pin the Worker to Lovable's code and freeze deploys (2026-12-11 plan):** Actions → Deploy to Cloudflare → `production`, rollback ticked, `version_id` = `ed37e6fd-5017-4417-b0f6-212b55aad683` (built from `d9de868`, the app code Lovable serves; migration `0050` is applied and is additive: a new function and five alias rows, nothing the old code reads differently from Lovable's live build). The log ends with `deployments status` showing that version at 100%. Then GitHub variable `CF_PRODUCTION_ENABLED=false`: merges to `main` can no longer redeploy production, while rollback still works. Every Cutover check below runs with `expect_sha` = `d9de868ce1965ca4e7df1ebcadb47e0c2c0577b2`.
1. **Proxy both records (no user change):** DNS → `www` A → Proxied → Save; same for `jfeffect.com` A. Check: Actions → **Cutover check** → `proxied` (both records proxied, both hosts still Lovable).
2. **Canary, `www`:** Lovable → Project settings → Domains → remove `www.jfeffect.com` only. Check: Actions → **Cutover check** → `www` (www served by the Worker with the deployed commit, `/sw.js`, `/push-sw.js`, `/manifest.json` no-cache, HSTS, indexable, `/auth` (sign-in) 200; apex still Lovable), then Actions → **Copy secrets to Cloudflare (one-off)** → `verify`, target `www` (keyed fingerprints of the production Worker equal Lovable's: VERIFIED), then sign in on `https://www.jfeffect.com` in a browser.
3. **The switch:** remove `jfeffect.com` in Lovable the same way. Check: Actions → **Cutover check** → `apex` (both hosts on the Worker), then the secret `verify` with target `apex`.
4. **Release `main`:** GitHub variables `CF_PRODUCTION_URL=https://jfeffect.com` and `CF_PRODUCTION_ENABLED=true`, then Actions → Deploy to Cloudflare → `production` (health check runs against jfeffect.com). Changes from here are normal releases.
5. Verify by hand: sign in, password reset email arrives and its link opens jfeffect.com, open a workout, send a message, upload a set video, Stripe → Webhooks → recent deliveries 200, cron jobs: `select status, count(*) from cron.job_run_details where start_time > now() - interval '15 min' group by 1`.

**Rollback of step B (plan decided 2026-12-10):** three layers, in this order.
1. **Bad release (anything the app does wrong):** Actions → Deploy to Cloudflare → `production`, rollback ticked (optionally a `version_id`; works whether or not `CF_PRODUCTION_ENABLED` is on). Measured 35 s dispatch-to-done (run 48440220713). Lovable plays no part.
2. **`www` canary before the apex:** step 2 moves only `www`. If it misbehaves, stop: re-add `www` in Lovable (layer 3, for `www` only) while the apex is still served by Lovable and untouched.
3. **Last resort, slow (Worker or route broken outright):** DNS → each A record → DNS only → Save → **Confirm Change** (shown because the record points to a service provider; nothing applies until you confirm). Then re-add the domain in the Lovable project and wait for it to verify and issue a certificate. Lovable's time for that is not measured; expect minutes to hours.

**No pass-through fallback to Lovable.** Considered and rejected: there is no Lovable address that serves the app to a proxy. `jfeffect-command-center.lovable.app` redirects to the primary domain (301 → `https://jfeffect.com/`) while the domain is attached, and `project--5f1f340c-5afa-4262-90c8-1f9406568c6c.lovable.app` answers browsers `403 Forbidden` (text/plain, noindex) on `/`, `/sw.js`, `/favicon.ico` and `/login` (founder's browser check, 2026-12-10).
