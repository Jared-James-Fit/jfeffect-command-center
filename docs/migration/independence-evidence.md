# Evidence: JF Effect runs without Lovable

Status as of 2026-12-11 (evening). Each line names the check that proves it. "Open" items are what still ties JF Effect to Lovable and what removes them.

## Build

- **No Lovable packages.** `package.json`, `bun.lock` and `package-lock.json` contain no `@lovable.dev` entry, and `node_modules` holds none after install. `src/test/lovable-independence.test.ts` fails if one comes back.
- **Own Vite configuration.** `vite.config.ts` replaces `@lovable.dev/vite-tanstack-config` (since #1682). The production build output was compared with the Lovable-config build: identical apart from a build timestamp.
- **Builds on GitHub's runners.** The "Build production web app" check and `deploy-cloudflare.yml` run `bun install --frozen-lockfile` and the build on `ubuntu-latest`, with no Lovable token or service.

## Deploy

- **Hosting: Cloudflare Workers** `jfeffect` (routes `jfeffect.com/*`, `www.jfeffect.com/*`) and `jfeffect-staging` (behind Cloudflare Access). Every merge to `main` deploys through `deploy-cloudflare.yml`, then health-checks the live revision.
- **Rollback:** Worker version rollback, rehearsed at 35 s (`docs/runbooks/deploy-and-rollback.md`).
- **DNS:** the `jfeffect.com` zone is on Cloudflare (nameservers `sky`/`tosana.ns.cloudflare.com`). The site's A records are proxied to the Worker; Lovable no longer serves any hostname of the app.
- **Database migrations:** `db-migrate.yml` with `scripts/release/migrate.sh`, recorded in `drizzle.__drizzle_migrations` (54 rows). `0052` was applied this way on the new database on 2026-12-11.

## Operate

- **Database, sign-in, files and live updates:** the own Supabase project `bxenedkkfefgfbenioei` (Pro, ca-central-1) since 2026-12-11 19:07 UTC. The browser bundle names only that project.
- **No Lovable references in the live database:** the nightly audit in `db-backup.yml` counts Lovable hosts in scheduled jobs, database functions, Vault secrets, triggers and the auth settings. First run (PR #1686): 0 in every place, "NO LOVABLE REFERENCES".
- **Email:** Resend, from `support@jfeffect.com` on the Resend-verified apex domain. Sign-in emails go through the new project's send-email hook to `https://jfeffect.com/api/public/hooks/auth-email`; app emails go through the pgmq queue, processed by the Worker, sending only through Resend.
- **AI:** OpenAI, with the app's own key. No call uses Lovable's AI gateway.
- **Texts:** Twilio, with the app's own account.
- **Payments:** Stripe's live webhook points at `https://jfeffect.com/api/public/stripe-webhook`, verifies signatures (an unsigned request gets 401), and ignores events it has already applied.

## Back up and restore

- **Files:** `storage-backup.yml` mirrors every Storage file to R2 `jfeffect-backups` nightly and checks each copy by MD5. The 22 clips that lived only in Google Drive are in R2 too, MD5-matched.
- **Database:** `db-backup.yml` dumps the own project nightly (07:41 UTC) to `jfeffect-backups/backups/db/<date>/`, reads it back and checks SHA-256 and `pg_restore -l`. PR dry run: 40.9 MB, 433 tables with rows, 173,951 rows, 57 logins, 1,489 file records.
- **Restore proven without Lovable:** the 2026-12-11 cutover rebuilt production entirely from copies in R2 while Lovable's database was down:
  - restore from the export: 990 s, 649/649 tables matching (173,463 rows);
  - files from the R2 mirror: 1,483/1,483 files, 12.44 GB, read back, 0 failed, 795 s.

## Open (what still ties JF Effect to Lovable)

| Item | What removes it | Who |
|---|---|---|
| Google Calendar connector fallback (`src/lib/google-cal.server.ts`, needs `LOVABLE_API_KEY`) | Owner signs in with Google under Admin → Calendar → Booking; then Claude deletes the fallback | Jared, then Claude |
| `LOVABLE_*` secrets on the `jfeffect` Worker | Delete after the recovery period | Jared |
| DNS: `notify` NS delegation to Lovable, `_lovable*` TXT, DMARC `rua` at `lovable.dev` | Disconnect `notify.jfeffect.com` in Lovable, then Claude removes the records | Jared, then Claude |
| Old Lovable database (down since about 18:00 UTC 2026-12-11; not frozen, holds rows from 2026-12-10 23:43 UTC to the outage) | When it answers: freeze it (approval needed), merge the missing rows (approval needed) | Jared decides |
| Restore drill from the nightly backup into a throwaway project | Run during the recovery period (a throwaway project bills by the hour: approval needed) | Claude |
| Lovable GitHub access and subscription | Revoke and cancel after the recovery period and the drill | Jared |

The ordered founder steps are in `docs/migration/founder-checklist.md`.
