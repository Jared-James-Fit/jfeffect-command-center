# Verify a JF Effect production release

Use GitHub for source changes, tests and review. Use the Lovable migration action only for pending production SQL that requires it. A single migration maintenance turn can apply several verified files in order and produce the normal Drizzle artifacts. Run the publisher directly once the exact intended revision is synchronized and the required backend is ready.

1. Compare the checked-in SQL against the live catalog and both migration ledgers. Record exact filenames and hashes. Review whether each migration updates existing rows or requires an operator for protected scheduling. Verify live objects, grants, policies and the migration ledger after each application.
2. Review and synchronize the generated Drizzle migration, snapshot, journal and schema types. Check that the Lovable editor SHA matches GitHub main. Publish through Lovable, then check the deployment served at `jfeffect.com`.
3. Exercise the changed public and authorized signed-in flows. Verify native delivery separately in TestFlight, App Store Connect or Google Play. A successful native build only establishes an artifact.
4. Dispatch **Site health (jfeffect.com)** with the actual Lovable SHA, backend status, outstanding migrations, and smoke result. Enter `none` only after checking the required migrations. The **Production release verification** job records this against the actual live HTML and retains the most recent successful verification in its run artifact.

A feature is **implemented** on its source branch, **merged** on main, **migrated** when its production SQL is confirmed, **deployed** when the production HTML reports the intended SHA, and **verified** after the relevant live smoke checks. Record pending requirements as **blocked**. Scheduled checks carry forward the last operator evidence and flag drift when the live revision or build changes. They do not advance the last successful verification time automatically.

The web build gets its revision from Git. A source-archive publisher can provide the exact source revision as `APP_RELEASE_REVISION` when Git metadata is unavailable. An unknown revision leaves publication unconfirmed.
