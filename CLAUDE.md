# JF Effect: notes for Claude Code

Product rules live in AGENTS.md. Hosting migration off Lovable: docs/migration-ledger.md (read first, update after each milestone).

- Verify: `npx vitest run <tests>`, `node --max-old-space-size=12288 ./node_modules/typescript/bin/tsc --noEmit`, `npm run build` (needs ~12 GB RAM, ~4-5 min).
- Deploy / rollback: docs/runbooks/deploy-and-rollback.md (GitHub Actions → Cloudflare Workers; Cloudflare's own builders are too small).
- Backups / database move: docs/runbooks/backup-and-restore.md.
- Never commit secrets (`.env.cloudflare*` is ignored; `.env` holds public values only). Never read secret values into chat.
- Schema changes go in drizzle/migrations through the recorded runner (docs/PRODUCTION_RELEASE.md), never ad-hoc SQL.
