import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const renderer = read("src/components/forms/client-form-renderer.tsx");
const sheet = read("src/components/forms/client-form-sheet.tsx");
const chat = read("src/components/messages/messenger-checkin-card.tsx");
const native = read("src/lib/native-forms.ts");

describe("assigned form opening", () => {
  it("carries the chat recipient through the sheet and checks the current login", () => {
    expect(chat).toMatch(/<ClientFormSheet\s+formId=\{formId\}\s+clientId=\{clientId\}/);
    expect(sheet).toContain("clientId={clientId}");
    expect(renderer).toContain('.eq("user_id", portalUserId!)');
    expect(renderer).toContain('query.eq("id", targetClientId)');
  });
  it("does not hide request failures behind a permanent spinner", () => {
    expect(renderer).toContain("submissionQuery.isError");
    expect(renderer).toContain("clientQuery.isError");
    expect(renderer).toContain("questionsQuery.isError");
    expect(renderer).toContain("if (loadFailed || noClient)");
    expect(renderer).toContain("Try again");
    expect(renderer).toContain("This form is taking longer than expected.");
  });
  it("opens a read-only account preview without inserting a real draft", () => {
    expect(renderer).toContain("getOrCreateCurrentSubmission(form!, client!.id, previewOnly || !!scope.data?.readOnly, competitionId)");
    expect(renderer).toContain("const readOnly = previewOnly ||");
    expect(renderer).toMatch(/async function handleSubmit\(\) \{\s+if \(!submission \|\| readOnly\) return;/);
    const start = native.indexOf("export async function getOrCreateCurrentSubmission");
    const end = native.indexOf("export async function listSubmissionsForClient", start);
    const fn = native.slice(start, end);
    expect(fn.indexOf("if (previewOnly) return null;")).toBeGreaterThan(0);
    expect(fn.indexOf("if (previewOnly) return null;")).toBeLessThan(fn.indexOf(".insert("));
  });
  it("lets staff read a competition form in View as and open its authorized coaching workspace", () => {
    const forms = read("src/lib/competition/workspace-forms.functions.ts");
    for (const name of ["competitionFormsFn", "competitionFormSnapshotFn"]) {
      expect(forms).toContain(`export const ${name} = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth])`);
    }
    expect(renderer).toContain("previewClient.id === targetClientId");
    expect(renderer).toContain("endPovFn({ data: { sessionId: client.pov.id } })");
    expect(renderer).toMatch(/stop\(\);[\s\S]+to: "\/admin\/clients\/\$id"/);
    expect(renderer).toContain('section: isMeetReview ? "gameplan" : "forms"');
    expect(read("src/components/competition/competition-forms.tsx")).toContain("row.id === responseFormId && row.submissionId && row.submittedAt");
    expect(forms).toContain("Only this athlete can submit the review.");
  });
});
