# Performance League — adherence and Crew scoring release

The migration activates the expanded rules on the first league month after deployment, never mid-season. The live habits activation remains separate. Do not apply to production before validating the migration in a staging copy and running the app test suite.

## Scoring
- Complete a prescribed workout: existing 10 points. Full logging: existing 5.
- At month close, the completion match requires 90% prescribed workouts completed. Full logging independently requires 90% prescribed workouts fully logged. Match each category to its own highest legitimate score, respecting the existing minimum six prescribed workouts and prorated late-joiner rules. Projected logging match is conservative until the threshold is actually reached.
- Cardio: +15 once per closed Monday–Sunday week if at least 90% of frozen prescribed sessions are completed (round up); no assigned cardio means no bonus. Snapshot capture runs on the first scoring day through the existing 15-minute league job. Added or changed targets count starting next week; no bonus for extra cardio. Partial launch week is prorated; the week is attributed to its Sunday.
- Crew: +1 per reaction to another active member’s recent public post, max 3/day and 15/week. +3 per supportive comment (8+ trimmed characters or attached media), max 1/day and 5/week. One award of each kind per person/post; linked logins resolve to one identity. No self-reactions, blocked pairs, private posts, removed/held comments, automated series posts, or receiving reactions. Current-month awards follow still-visible actions. Existing workout shares remain +15 (two/week).
- Archived new category award steps survive later deletions/unlikes. Existing finalized months do not change; the DB remains the source of truth.

## Release gates
1. Apply migrations to a staging database mirroring production. Confirm permissions, SQL compilation, cardios with explicit/flexible schedules, no prescription, skipped/repeated/backdated logs, cross-month weeks, linked accounts, private/hidden/blocked posts, daily/weekly caps, and like/unlike behavior.
2. Validate 12 vs 20 workouts: both fully logged and 100% adherent => both training categories match. Complete 12 but log 10 => completion match only. Below 90% completion => neither. Six-session floor and midmonth proration remain.
3. Compare previous-season scores with pre-migration values; finalize an isolated future month twice and confirm identical totals. Exercise recap and all standings, including admin and both audience scopes.
4. Run npm test, build, and confirm new RPC works as authenticated and is denied to anon. Check dashboard refresh after Crew actions and cardio logs before activating.
5. Merge and allow the Lovable GitHub sync to ingest the reviewed branch. Publish only after migrations and preview verification; do not run both migration runners against the same production DB independently.
