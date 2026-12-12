# Full coach workspace POV — release contract

## Confirmed defect

The Team directory eye button calls `viewCoachRoster`, navigating to the admin client directory with a coachId filter. The roster banner correctly says the actor's admin account and permissions are unchanged. This is not full coach POV.

The existing team preview is finance-only and read-only. Setting a React role to coach would still leave browser RLS and server calls using the owner's authentication. The existing client POV uses client-specific session and data adapters; passing a coach ID to it is not supported.

## Required production behavior

- Eye action opens the selected coach's actual role-aware staff shell and default landing page. Keep the current roster shortcut separate in the overflow menu.
- The effective identity is the selected active coach login, resolved by exact coach record ID plus linked user ID, never email, names, or the admin as a fallback. Draft accounts without a login cannot be an actual login's POV.
- The owner remains the authenticated actor; no coach password, refresh token, magic link, role mutation, or account login is created.
- Start a dedicated short-lived server-recorded delegation, tied to the owner's verified auth session and the target's current role/account state. Validate on every scoped request; revoke on exit, signout, reassignment, suspension, role removal or expiry. Keep actor/target separate in the access audit.
- Share the real coach pages and role navigation. Data must come through an explicitly authorized, coach-scoped read/write adapter; do not ship a role-only shell or fall back to administrator reads. Include dashboard totals, roster, program library, messages and group memberships, calendar, tasks, profile and user settings. Scope storage downloads, realtime and server functions too; fail closed for anything not yet supported.
- View mode should not mark messages read, update presence, change preferences, start automations, or send notifications. An explicit audited edit mode can perform only the selected coach's allowed operations, with actor attribution and no accidental messages or billing changes.
- Show a persistent compact “Viewing as [coach]” banner and an Exit action on every screen. Separate query caches per actor/target/session, do not persist preview data, cancel in-flight reads on transitions, and restore the original admin workspace on exit.
- The existing owner, finance, client POV and real coach logins must stay unchanged.

## Release gates

The candidate now includes the real eye-button entry, verified expiring coach grants, proof-checked read-only transport, an isolated browser client and per-document cache, and the actual role-aware coach shell. Both coach and client POV use the same red viewport frame, measured safe-area banner, name and exit action. Finance preview remains separate. The generic REST bridge stays read-only. A separate five-minute edit grant enables atomic, audited profile name/phone changes and personal/assigned task completion and reopening. Other writes (including billing, messaging, authentication, storage uploads and client-program changes) remain denied until reviewed adapters exist. Full screen-by-screen parity has not been demonstrated. Production activation requires managed migrations 0034, 0035 and 0036 (and the already pending 0033), successful build checks and live authenticated smoke tests. Do not describe this as full edit-mode parity or as live before verification.

Test using two distinct coach logins with disjoint rosters, inboxes, settings and team membership. Compare each real login against POV across all tabs; prove unauthorized rows/paths are refused, cache data cannot cross sessions, revoked sessions fail, and read-only mode makes no writes. Confirm audited edit mode and exit behavior. Build, run regression tests and verify the actual deployed commit before reporting live.


## Admin technical support edit expansion

The Add client button must work in a verified coach edit session, including an empty roster. The dedicated 0042 migration and UI action are the first expansion: create a prepared coaching client using the server-verified selected roster and canonical preparation, atomically audit the real administrator, hide out-of-roster duplicate details, and keep view mode and the generic REST transport read-only. The invitation is a distinct external side effect and is not sent from this first adapter.

Full support mode remains an explicit follow-on, not a blanket bypass: enumerate the real client, member, coach and team screen actions, wire target-scoped mutations with grant/role/expiry checks and audit records, keep target credentials inaccessible, require explicit confirmation for external messaging/billing/deletion, and preserve staff roster permissions. Coach invitations, client edits, programs, workouts/nutrition, account preferences, Crew, messages, billing and other missing operations need individually verified adapters or an explicitly reviewed shared delegation design. Keep finance privacy and current real-login behavior intact. A release must apply the managed migration, pass CI and authenticate in the deployed app with two isolated coach accounts before claiming parity or publishing.

## Full edit mode (Dec 2026, owner's decision)

The owner asked for an admin in coach POV to be able to do anything in that coach's workspace, Cleo included. Design:

- Edit turns on when a coach view opens and renews itself (the existing 5-minute `coach_pov_set_mode` grant, each renewal recorded in `coach_pov_events`) until the admin switches it off. Finance POV never edits.
- Reads are unchanged: coach-scoped transport and the reviewed scoped handlers.
- With Edit on, a REST change the read transport refuses goes through `writeCoachPovRestFn`, and an unreviewed server function is allowed by `coachPovGuard`. Both first confirm, through `coach_pov_check` with the admin's own sign-in, that this admin's grant is live, a coach view, and in Edit (`coach-pov-act.server.ts`). Both then run as the admin themselves: their token, their RLS and server rules, never the coach's identity or the service role. No new privilege: it's what the admin can already do in their own workspace. Each change is logged server-side (`[coach-pov] change` / `[coach-pov] call`).
- Unreviewed server functions answer as the admin, so a screen that relies on one can show admin-wide data while editing. Cleo in a coach view is the admin's own Cleo.
- Files (Dec 2026): uploads of any size (photos, videos) get a one-time upload link for exactly that file from `signCoachPovUploadFn` (Edit checked, made with the admin's own sign-in, so storage applies the admin's rights and the bucket's size and type rules), and the browser sends the bytes straight to storage. An upload to a link the server already made goes straight there too. Other stored-file requests (viewing links, downloads, removals, lists under `/storage/v1/object/`) go through `storageCoachPovFn` with the same Edit check, as the admin.
