# JF Effect production release

Code ships from GitHub `main` to Cloudflare Workers (`.github/workflows/deploy-cloudflare.yml`, see `docs/runbooks/deploy-and-rollback.md`). Database migrations live in `drizzle/migrations` and are applied by our own runner, `scripts/release/migrate.sh`, through the **Database migrations** workflow (`.github/workflows/db-migrate.yml`). Neither step uses Lovable.

Until the backend cutover the production database is still Lovable Cloud's. Migrations there are applied as the exact merged file in one transaction through the read/write SQL tool, with the matching ledger row, only with the founder's approval (as done for `0051` and `0052`). After the cutover `NEW_SUPABASE_DB_URL` is production and `db-migrate.yml` is the only way schema changes reach it.

## Select and validate a candidate

1. Review open PRs, GitHub main, and the deployed Worker version. Record the full candidate commit, the audit window, the production deployment ID, and which features will ship. Resolve competing changes before publishing. Include only finished, compatible work with passing relevant checks.
2. Run **Production release preflight** on GitHub main with the full commit at the start of the review window. It inventories migration files, Edge Functions, and application server routes. The Actions run uses repository read access and does not need production secrets. Its report leaves live migration status unknown. Run the same script locally with a read-only export of the live ledger for an exact queue comparison.
3. For each changed migration, check scope, dependencies, existing data compatibility, lock duration, role grants, and a feature-specific query or fixture. Apply SQL in a disposable PostgreSQL fixture or approved staging database first. Exercise the denied cases as well as permitted client and staff cases. For a changed Supabase edge function, deploy and record it separately: a web deploy doesn't update it.
4. Freeze the candidate. Check that GitHub main and the successful checks refer to the chosen source. If main changes, re-run the inventory and reconcile the new changes before publishing.

Export the complete results of this read-only query as JSON with a top-level `rows` array. Save it outside the checkout. These records contain migration identifiers and hashes.

```sql
SELECT id, created_at::text, hash
FROM drizzle.__drizzle_migrations
ORDER BY created_at, id;
```

```sh
node scripts/release/preflight.mjs \
  --since "$AUDIT_START_SHA" \
  --commit "$CANDIDATE_SHA" \
  --ledger /path/to/live-drizzle-ledger.json
```

Repeat `--expect-pending <journal-tag>` in application order for the entries the run should include. The default approved queue is empty. The script reports exact SQL hashes, pending entries, older skipped entries, unmatched history, and legacy files that need a live-catalog check. An exact hash match on a recorded Drizzle entry is evidence the SQL ran. For a legacy file without a mirror, verify the actual live definitions and record the result. An old ledger discrepancy is an investigation item. Keep the original history intact. Report any current candidate hash mismatch or unexpected queue before proceeding. A live ledger ahead of the candidate stops preflight until the files and journal are synchronized. After the run, repeat `--expect-recorded-source supabase/migrations/<file>.sql` for each source file the operation was approved to apply. This fails if the live ledger matches a generated file that differs from the approved source.

## Apply with the migration runner

1. Merge the migration file and its journal entry to `main` (the deploy that follows must not depend on the new schema until step 3, or ship the schema first in its own PR).
2. Actions → **Database migrations** → Run workflow on `main`, `expect_pending` = the approved tags in order, `apply` unticked. The dry run prints the ledger size and the pending queue, and fails if the queue differs from what you approved, if any recorded hash drifted, or if an older entry was skipped.
3. Run it again with `apply` ticked. Every pending file and its ledger row (`hash` = sha256 of the file, `created_at` = the journal's `when`) go in one transaction; any error keeps nothing. The run ends with a second preflight that must report nothing pending.
4. Verify the expected tables, functions and policies with catalog queries. Never edit the ledger by hand to mark a migration done, and never bulk-replay `supabase/migrations`.

The `database` environment holds the job: add required reviewers to it in GitHub to make every apply wait for an approval click. Evidence: the runner's dry run on the rehearsal copy read 53 ledger rows and reported `0052_retire_drive_archive_jobs` pending, the copy having been exported before `0052`, and refused to continue because that queue wasn't the approved one (backend-move `migrations-check`, 2026-12-11).

## Publish and verify

1. Merging to `main` deploys production automatically once the database is ready. Record the Worker version ID from the deploy run.
2. Check the public production URL from a clean browser or HTTP client. On builds with release identification, check the `jf-release-source` HTML meta value against `sourceFingerprint` in the release inventory. The existing **Site health (jfeffect.com)** workflow performs this comparison and records the operator’s backend and smoke checks. The fingerprint covers the build's app sources, public assets, dependency lockfile and build configuration. The generated route tree and environment values are excluded. It establishes source identity. It cannot attest to production data or settings.
3. Check the intended routes on jfeffect.com with an authorized test account. Verify the feature and an existing critical flow, plus any affected iOS, Android or installed PWA behavior. Link the deployment and retain the observed checks. Record authenticated paths as pending if the available test fixtures or devices cannot exercise them.
4. For a failed web release, roll the Worker back (deploy workflow, `rollback` input, about 35 s). Validate that build against the current schema before switching. Leave schema and data in place unless a separately reviewed forward migration is needed.

Status terms for the release record:

| Status | Evidence |
| --- | --- |
| Implemented | Commit and relevant test results |
| Merged | Main contains the reviewed commit or merge result |
| Migrated | Ledger rows and expected live definitions verified |
| Deployed | Deployment completed for the candidate |
| Verified live | Production serves the candidate fingerprint or provider-attributed revision and the feature passed its live checks |
