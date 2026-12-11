# JF Effect production release

JF Effect Command's production database uses Lovable Cloud's managed Supabase backend and the managed Drizzle migration runner. The GitHub repository supplies the application source. The Lovable editor preview and the version served by jfeffect.com are separate deployments. GitHub's build and site-health workflows verify code or availability independently of either deployment. [Lovable database migrations](https://docs.lovable.dev/features/database#how-migrations-run) · [Lovable publishing](https://docs.lovable.dev/features/publish) · [JF Effect Command](https://lovable.dev/projects/5f1f340c-5afa-4262-90c8-1f9406568c6c)

## Select and validate a candidate

1. Review open PRs, the latest Lovable edits and drafts, GitHub main, and the published deployment. Record the full candidate commit, the audit window, the production deployment ID, and which features will ship. Resolve competing changes before publishing. Include only finished, compatible work with passing relevant checks.
2. Run **Production release preflight** on GitHub main with the full commit at the start of the review window. It inventories migration files, Edge Functions, and application server routes. The Actions run uses repository read access and does not need production secrets. Its report leaves live migration status unknown. Run the same script locally with a read-only export of the live ledger for an exact queue comparison.
3. For each changed migration, check scope, dependencies, existing data compatibility, lock duration, role grants, and a feature-specific query or fixture. Apply SQL in a disposable PostgreSQL fixture or approved staging database first. Exercise the denied cases as well as permitted client and staff cases. For a changed edge function, record the deployed function and revision from Lovable's **Database → Manage → Edge functions** before assuming a web deploy updates it.
4. Freeze the candidate. Check that GitHub main, Lovable's synced editor revision, and the successful checks refer to the chosen source. If main changes, re-run the inventory and reconcile the new changes before publishing.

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

Repeat `--expect-pending <journal-tag>` in application order when a managed migration run should include specific journal entries. The default approved queue is empty. The script reports exact SQL hashes, pending entries, older skipped entries, unmatched history, and legacy files that need a live-catalog check. An exact hash match on a recorded Drizzle entry is evidence the SQL ran. For a legacy file without a mirror, verify the actual live definitions and record the result. An old ledger discrepancy is an investigation item. Keep the original history intact. Report any current candidate hash mismatch or unexpected queue before proceeding. A live ledger ahead of the candidate stops preflight until the managed migration files and journal have synchronized. After the run, repeat `--expect-recorded-source supabase/migrations/<file>.sql` for each source file the operation was approved to apply. This fails if the live ledger matches a generated file that differs from the approved source.

## Apply through Lovable

Use the managed, migration-recording operation. Earlier JF Effect releases used Lovable's `lov_database--migration` with the exact reviewed SQL. That operation wrote the change and the matching Drizzle ledger entry. A project owner can make the operation available or approve one consolidated Lovable project-chat request when the connector does not expose it. Get approval for that paid request before sending it, and keep web publication out of the chat request. [Lovable database migration history](https://docs.lovable.dev/features/database#how-lovable-changes-your-database-structure) · [Prior JF Effect migration verification](release-maintenance-2026-12-03.md)

The operator should:

- Re-read the live ledger immediately before submitting. Lovable can apply **all** journal entries newer than its latest applied timestamp in the same run. Approve the entire queue and the exact SQL for new migrations. Where the recorded runner can apply queued Git migrations, generate custom Drizzle entries with its normal tooling and place the exact reviewed SQL in those files before running preflight. If submitting SQL text, compare the operation preview with the reviewed file and stop on discrepancies. Keep source-order dependencies and keep the platform-managed transaction.
- Use catalog or fixture queries to validate existing tables, indexes, roles and policies without changing production rows. Put a protected scheduler or secret-driven change through the platform's authorized operation for that capability. Never fetch secret values as part of migration verification.
- Record the managed operation outcome, then independently verify new ledger rows, SQL hashes, expected functions and policies, and preserved historical counts or definitions. When a run times out, read back the ledger and schema before making another submission.
- Keep the migration SQL, its generated Drizzle entry, and generated types in GitHub. The SQL editor and the general query API do not record supported migrations for this project. Do not use them for schema writes or edit either ledger to mark a task complete. Do not bulk-replay the historical Supabase directory.

The current Cloud computer has no approved production migration binding. A public Supabase URL or publishable key cannot run migrations. The historic `LOVABLE_DB_MIGRATION_URL` setting in Drizzle is not evidence of an available connection. If the owner later verifies independent production database access is supported, any runner should use a protected GitHub production environment with required reviewers, a separate scoped credential bound to that environment, serialized runs, a checked-in ordered manifest with content hashes, an isolated dry run, and atomic recording through the database's canonical migration tool. Keep that runner disabled until the owner verifies the connection and ledger behavior.

## Publish and verify

1. After verifying the database and the successful build for the exact revision, use Lovable's existing **Publish → Publish changes** dialog or its supported explicit deployment action. The dialog does not spend AI build credits. The project chat does. Preserve the domain and existing publish audience. Record the deployment ID and result. [Lovable publishing charges](https://docs.lovable.dev/features/publish#does-publishing-cost-credits)
2. Check the public production URL from a clean browser or HTTP client. On builds with release identification, check the `jf-release-source` HTML meta value against `sourceFingerprint` in the release inventory. The existing **Site health (jfeffect.com)** workflow performs this comparison and records the operator’s backend and smoke checks. The fingerprint covers the build's app sources, public assets, dependency lockfile and build configuration. The generated route tree and environment values are excluded. It establishes source identity. It cannot attest to production data or settings.
3. Check the intended routes on jfeffect.com with an authorized test account. Verify the feature and an existing critical flow, plus any affected iOS, Android or installed PWA behavior. Link the deployment and retain the observed checks. Record authenticated paths as pending if the available test fixtures or devices cannot exercise them.
4. For a failed web release, return to the last verified build using the deployment controls. Validate that build against the current schema before switching. Leave schema and data in place unless a separately reviewed forward migration is needed.

Status terms for the release record:

| Status | Evidence |
| --- | --- |
| Implemented | Commit and relevant test results |
| Merged | Main contains the reviewed commit or merge result |
| Migrated | Managed ledger and expected live definitions verified |
| Deployed | Deployment completed for the candidate |
| Verified live | Production serves the candidate fingerprint or provider-attributed revision and the feature passed its live checks |
