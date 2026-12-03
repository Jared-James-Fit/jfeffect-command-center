# Coaching platform build (Dec 2026): the contract

Written Dec 2 2026 from a fresh audit of production (508 tables, 1,149 policies)
and the code. Supersedes the "off until the gate passes" rows of
`COACHING_PLATFORM.md` §5 for the parts listed here; everything not listed
there (Stripe Connect, coach self sign-up, coach subscriptions, counsel
review of coach legal documents) stays off.

## What the audit found

* 267 policies give a coach access to client data through
  `is_assigned_coach` / `coached_client_ids()`; only 10 also need the
  `coach` role. Client data is already isolated per coach.
* What a coach outside JF Effect must never reach is concentrated in a few
  helpers: `is_coach_or_admin()` (60 policies, 33 JF-internal tables: tasks,
  events, booking setup, support alerts, global AI config, legal modules,
  resources, warm-up protocols, mass message log, worker runs, staff chats),
  `is_community_staff()` (12 Crew tables + ~50 Crew functions), 22 policies
  that test the bare `coach` role (app_settings, chat gifs/sounds, FAQs,
  coaching packages, media, block types, task comments/subtasks), the forms
  library (`nf_staff_form_ids`: the organization's forms are readable by any
  coach), program templates (`visibility = 'team'` readable by any coach),
  `is_exercise_library_staff()`, `user_is_active()` / `chat_can_see()`.
* POV ("View as") targets one `clients` row and RLS never sees the target;
  it can't show a coach's workspace. Team preview is finance-only.
* Every unbranded AI path (scoring, Adjust program, Adjust plan, Cardio Cleo,
  Autopilot, check-in recommendations, competition AI, Generate Next Program,
  recovery drafts) is open to any coach; only the chat, conversations and the
  AI parts of meetings check Cleo access.
* Coaches have no program importer; nutrition import already has a staff path.
* The 12 virtual accounts are inactive, likes off, no athlete record, banned.

## Model

### Businesses (organizations)
* `organizations` is the coaching business. `kind`: `jf_effect` (the owner's
  own business), `coaching` (any other business, solo or team). A solo coach
  is a business with one member; adding a coach makes it a team. No new kind
  per size, so going solo → team is just inviting someone.
  New columns: `is_test`, `plan_key` (future coach subscription tier),
  `settings jsonb`, `created_by`.
* Every coach has a `coaches` row with `org_id` (default JF Effect) and the
  global `coach` role (that's what the 267 client-scoped policies and the
  admin shell read). Their organization role (`organization_members.role`:
  owner / admin / coach) layers team powers on top.
* `clients.org_id` (default JF Effect): the business that coaches the
  client; follows the primary coach's business (trigger). Only the platform
  admin moves a client between businesses; a business's owner/admin (with
  `clients.manage`) moves clients between their own coaches.
* `client_coaches`: additional coaches (primary stays
  `clients.assigned_coach_id`). Same business only.

### Who reaches a client (one rule, every layer)
`coached_client_ids()`, `is_assigned_coach()`, `_staff_can_reach()` (and so
`assertStaffReachesClient`, POV, every client-scoped policy) =
primary coach ∪ additional coaches ∪ owners/admins of a `coaching`
business holding `clients.view_all` for that business's clients ∪ live
competition handling. The platform admin sees everything (unchanged).

### JF Effect-internal surfaces
`is_jf_coach(uid)` = an active coach row in JF Effect. `is_coach_or_admin`,
`is_community_staff`, `is_exercise_library_staff`, `user_is_active`'s staff
branch, staff group chats, the 22 bare-`coach` policies, the forms
library's organization forms and template team visibility all read
"JF Effect coach", never "any coach". Crew is JF Effect's: a client of
another business doesn't see Crew (`can_view_community`).

### Business permissions
`has_org_permission(org, key)`: owner all; admin `clients.view_all`,
`clients.manage`, `clients.invite`, `members.manage`, `templates.manage`,
`settings.manage`; coach `clients.invite`. Per-member overrides in
`organization_members.permissions` ({key: true|false}). The platform admin
passes everything.

### Platform features (centralized feature permissions)
`platform_features` (catalog: key, label, area, `default_roles text[]`) and
`platform_feature_grants` (user | organization | plan_key scope, enabled
true/false, starts/ends, revoked; written only by the platform admin).
`feature_enabled(uid, key)`: platform admin → true; else the most specific
live grant (user > organization > plan) else the default for their role.
`my_features()` lists the caller's. Server: `assertFeature` /
`featureEnabled` (src/lib/features/features.server.ts). Client:
`useFeature(key)` / `useFeatures()` (src/lib/features/use-features.ts).

| Key | Default |
|---|---|
| `cleo.training_scoring` | coach |
| `cleo.nutrition_scoring` | coach |
| `coach.program_import` | coach |
| `coach.nutrition_import` | coach |
| `coach.custom_exercises` | coach |
| `cleo.cardio_scoring`, `cleo.chat`, `cleo.program_generation`, `cleo.program_adjust`, `cleo.nutrition_adjust`, `cleo.cardio_planning`, `cleo.checkin_recommendations`, `cleo.checkin_recaps`, `cleo.autopilot`, `cleo.automation`, `cleo.recovery_assist`, `cleo.competition`, `cleo.meetings`, `cleo.client_brief`, `cleo.monitoring` | admin only |

`cleo_has_feature`'s `assist.*` keys for a coach now need
`cleo.recovery_assist`; `cleo_allowed()` also passes with `cleo.chat`.

### Scoring-only Cleo for coaches
With `cleo.training_scoring` / `cleo.nutrition_scoring` but without
`cleo.program_adjust` / `cleo.nutrition_adjust`, the dock is scoring-only:
the score, the ranked recommendations, pick which to draft (editable wording),
review each proposed change, apply ticked ones, undo, rescore. The server
builds the instruction itself from the recommendations the coach picked
(`scoring: { ids, note }`), so the dock can't be used as general chat.
Everything else Cleo stays the platform admin's unless granted.

### Test accounts
`test_accounts` (user_id, kind client|member|coach|team_owner, origin
`ai`|`admin`, org_id, persona, created_by). `is_test_login(uid)` is true for
them, so every existing exclusion (Crew directory, analytics, views) applies.
`is_synthetic_user(uid)` = test login ∪ test/demo/sandbox class ∪ virtual.
Isolation: a synthetic account is hidden from real members in Crew
(`community_blocked_authors`) and can't react, comment, follow, request,
message or be assigned across the line (triggers); no live billing (server
guards); never in analytics. The 12 virtual accounts become test accounts
(origin `ai`): unbanned, athlete records, onboarding finished with synthetic
data, likes automation removed, no "Virtual" label in their own experience;
the AI-created mark lives only in the admin's Test accounts list.

### Operate as (universal POV)
`admin_pov_sessions` gains `kind` (`view` = today's client view, `operate`),
nullable `client_id`, `minted_session_id`. Operate as mints a real session
for the target login on the server (no credentials), so RLS, the shell and
every feature see the target's actual permissions. Platform admin only;
never another admin. Real accounts: two-step in the last 30 minutes, view-only
until edits are switched on (15 min), auth stamps put back, and never: legal
acceptance, consent, two-step, account deletion, checkout. Test accounts: edit
by default. Every page, write and refusal is on the access record; the
database records data changes under an operate session with the staff member
(`pov_operating()`). The admin's own session is kept on the device and
restored on Return to admin; ending or expiring deletes the minted session.
Real clients keep today's View as as well.

## Phase status
See the bottom of this file (kept current by the build).

## Phase status (Dec 3 2026)
Built: migrations 0025-0028 (businesses, one client-reach rule, JF-internal surfaces narrowed, platform features, scoring-only Cleo, Operate as, test accounts), Feature access and Test accounts admin pages. Production dry run of 0025's core (rolled back): existing coach reach unchanged, no null org rows.
Not built yet: coach admin-route guard and onboarding wizard, My business / Businesses pages, coach program import route, per-business custom exercises. Migrations 0026-0028 and the full 0025 are not yet dry-run on production; do that before publishing.
