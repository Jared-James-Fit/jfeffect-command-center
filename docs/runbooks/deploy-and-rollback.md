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

Builds run on GitHub (16 GB runner). Cloudflare's own builders (8 GB) can't build this app.

## One-time setup (the full ordered sequence is in docs/migration-ledger.md §16)

1. **Cloudflare account** → Workers & Pages → subscribe to **Workers Paid** (US$5/month). Send Claude the **Account ID** (right sidebar; not a secret): it goes into `CLOUDFLARE_ACCOUNT_ID` in `src/lib/secret-transfer.ts`, the only account the copy tool may write to.
2. **Create both Workers in the dashboard** (Workers & Pages → Create → Start with Hello World), named exactly `jfeffect-staging` and `jfeffect`. On `jfeffect`: Settings → Domains & Routes → turn **off** workers.dev and Preview URLs. On `jfeffect-staging`: workers.dev → **Enable Cloudflare Access** (your email only). Secrets set on a Worker stay when later deploys replace its code.
3. **Copy the secrets server to server** (after the release that ships the hook is published): Actions → "Copy secrets to Cloudflare (one-off)" → Run workflow → `copy`. Lovable's server reads its own secrets and writes them to both Workers with the repository's `CLOUDFLARE_API_TOKEN`; the hook answers only that workflow, hand-started on main (GitHub OIDC). The log shows names and counts only. After staging is deployed: run it again with `verify` (keyed fingerprints compared inside the job; prints VERIFIED or the names that differ). Fallback only: `npx wrangler@4 secret bulk .env.cloudflare --name <worker>` from `deploy/cloudflare/secrets.env.example`.
4. **GitHub** → repo Settings → Secrets and variables → Actions: secret `CLOUDFLARE_API_TOKEN` (a separate deploy token: Edit Cloudflare Workers template), variable `CLOUDFLARE_ACCOUNT_ID`, variable `CF_STAGING_URL` (the `jfeffect-staging` workers.dev URL until jfeffect.com DNS is on Cloudflare, then `https://staging.jfeffect.com`), secrets `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` (an Access service token, for the health check).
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

Before: staging verified; secrets in `jfeffect`; migration `0048_hooks_follow_site_domain` applied (database hooks call jfeffect.com, so they follow automatically); Stripe webhook endpoint confirmed as `https://jfeffect.com/api/public/stripe-webhook`.

Why no Custom Domain: attaching one means deleting the A record first, and a resolver that asks during that gap caches "no address" for up to the SOA negative TTL (1800 s). The staging rehearsal (2026-12-09) showed negative caching in action. Here no record is ever deleted: the switch is the proxy toggle on the existing record, so every answer is either Lovable's IP or Cloudflare's.

**Rehearse on `www` first.** It is a real Lovable custom hostname (Cloudflare for SaaS), which is what decides whether our zone's route wins over Lovable once proxied; `staging` cannot show that. Run the probe while doing it.

0. SSL/TLS → Edge Certificates: Universal certificate **Active** (covers `jfeffect.com` and `*.jfeffect.com`).
1. GitHub variable `CF_ATTACH_ROUTES=true`, then Actions → Deploy to Cloudflare → `production`. The log shows `with routes jfeffect.com/*, www.jfeffect.com/*`. Check nothing changed: `curl -sI https://jfeffect.com/` still has `x-deployment-id: psr2…` (Lovable).
2. **The switch** (no deletes):
   1. DNS → `www` A record → Edit → Proxy status **Proxied** → Save. Check `https://www.jfeffect.com/`: no `x-deployment-id`, `jf-release-revision` = the deployed commit.
   2. Same for the `jfeffect.com` A record.
3. GitHub variable `CF_PRODUCTION_URL=https://jfeffect.com`; re-run the workflow once to get the health check.
4. Verify by hand: sign in, open a workout, send a message, upload a set video, Stripe → Webhooks → recent deliveries 200, cron jobs: `select status, count(*) from cron.job_run_details where start_time > now() - interval '15 min' group by 1`.
5. Leave the domain connected in Lovable until Phase 3: it is the rollback target.

**Rollback of step B:** DNS → each A record → Proxy status **DNS only** → Save → Cloudflare then shows a **Confirm Change** dialog (the record points to a service provider, Lovable's Cloudflare for SaaS) → **Confirm**. The change is not applied until you confirm (`www` rehearsal: Save 19:05:45, confirmed 19:05:52 ET). The authoritative answer flips back to `185.158.133.1` at once; resolvers holding Cloudflare's IPs (TTL 300 s) follow within 5 minutes, and both answers serve a working app meanwhile. The routes can stay (inert while DNS only).
