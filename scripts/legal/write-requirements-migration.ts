/**
 * Writes the unified requirements migration from scripts/legal/requirements-migration-sql.ts and the
 * legal drafts in docs/legal/drafts:
 *
 *   npx tsx scripts/legal/write-requirements-migration.ts
 *
 * src/test/requirements-migration.test.ts fails when the file and its sources disagree.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { REQUIREMENTS_MIGRATION, requirementsMigrationSql } from "./requirements-migration-sql";

const read = (p: string) => readFileSync(p, "utf8").trimEnd();
writeFileSync(
  REQUIREMENTS_MIGRATION,
  requirementsMigrationSql({
    teamAgreement: read("docs/legal/drafts/team-agreement.md"),
    contractorAgreement: read("docs/legal/drafts/contractor-agreement-coaching.md"),
    independentCoachAgreement: read("docs/legal/drafts/independent-coach-agreement.md"),
  }),
);
console.log(`wrote ${REQUIREMENTS_MIGRATION}`);
