# Agreements, forms and consent: how JF Effect decides who needs what (Dec 2 2026)

One system now decides, for every person, which agreements, policies and forms apply to
them, whether each is done, and what proves it. The owner runs it from **Forms → Agreements**.

## What changed

- **One catalogue** (`requirement_rules`): every agreement, policy or form someone may have to
  accept or complete, who it's for, how strictly it's asked and when. Seeded with what the app
  already asks (nothing new is asked of anyone by the migration).
- **Who it applies to is read from the person's records**, never typed in: an athlete account,
  coaching client, JF member, paid member, Premium, in-person training, a meet JF Effect handles,
  under 18, and on the team: admin, coach, finance, employee, contractor, the owner
  (`deriveTags`, src/lib/requirements/model.ts). The one thing the owner sets is a team member's
  engagement (employee or contractor) on the Team page.
- **Whether it's done is worked out from the evidence every time** (src/lib/requirements/engine.ts):
  an acceptance of that document, a Coaching Agreement signature, a sent form, accepted handling
  terms. Nothing is ever recorded as accepted that wasn't.
- **Every screen reads the same answer**: Forms → Agreements (People, Requirements, Documents), a
  client's Forms card, the Forms library's "N needed", Cleo, the portal's Legal & safety, and the
  team's own account page.
- **The owner's control**: change wording and who a requirement is for, ask someone with a due
  date, remind them, exempt someone (with a reason, never counted as an acceptance), and edit and
  version the documents themselves (the old Admin → Legal page now lives in Forms → Agreements →
  Documents; `/admin/legal` redirects there).
- **The account file**: every acceptance (with the text as accepted), Coaching Agreement
  signature, form response, consent choice and filed document, on the person's own Legal &
  safety page and, for staff who may see them, on their profile.

## Existing acceptances are kept, never assumed

| Situation | What happens |
|---|---|
| Accepted the current version | Done. |
| Accepted an earlier version, and every version since was published **without** asking again | Counts ("Accepted v2 · applies by notice"), for documents whose requirement says so (Terms, Privacy, Recurring Billing Disclosure). Never past a version that asked everyone again. |
| Accepted only a version older than one that asked everyone again | Asked once for the current version. Before this change the app let that through for the Terms and Privacy Policy (one June member who hasn't signed in since June 20 is affected: next time they open the app they accept the current Terms and Privacy). |
| Membership Agreement | Its own rule, unchanged: the in-app acceptance of the live version, or v6 for the method-only v7. |
| Coaching Agreement | Its own engine and exemptions, unchanged. |
| An exemption the owner gives | Shown as "Exempt", never as accepted; ends when a later version asks everyone again. |

Nothing is backfilled or inferred. Documents still in draft or awaiting professional review are
"Not live" and never asked for.

## Evidence is kept for its legal purpose

- An acceptance now outlives a deleted login (the link to the login is cleared, the record and who
  it was stay). It can't be changed or deleted from the app.
- The words a person agreed to are built on the server (`acceptanceWords`), the same words the
  screen shows, with the published text, time, address and device. Accepting from inside "View
  as client" is refused.
- Every change to an optional consent (marketing, testimonials and the like) is kept with when it
  changed (`consent_preference_events`).
- A team document's records are only the team member's and the admin's: coaches and the view-only
  finance login never see them.
- Health screening answers are never sent to Cleo or any model.

## What applies to whom (as seeded)

| Requirement | Who | How it's asked | Live? |
|---|---|---|---|
| Terms of Service | Every athlete | Before the app opens (existing gate) | Yes |
| Privacy Policy | Every athlete | Before the app opens (existing gate) | Yes |
| Coaching Agreement | Coaching clients (and members approved for coaching) | In setup, before the app opens (existing) | Yes |
| JF Membership Agreement | JF members (from v3) | Before the member's app opens (existing) | Yes |
| Recurring Billing Disclosure | Paid members | Tracked | Yes |
| Goals & Setup | Coaching clients and handled athletes | Part of setup (existing) | Yes |
| Competition setup and handling terms | Each meet JF Effect handles | Part of setup (existing) | Yes |
| Pre-activity health screening | In-person training clients, yearly; a "Yes" waits for the coach's review | Reminder before sessions | No: the form is switched off until reviewed |
| JF Effect Team Agreement | Everyone on the team except the owner | Before admin opens, 14 days' grace | No: draft for review |
| Independent Contractor Agreement | Contract coaches | Reminder | No: draft for review |
| Independent Coach Platform Agreement | Coaches running their own business on JF Effect | Before the coach's tools open | No: draft; the feature isn't offered |

The seven June starter templates nobody ever published or accepted (coaching, medical, nutrition
and AI disclaimers, upload consent, media release, communication consent) are archived, not
deleted; they can be restored from Documents. Their substance is in the Terms, Privacy Policy and
Coaching Agreement already, so nobody is asked for extra documents.

## Needs professional review before it's binding

Nothing below is published by this change. Each needs a Canadian lawyer (Manitoba) before the
owner publishes it with the review confirmation:

1. **Notice-based updates.** Terms v9 and Privacy v8 were published without asking for
   re-acceptance; confirm that notice-based updates bind existing users for those changes (and
   which future changes must ask again).
2. **Team Agreement** (docs/legal/drafts/team-agreement.md): confidentiality, access to client
   information, PIPEDA safeguards, breach reporting, ownership of work and moral-rights waiver.
3. **Independent Contractor Agreement** (docs/legal/drafts/contractor-agreement-coaching.md): the
   12-month non-solicitation (scope and duration), the indemnity, insurance amounts, and
   classification (contractor vs employee under Manitoba and CRA tests).
4. **Independent Coach Platform Agreement** (docs/legal/drafts/independent-coach-agreement.md)
   with its Data Processing Addendum (JF Effect as service provider, cross-border storage).
5. **Pre-activity health screening** wording, when a "Yes" requires medical clearance, and how
   long answers are kept.
6. **Minors.** The Coaching Agreement's guardian flow; whether the Terms and Privacy Policy need a
   guardian's consent for under-18 members.
7. **Refund and billing precedence** between the Coaching Agreement, the Cancellation & Refund
   Policy and the Recurring Billing Disclosure.
8. **Retention.** How long acceptance records, consent history and health screening answers are
   kept after an account closes, and the Privacy Policy's wording for it (records now outlive a
   deleted login).
9. **Quebec (Law 25) and French**, if JF Effect serves Quebec residents.

## For developers

- Rules: `requirement_rules` (+ `requirement_assignments`, `requirement_exemptions`,
  `requirement_events`), migration `20271206090000_unified_requirements.sql`, generated by
  `npx tsx scripts/legal/write-requirements-migration.ts` from
  `scripts/legal/requirements-migration-sql.ts` and the drafts. Never hand-edit the SQL.
- Engine: `src/lib/requirements/{model,engine,views}.ts` (pure, tested), loader
  `load.server.ts`, permissions and actions `requirements.server.ts`, server functions
  `src/lib/requirements.functions.ts`.
- A rule an existing flow enforces (`managed_by`) is only reported on; its targets and how it's
  asked can't change (database trigger).
- A team rule (only team tags) is visible to the person and the admin only, enforced by RLS and
  by the server.
- Database tests: `supabase/tests/requirements/`.
