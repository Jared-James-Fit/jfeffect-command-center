# Unified requirements — database tests

Plain Postgres (16+) tests for `20271206090000_unified_requirements.sql`.

```sh
createdb requirements_test
psql -d requirements_test -f supabase/tests/requirements/schema.sql
psql -d requirements_test -v ON_ERROR_STOP=1 -f supabase/migrations/20271206090000_unified_requirements.sql
psql -d requirements_test -v ON_ERROR_STOP=1 -v migration=supabase/migrations/20271206090000_unified_requirements.sql -f supabase/tests/requirements/scenario.sql
psql -d requirements_test -v ON_ERROR_STOP=1 -f supabase/tests/requirements/security.sql
```

Use a new database each run (fixed fixtures).
