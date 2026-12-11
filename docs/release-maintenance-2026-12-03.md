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

## Calls & Meetings synchronized retry — 2026-12-03 UTC

Source revision: `30eef9098d02579c4ff2b4cd2204a9d011b908bc` (PR #1483 merged). The local file was checked byte-for-byte against that revision and against the earlier file with only the two outer transaction statements removed. The earlier transaction-wrapper blocker above is resolved; no source edit was made in this retry.

Exact source: `supabase/migrations/20271210103000_calls_and_meetings.sql`, 25,256 bytes, SHA-256 `4f94c1891314c78c0fe54bb600331526908bd06d1f0fc8b7c5ebeee3c0a85386`.

The exact SQL was submitted once to `lov_database--migration` as `calls_and_meetings`. The tool refused with the exact result:

```text
Agent access to secrets is not allowed.
```

The submitted SQL includes the existing scheduled hook's lookup of `cron_hook_secret`. No secret value was fetched, no approval was requested, and no bypass or modified SQL was attempted. No successful migration was recorded or fabricated. The framework-migration lifecycle tool is not this database migration's completion ledger.

### Read-only verification after refusal

- All three requested new relations remain absent: `meeting_suggestions`, `coaching_session_forms`, `coach_meeting_settings`. Thus their grants and RLS policies were not installed.
- All 11 requested nullable columns remain absent across `coaching_sessions`, `pt_sessions` and `pt_session_gcal_deletes`.
- All seven new named triggers remain absent; `meeting-suggestions-tick` remains absent.
- Drizzle ledger remains **20** records, maximum id **20**, maximum timestamp **1796335593659**, with identical before/after fingerprint `ca3d7ab095be11ad4f377481cd51fa30` (id, hash, timestamp).
- Legacy ledger remains **424** records, with identical before/after whole-row fingerprint `2280c52f1a6625bfced5f0db90cea77a`.
- All **54** existing files under `drizzle/migrations` retain their exact bytes; no generated migration, snapshot or journal append exists. The source SQL retains its exact bytes too.
- Existing data was preserved, verified by counts and ordered whole-row MD5 fingerprints, not counts alone:

| Relation | Rows before → after | Unchanged content fingerprint |
| --- | --- | --- |
| `clients` | 30 → 30 | `9ac25921d6fea4f46fcf6cb639f9cb74` |
| `coaches` | 2 → 2 | `3e0c917f6002fe3ea9ab12675d9445f7` |
| `nf_forms` | 24 → 24 | `653533b1b81d138c2364f6587a8f8149` |
| `nf_submissions` | 54 → 54 | `a0e18c11c090b76c4c04cd504abbf056` |
| `messenger_checkins` | 174 → 174 | `c8738d97d9ee0bcf2ea26a9de7f8a553` |
| `coaching_sessions` | 3 → 3 | `1fcf6d589e529b9158753cc0ce676cf5` |
| `pt_sessions` | 276 → 276 | `a22bedfacd4e56765932ee5755a07603` |
| `pt_session_gcal_deletes` | 0 → 0 | Empty before and after |

Only this maintenance record and the roadmap were edited. No billing changes, historical migration replay, feature rebuild, redundant tests or publication occurred. Calls & Meetings remains unapplied pending a supported authorized path that accepts this exact SQL and records it atomically without violating the secret-access restriction.