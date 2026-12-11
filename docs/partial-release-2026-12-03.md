# Partial release safeguards — December 3, 2026

Base revision: `c3415862e2fbcac58116dc00b3d54f9b53b6fa69`.

## Release boundary

`src/lib/coaching-sessions/release.ts` is the single reversible activation boundary for the deferred Calls & Meetings extensions. It remains false until the exact migration is authorized, installed and verified separately. All unfinished implementation remains in place.

The live catalog was read, not changed: `meeting_suggestions`, `coaching_session_forms` and `coach_meeting_settings` are absent; the new purpose/deck/suggestion columns and PT host/method/account columns are absent. Legacy coaching sessions, preparation, agenda, recording, confirmation and Google Meet fields are present.

## Compatibility

- The new workspace, new booking/settings/import operations, slide editing, form linking, suggestions and meeting-specific form reminders are unavailable before their deferred reads, writes or external calls.
- Shared client profile/chat/dashboard meeting reads omit only the absent columns. Legacy booked calls retain their time, confirmation state and Meet links.
- Existing meeting preparation, agenda editing, shared presentation/script fallback, pre-call questions, recording and background brief/analysis remain active. Legacy preparation does not insert absent purpose/suggestion columns. Existing presentation falls back to its athlete-safe agenda instead of a stored deck.
- Shared form-submission notifications skip only the new meeting-form extension; existing form and nutrition behavior is unchanged.
- PT Google syncing already handles absent `gcal_account` through its existing row-shape check; no change was made to its sync engine or to ordinary bookings.

## Deployment and excluded work

Publishing deploys application code; database migrations are separately applied through the supported migration action. There is no migration runner in the app bootstrap, build script or deployment workflows. The refused SQL is only under `supabase/migrations`; it has no generated Drizzle migration or journal entry. Publishing this release does not apply that file. No migration was retried, altered or applied during this check.

Stripe billing PR #1468 was not merged. Billing/webhook/payment files, all migrations and generated database configuration were left byte-unchanged. No payment, booking, message, schema, role or customer record was changed by this release work; no production charge was attempted.

## Verification

- Focused tests: partial-release absent-schema behavior, existing Google account routing/sync, PT status-to-Google action, recurring billing webhook and webhook idempotency: 48 tests passed.
- Automatic preview build reported `build OK`; no manual full build or typecheck was run.
- Authenticated browser check reached the existing two-step sign-in gate; no text was sent and no security bypass was attempted. The signed-in meeting UI was therefore **not** verified end to end.
- No publication was initiated.

These checks support deploying the partial release with the new meeting extensions deferred; they do not claim completion of Calls & Meetings or validation of the unmerged billing PR.