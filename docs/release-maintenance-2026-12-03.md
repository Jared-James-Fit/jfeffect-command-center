# Production release maintenance — 2026-12-03

Source revision: `455d293506ab8c3319192115480b73df0fe8e933`.
Read-only prerequisite checks and post-application verification were performed against the project's live database on 2026-12-03 UTC.

## Outcome

| Existing versioned SQL | Result |
| --- | --- |
| `supabase/migrations/20271210100000_external_activity_recovery.sql` (PR #1470) | Applied byte-for-byte using `lov_database--migration`, recorded as `drizzle/migrations/0018_external_activity_recovery.sql`; live schema and ledger verified. |
| `supabase/migrations/20271210103000_calls_and_meetings.sql` (PR #1472) | Pending; not submitted because the file contains explicit transaction-control statements prohibited by the supported tool's input contract. |
| `supabase/migrations/20270216110000_program_ai_block_metadata.sql` (PR #1427) | Already installed: both live function bodies match the file exactly. Not replayed and no historical ledger entry manufactured. |

No unmerged Stripe billing PR #1468 was applied. No feature code, customer rows, roles or historical ledger records were manually changed. No bulk migration replay, database reset, branch change, publish, application build or redundant test run was performed.

## External activity migration

### Prerequisites checked before application

- `clients` and `pain_reports` exist; referenced columns and UUID identities are present.
- `pain_reports` already has `site`, `score`, `timing` and `symptom`.
- `pain_reports_source_check` restricts sources to review/check-in; `pain_reports_check` is the expected feedback/check-in XOR. Both named constraints exist exactly where the SQL expects them.
- All 19 existing pain-report rows satisfy the replacement parent rule with the new nullable parent columns left null; zero incompatible rows were found.
- Required helpers exist: `has_role(uuid, app_role)`, `coached_client_ids()`, `linked_client_id()`, `instant_to_local(timestamptz, text)` and `local_to_instant(timestamp, text)`.
- `external_activities`, its recording function and the two new pain-report columns were absent. The migration performs no top-level customer-row writes; deletes and updates in its function body are future user actions, not migration-time operations.

### Exact SQL and supported recording

The original SQL and the tool-created Drizzle migration compare byte-identically (`cmp` succeeds). Both SHA-256 hashes are:

```text
de30c950f7f2de9b6d86f8923f86ebe9cbed9dbe2eb4965aae31aa313924c09a
```

The tool reported successful application against the project's database and generated the migration, its snapshot, journal append and matching schema types. The automatically generated types diff contains only external activities, its function, and the pain-report columns/relationship (78 added lines). An unrelated cosmetic tool change to `drizzle.config.ts` was put back; no configuration change remains.

### Resulting schema and access verification

- `external_activities` exists and RLS is enabled.
- Its sole SELECT policy is `Read permitted external activities`, retaining athlete/assigned-coach/admin/linked-login access and excluding deleted entries.
- `authenticated` has SELECT only, with no direct INSERT, UPDATE or DELETE; `anon` has none of those four privileges; `service_role` has all four.
- `log_external_activity_or_symptom(uuid, jsonb)` exists, is executable by authenticated users and is not executable by anon. Its body verifies that the calling login owns the client before writing.
- `pain_reports.activity_id` and `standalone_id` exist.
- `pain_reports_activity_owner` and `pain_reports_source_parent` are validated. The two old source-parent constraints were replaced as specified by the checked-in SQL.
- All three expected indexes exist: `external_activities_client_day`, `pain_reports_external_place` and `pain_reports_activity_lookup`.
- The three existing pain-report read policies remain; the existing coaching-session read policy remains.
- Before/after row counts: pain reports **19 → 19**, coaching sessions **3 → 3**, PT sessions **276 → 276**, native form submissions **54 → 54**. The new activity table contains **0** rows. No recording RPC was invoked during maintenance.

## Migration ledger verification

- Drizzle ledger: **19 → 20** records, exactly one new record (`id = 20`, `created_at = 1796335593659`), with the exact SQL SHA-256 above.
- The local journal appended only index **18**, tag `0018_external_activity_recovery`, timestamp `1796335593659`.
- The earlier Drizzle records, through `created_at = 1795627758369`, retain the same aggregate fingerprint before and after: `df0785c04a23ce427f47313eab14d675`.
- The legacy versioned ledger remains **424** records, with unchanged fingerprint `f8929dc232a283bfc071933b3baa9497` (version, name and statement hashes). The three inspected filenames have no matching version rows there; actual installed function definitions, not filename assumptions, decided whether metadata needed replay.
- The supported history inspection still describes a pre-existing unmatched applied timestamp `1790442574536` and unlisted historical Drizzle SQL files. No unique historical revision matches every applied record. These findings were not repaired, re-numbered, falsified or used to replay old migrations. They did not prevent this supported additive application; the new live objects and single new ledger record were independently checked.

## Calls & Meetings prerequisites and blocker

The requested SQL's existing relations are present: `clients`, `coaches`, `nf_forms`, `nf_submissions`, `messenger_checkins`, `coaching_sessions`, `pt_sessions` and `pt_session_gcal_deletes`. Required referenced columns are present, including native-form `allow_updates` and `answers_updated_at`, coaching-session `prep_refreshed_at`, timestamps/statuses, and PT-session Google event/calendar fields. The access/touch helpers exist with the required signatures. `pg_cron`, `pg_net` and `supabase_vault` are installed. Existing meeting records have none of the added deck/purpose/suggestion fields, so their new nullable checks/FK do not require a data backfill. Existing host columns are absent too.

The three new relations (`meeting_suggestions`, `coaching_session_forms`, `coach_meeting_settings`), the requested meeting/host/account columns and `meeting-suggestions-tick` remain absent after external-activity application. No safe necessary prerequisite migration was found missing among the verified dependencies; none was applied speculatively.

**Execution blocker:** the file has `BEGIN;` at line 28 and `COMMIT;` at line 481. `lov_database--migration.query` explicitly requires complete SQL **without** transaction-control statements because it manages the transaction. The project workflow also requires checked-in SQL to be submitted byte-for-byte. Stripping the wrapper would violate exact-file execution; submitting it unchanged would violate the tool's contract and risks ending the tool-managed transaction before its ledger write. No documented supported exact-file execution alternative was found. The file was left unchanged and not submitted.

Resolution requires a supported migration path that accepts this exact versioned file while recording it atomically, or an explicitly authorized, versioned adjustment to the transaction wrapper; neither was invented or performed here. Once that is resolved, recheck the current schema and configured hook prerequisite, apply only this migration, and verify its new relations, columns, triggers, grants/RLS, job and ledger entry. Hook-secret contents were not retrieved; a read involving secret metadata was refused and not retried.

## Block-metadata verification

Every relation referenced by the metadata migration exists, as does `program_intel_can_coach(uuid, uuid)`. The live `program_ai_apply` body MD5 is `5856853a70a2c42b0554b83981717436`; the live `program_ai_restore` body MD5 is `85864b9711fefe4a152313734ce85dd9`. Each matches the corresponding body between the file's dollar quotes, including whitespace. Apply includes `block_updates`; restore includes `block_updates` and `blocks_restored`.

Original file SHA-256:

```text
fcffc1c16942d50a5fa98767b26556ee77ba599ab6eef653570eca5730cf7124
```

There is no reason to overwrite those installed functions or insert a historical version merely because the legacy ledger's filename is absent.

## Validation scope

Validation was release-specific and read-only: catalog/constraint/privilege checks, data compatibility counts, exact SQL comparison and ledger fingerprints. No application flow or production recording was exercised, and no runtime feature completion is claimed. The release remains partial until Calls & Meetings is safely applied.