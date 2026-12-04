# JF Effect release audit · December 4, 2026

## Ownership and release controls

The Lovable connector identifies **JF Effect Command** as a published project with its managed Supabase backend enabled. The live backend has both the historical Supabase migration table and the current Drizzle ledger. The project is on Lovable Pro. GitHub listed the build, test and site-health workflows, with no production migration workflow, deployment records, or configured GitHub environment. The GitHub integration could not list repository secret names. The Codex Cloud binding list contained a Stripe sandbox key and no production database binding. The repository's app URL and publishable key confirm a Supabase backend but do not establish independent administration.

The supported path is the migration-recording Lovable operation followed by an explicit publish. GitHub sync brings commits into the editor. The editor's latest commit and web production's response identify different stages. The public site and the Messages entry returned HTTP 200 and supplied a deployment header. The observed deployment could not be attributed to a Git commit. The app source fingerprint added by this release tooling will be available after the first deployment that includes it. [Lovable database and migration controls](https://docs.lovable.dev/features/database) · [Lovable publishing](https://docs.lovable.dev/features/publish) · [JF Effect Command](https://lovable.dev/projects/5f1f340c-5afa-4262-90c8-1f9406568c6c)

## Migration inventory

The audit compared recent changes since `983d4089d` against GitHub `8ef5bc3be` and live catalog reads. All 24 journaled entries matched the live Drizzle ledger by timestamp and SHA-256. The ledger also has one older unmatched record, and 15 repository SQL files are outside the Drizzle journal. There were no pending **journaled** files at this snapshot. The separately tracked Supabase work below still requires live verification or migration.

| Work | Repository state at audit | Live database evidence and release decision |
| --- | --- | --- |
| External activity recovery | Merged | Recorded under Drizzle 0018 in the prior audit. Retain. |
| Linked Work/Personal preferences | Merged | Drizzle 0019 recorded and linked-peer function present. Retain. |
| Stripe scheduled plan changes | Merged | Drizzle 0020 matches. Both billing columns, the confirmation index, and the active plan change job exist. Keep alongside the current Stripe flow. |
| Competition gameplan workflow, Program AI insert, Meet Day execution | Merged | Drizzle 0021–0023 match. The Meet Day execution function exists. Retain. |
| Workout recap and Performance League | Merged, #1519 and #1528 | Scoring activation and League check-in tables are absent. Needs isolated scoring and existing-award validation before the managed migration. |
| Private account preparation | Merged, #1523 | The preparation function is absent. The source initially shared a version with the League migration. Merged #1532 moved it to a distinct version with the same SQL bytes. Needs the onboarding fixture and authorized migration. |
| Competition forms and attempt confirmation | Merged, #1516 | Review function and submission column are absent. This migration precedes the briefing and gameplan collaboration migration. |
| Meet Prep, Briefing and collaborative gameplans | Merged, #1521, #1522 and #1530 | Share/review RPCs and the execution-plan column are absent. #1530 updated the existing pending briefing SQL. Review and apply the final revision once, after competition forms. |
| Client service organization | Merged, #1517, #1520 and #1524 | The table is absent. The later checkbox save uses the scoped activity ledger. Review the compatibility reads before deciding whether to include the earlier table. |
| Athlete Insights image rules and worker wake-up | Merged, #1518 | The live application function lacks the new anime guard. Merged #1532 separates the image rules from the protected Vault-backed worker. The current visual scheduler remains active. |
| Your Week events | Merged, #1529 | The live BI event allowlist lacks both new labels. The pending migration only extends the allowlist. |
| Calls & Meetings | Legacy compatibility path on main. Split in draft #1484 | Suggestions, meeting forms and coach settings are absent. Keep the feature guard off. Schema and protected scheduler need separate verified operations. |
| Messenger attachment access | Merged, #1531 (`181836c7b`) | Live attachment policy function absent at audit. A 48,761-byte file uploaded successfully as PDF, but the self-serve conversation sender was blocked by the live message INSERT policy. The new policy and retry flow require a verified migration and production smoke test. |

Recent builds also include code-only work on linked messaging, velocity review, client workspace, exercise replacement, admin forms, audio, and recap presentation. Their merge and build history is visible. The landing-page deployment response does not establish that each is live.

Git tracks one Supabase Edge Function at the review point, `sync-discount-code-to-stripe`, and there were no Edge Function diffs in the review window. Keep the active deployment. The connector did not expose deployed function revisions. Check Lovable's function inventory before any future redeploy. Application HTTP hooks live separately in `src/routes/api`.

## Outstanding work

At the second open-PR inventory, #1530 had merged, #1531 subsequently passed the web build and merged as `181836c7b`, and #1532 was open for version separation. #1484 remains draft. Lovable returned no open project drafts. The older open requests were inventoried below. Their ages, draft state, stacked bases, or unrelated product changes make them separate reviews for this release.

| Group | PRs |
| --- | --- |
| Draft Coach, membership, privacy and finance changes | #372, #347, #346, #345, #344, #342, #341, #338, #337, #336, #335, #332, #331, #330, #328, #327, #326, #324, #322, #320, #319, #311, #310, #309 |
| Earlier standalone product and schema changes | #747, #239, #220, #219, #218, #217, #216, #205, #204, #203, #193, #83, #73, #62 |

## Release boundary

Use the latest tested main candidate. Validate and consolidate the exact pending non-secret SQL first, with competition forms preceding the final briefing migration. Keep protected scheduler changes and deferred Meetings separate. Proceed through the [production runbook](PRODUCTION_RELEASE.md) when the negotiated migration operation is available. A direct database write or blanket publish would leave pending dependencies or incomplete history. This audit performed read-only production checks.
