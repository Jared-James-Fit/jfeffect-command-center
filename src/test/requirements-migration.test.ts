import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  HEALTH_SCREENING_FORM_ID,
  REQUIREMENTS_MIGRATION,
  requirementsMigrationSql,
} from "../../scripts/legal/requirements-migration-sql";
import { RELATIONSHIP_TAGS, TEAM_TAGS } from "@/lib/requirements/model";

const read = (p: string) => readFileSync(p, "utf8");
const drafts = {
  teamAgreement: read("docs/legal/drafts/team-agreement.md").trimEnd(),
  contractorAgreement: read("docs/legal/drafts/contractor-agreement-coaching.md").trimEnd(),
  independentCoachAgreement: read("docs/legal/drafts/independent-coach-agreement.md").trimEnd(),
};

describe("unified requirements migration", () => {
  const sql = read(REQUIREMENTS_MIGRATION);

  it("is exactly what the generator writes from the drafts (never hand-edited)", () => {
    expect(sql).toBe(requirementsMigrationSql(drafts));
  });

  it("seeds each draft word for word, as a draft that needs legal review", () => {
    for (const body of Object.values(drafts)) expect(sql).toContain(body);
    expect(sql.match(/'draft', '[^']+', '[^']+', \$/g)?.length).toBe(3);
    expect(sql).toContain("Not binding until a lawyer has reviewed it");
    // nothing new is published or made public by the migration
    expect(sql).not.toMatch(/SET\s+(status|current_version_id|public_read_allowed)\s*=/i);
    expect(sql).toMatch(/'staff', true, false, false\)/);
  });

  it("knows every relationship tag the app knows, and which are the team's", () => {
    for (const t of RELATIONSHIP_TAGS) expect(sql).toContain(`'${t}'`);
    const teamArray = `ARRAY[${TEAM_TAGS.map((t) => `'${t}'`).join(",")}]`;
    expect(sql).toContain(teamArray);
  });

  it("writes no acceptance and changes no existing document's text", () => {
    expect(sql).not.toMatch(/INSERT INTO public\.legal_acceptances/i);
    expect(sql).not.toMatch(/UPDATE public\.legal_document_versions/i);
  });

  it("keeps acceptance evidence when a login is deleted, and every consent change", () => {
    expect(sql).toContain("FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.consent_preference_events");
    expect(sql).toContain("Nothing deletes evidence any more");
  });

  it("ships the screening switched off, yearly, with a Yes held for review", () => {
    expect(sql).toContain(HEALTH_SCREENING_FORM_ID);
    expect(sql).toContain('"maxAgeDays":365');
    expect(sql).toContain('"equals":"Yes"');
  });
});
