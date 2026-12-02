import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const read = (path: string) => readFileSync(path, "utf8");

describe("coach prep lift review", () => {
  it("routes lift requests to the review instead of a checklist", () => {
    const viewer = read("src/components/forms/form-responses.tsx");
    expect(viewer).toContain('data.form?.settings?.lift_request === true');
    expect(viewer).toContain('enabled: keepsUpdating && !!response && !isLiftRequest');
    expect(viewer.indexOf('<PrepLiftReview form={data.form}')).toBeLessThan(viewer.indexOf('<ReadinessSummary data={ready}'));
    expect(read("src/components/messages/messenger-checkin-card.tsx")).toContain("Review lifts & videos");
  });
  it("reads private uploads and linked history, scoped to the selected response", () => {
    const review = read("src/components/forms/prep-lift-review.tsx");
    expect(review).toContain("listAnswers(submissionId), listFiles(submissionId)");
    expect(review).toContain("f.question_id === videoId");
    expect(review).toContain("getFileSignedUrl(clip.path)");
    expect(review).toContain('.eq("client_id", clientId)');
    expect(review).toContain("createSignedUrl");
    expect(review).toContain("controls playsInline");
    expect(review).toContain("Retry video");
    expect(review).toContain("No video attached");
    expect(review).toContain('number("rpe")');
    expect(review).toContain('string("notes")');
  });
});
