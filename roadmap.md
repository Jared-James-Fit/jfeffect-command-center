# Roadmap

## Final competition worksheet colours
- [x] Apply red Lower, yellow Middle and green Top end consistently to the shared three-cell matrix and PDF; chosen markers remain inside cells and actual/results separate, no athlete weights changed.
- [x] Verify 29 focused tests, PDF and desktop/375px/320px editing and selection; automatic build OK, fresh scan has informational catalogue findings only.
- [ ] Request publication through the supported workflow. Authenticated read-only check remains at Checking your account; live autosave/share verification remains blocked, with no guard bypass.

## Competition gameplan visual refinement
- [x] Refine the shared attempt matrix, source-safe provisional options and explicit conditional selection.
- [x] Match coach editing, athlete views, meet-day choices and fillable PDFs without changing saved athlete numbers.
- [x] Run 71 focused tests, inspect two-page PDF samples and responsive component interactions; build OK and security precheck stopped nothing.
- [ ] Authenticated autosave/share/live execution verification: requester's signed-in preview remains at Checking your account; no guard bypass or athlete writes.
- [x] Saved implementation commit b024331d2; supported publish tool scheduled publication for https://jfeffect.com. Deployment completion not verified; tool recommends a fresh security scan before broad sharing.

## Partial production release — Dec 3 2026
- [x] Inspect missing Calls & Meetings runtime dependencies and deploy migration behavior; PR #1468, billing and migration files unchanged.
- [x] Add reversible guards only for deferred extensions; preserve legacy meeting preparation, presentation, confirmations and calendar bookings.
- [x] Verify 48 focused compatibility/billing tests and automatic build OK; signed-in browser verification stopped at two-step sign-in (no bypass or text). Release safeguards recorded in docs/partial-release-2026-12-03.md; no publish.

## Production release maintenance — synchronized main 455d293506ab8c3319192115480b73df0fe8e933
- [x] Inspect the exact release SQL, live prerequisites, grants/RLS and migration history without replaying history.
- [x] Apply and verify `20271210100000_external_activity_recovery.sql` byte-for-byte through the supported migration tool.
- [x] Verify `20270216110000_program_ai_block_metadata.sql` already matches both live function bodies; do not replay it.
- [ ] Apply synchronized PR #1483's exact `20271210103000_calls_and_meetings.sql` from main `30eef9098d02579c4ff2b4cd2204a9d011b908bc`; supported tool refused with `Agent access to secrets is not allowed.` because the exact SQL includes the scheduled hook's secret lookup. No approval was requested; no schema, job or ledger entry was added. Requires a supported authorized exact-file application path; do not alter the source or bypass the refusal.
- [x] Record the Calls & Meetings refusal and verify all eight prerequisite tables' row counts/content fingerprints and both migration ledgers unchanged; source and existing tracked migration files byte-unchanged. No publish.
- [x] Record schema and ledger verification in `docs/release-maintenance-2026-12-03.md`; no publish or unmerged Stripe change.

## Build memory failure (current request)
- [x] Diagnose the exit-134 failure from the build diagnostics and V8 heap report.
- [x] Align the preview build's heap allowance with the existing production build.
- [x] Focused memory regression test passed; automatic build reported build OK after both changes. Not published.

## Automatic set-video velocity (current request)
- [x] Audit upload/scanner/logger/analytics/permissions and stored screenshot reads; remote GitHub synchronization unavailable.
- [x] Extend existing analysis with durable bounded jobs, Web Worker decoding and correction-safe canonical writeback.
- [x] Add calibrated estimates, setup reasons, append-only raw history and correction/exclusion/clip controls.
- [ ] Finish remaining analytics filters and Olympic phase support; requires validated phase fixtures and reference footage.
- [x] Verify 150 tracking tests and byte-identical browser worker/main decoding on an encoded reference clip.
- [ ] Verify authenticated upload-to-analytics flow and database role tests; sandbox SQL role cannot invoke auth-only RPCs.
- [ ] Real-device mobile/performance verification and full regression suite remain outstanding.
- [ ] Review verification results before deployment; do not publish unverified work.

- [x] Rebuild the JF Effect About page around verified credentials and complete expandable records.
- [x] Preserve existing transformation imagery in a compact mobile swipe experience.
- [x] Verify focused tests/build, mobile layout, overflow, and accordion behavior.
- [x] Report publish readiness without publishing.

## External blocker
- Project-wide typecheck remains blocked by pre-existing errors in unrelated messaging, notifications, progress, and workout files; the About-page production build succeeds.
- [ ] $65 sale: fix stale share test, audit link/billing paths, verify, publish, read-only Shaina check
- [ ] Consolidate admin Coaching Setup and Login & Access into one task-oriented setup workflow.
- [ ] Fix setup-link validity/status tracking and verify canonical send/copy/reset actions.
- [ ] QA existing client profiles across account/setup states without changing client data.
- [ ] Replace Messaging “Needs Response” with action-based Inbox, Your Turn, Waiting on Client, Forms & Check-ins, Unread, and Priority states.
- [ ] Verify automated reminders, client replies, submitted forms/check-ins, review/response transitions, and mobile filters.
- [ ] Reconcile Marc Asugui’s intended 16-session, 4 × CA$160 biweekly Stripe-backed sale without charging him or duplicating records.
- [ ] Verify Marc’s canonical session entitlement and ledger-backed booking/completion consumption.
- [ ] Run focused and full QA, production build, publish, then verify the live app.

## Total Fortification worksheet simplification
- [x] Inline saved attempt options, warm-ups and notes with autosave and keyboard/paste.
- [x] Compact actions, athlete preview, existing secure link, coach-file intake and two workspace tabs.
- [x] PDF from the saved worksheet, preserved verified times and source plans.
- [x] 65 focused tests and automatic build OK; commit and publication handled below.
- [ ] Authenticated end-to-end verification blocked by pre-existing preview import-protection failure; no athlete data edited.
