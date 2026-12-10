import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  formatBytes,
  formatDuration,
  mediaKindOf,
  pathsByBucket,
  posterSrc,
  pullCloses,
  setLine,
  sourceKey,
  stepFrame,
  stepIndex,
  swipeDirection,
  type MediaItem,
} from "@/lib/form-media";
import { answerChange, answerDisplay, reviewBlocks } from "@/lib/form-answer-display";
import { formAnswerText } from "@/lib/form-answer-text";
import { clampSlider, extraAnswered, extraAnswerText, setRowsFor, sliderSpec } from "@/lib/form-fields-extra";
import { FORM_TEMPLATES, GALLERY_CATEGORIES, existingFor, galleryGroups, templateQuestionRows } from "@/lib/form-templates";
import { NF_QUESTION_TYPES, NF_JSON_TYPES } from "@/lib/native-forms";
import { parseFormsView } from "@/lib/form-library-view";
import { summarizeQuestion } from "@/lib/form-response-summary";

const read = (p: string) => readFileSync(p, "utf8");

describe("form media", () => {
  it("reads what a file is from its type, else its name", () => {
    expect(mediaKindOf("video/quicktime", "IMG_1.MOV")).toBe("video");
    expect(mediaKindOf(null, "squat.mp4")).toBe("video");
    expect(mediaKindOf("application/octet-stream", "clip.mov")).toBe("video");
    expect(mediaKindOf("image/heic", "a.heic")).toBe("image");
    expect(mediaKindOf("application/pdf", "plan")).toBe("pdf");
    expect(mediaKindOf("application/vnd.ms-excel", "plan.xlsx")).toBe("file");
  });
  it("says a length the way a player does", () => {
    expect(formatDuration(42.4)).toBe("0:42");
    expect(formatDuration(725)).toBe("12:05");
    expect(formatDuration(3729)).toBe("1:02:09");
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(Number.NaN)).toBeNull();
  });
  it("steps one frame and never leaves the clip", () => {
    expect(stepFrame(1, 1, 10)).toBeCloseTo(1 + 1 / 30);
    expect(stepFrame(0, -1, 10)).toBe(0);
    expect(stepFrame(9.999, 1, 10)).toBeLessThan(10);
  });
  it("swipes move one item, stop at the ends, and a pull down closes", () => {
    expect(stepIndex(0, -1, 3)).toBe(0);
    expect(stepIndex(2, 1, 3)).toBe(2);
    expect(stepIndex(1, 1, 3)).toBe(2);
    expect(swipeDirection(-120, 10, 200)).toBe(1);
    expect(swipeDirection(120, 10, 200)).toBe(-1);
    expect(swipeDirection(30, 5, 200)).toBeNull(); // a tap
    expect(swipeDirection(-80, 200, 200)).toBeNull(); // a vertical pull
    expect(pullCloses(10, 150, 300)).toBe(true);
    expect(pullCloses(120, 100, 300)).toBe(false);
  });
  it("paints a real frame with a #t fragment, never doubling it", () => {
    expect(posterSrc("https://x/a.mp4?token=1")).toBe("https://x/a.mp4?token=1#t=0.1");
    expect(posterSrc("https://x/a.mp4#t=2")).toBe("https://x/a.mp4#t=2");
  });
  it("signs each bucket's files in one request", () => {
    const items: MediaItem[] = [
      { key: "1", kind: "video", name: "a", source: { bucket: "form-uploads", path: "p/1" }, caption: { title: "", lines: [] } },
      { key: "2", kind: "image", name: "b", source: { bucket: "form-uploads", path: "p/2" }, caption: { title: "", lines: [] } },
      { key: "3", kind: "video", name: "c", source: { cacheKey: "set:1", resolve: async () => "u" }, caption: { title: "", lines: [] } },
    ];
    expect([...pathsByBucket(items).entries()]).toEqual([["form-uploads", ["p/1", "p/2"]]]);
    expect(sourceKey(items[2].source)).toBe("ref:set:1");
  });
  it("captions a set the way it's logged", () => {
    expect(setLine(140, "kg", 3, 8)).toBe("140 kg × 3 @ RPE 8");
    expect(setLine(null, "", 5, null)).toBe("5 reps");
    expect(setLine(null, null, null, null)).toBe("");
    expect(formatBytes(4.2 * 1024 * 1024)).toBe("4.2 MB");
  });
});

describe("answers by purpose", () => {
  const qs = [
    { id: "h", label: "About you", question_type: "info", order_index: 0 },
    { id: "a", label: "Bodyweight", question_type: "number", order_index: 1 },
    { id: "b", label: "Energy", question_type: "slider", order_index: 2, validation: { max: 5 } },
    { id: "c", label: "Anything else?", question_type: "long_text", order_index: 3 },
    { id: "d", label: "Goals", question_type: "multi_choice", order_index: 4 },
    { id: "e", label: "Video", question_type: "video", order_index: 5 },
    { id: "f", label: "Unused", question_type: "short_text", order_index: 6 },
  ];
  const answers = [
    { question_id: "a", value_number: 81.4, value_json: { unit: "kg" } },
    { question_id: "b", value_number: 4 },
    { question_id: "c", value_text: "Slept badly\nmid-week" },
    { question_id: "d", value_json: ["Strength", "Muscle"] },
  ];
  it("groups short facts, keeps words and lists apart, shows a video only with a file", () => {
    const withFile = reviewBlocks(qs, answers, (id) => id === "e");
    expect(withFile.map((b) => b.kind)).toEqual(["heading", "facts", "one", "one", "one"]);
    const facts = withFile[1] as Extract<(typeof withFile)[number], { kind: "facts" }>;
    expect(facts.items.map((i) => i.d)).toEqual([{ kind: "fact", text: "81.4 kg" }, { kind: "scale", value: 4, max: 5 }]);
    expect(reviewBlocks(qs, answers, () => false).some((b) => b.kind === "one" && b.q.id === "e")).toBe(false);
  });
  it("drops a heading with nothing answered under it", () => {
    expect(reviewBlocks([{ id: "h", label: "H", question_type: "info" }, { id: "x", label: "X", question_type: "short_text" }], [], () => false)).toEqual([]);
  });
  it("says what changed since their last response", () => {
    expect(answerChange({ question_id: "a", value_text: "3" }, { question_id: "a", value_text: "4" })).toEqual({ was: "4" });
    expect(answerChange({ question_id: "a", value_text: "3" }, { question_id: "a", value_text: "3" })).toBeNull();
    expect(answerChange({ question_id: "a", value_text: "3" }, null)).toBeNull();
  });
  it("reads a signature as who signed and when", () => {
    const d = answerDisplay({ id: "s", label: "Sign", question_type: "signature" }, { question_id: "s", value_json: { agreed: true, name: "Marc", at: "2026-12-01T10:00:00Z" } });
    expect(d).toMatchObject({ kind: "signature", name: "Marc" });
  });
});

describe("newer question types", () => {
  it("are part of the type list, the json ones saved as json", () => {
    for (const t of ["time", "slider", "image", "exercise", "sets", "signature", "acknowledgement"]) expect(NF_QUESTION_TYPES).toContain(t);
    for (const t of ["sets", "signature", "acknowledgement"]) expect(NF_JSON_TYPES.has(t as any)).toBe(true);
  });
  it("keeps a slider in range and on its step", () => {
    const s = sliderSpec({ min: 1, max: 10, step: 1 });
    expect(clampSlider(7.4, s)).toBe(7);
    expect(clampSlider(42, s)).toBe(10);
    expect(sliderSpec({ min: 5, max: 2 })).toMatchObject({ min: 1, max: 10 });
  });
  it("knows when each is answered", () => {
    expect(extraAnswered("signature", { agreed: true, name: "  " }, 0)).toBe(false);
    expect(extraAnswered("signature", { agreed: true, name: "Marc" }, 0)).toBe(true);
    expect(extraAnswered("acknowledgement", { agreed: true }, 0)).toBe(true);
    expect(extraAnswered("sets", [{ unit: "kg", weight: "", reps: "", rpe: "" }], 0)).toBe(false);
    expect(extraAnswered("sets", [{ unit: "kg", weight: "100", reps: "", rpe: "" }], 0)).toBe(true);
    expect(extraAnswered("image", null, 2)).toBe(true);
    expect(extraAnswered("short_text", "x", 0)).toBeNull();
  });
  it("reads a sets table and a signature as one plain line everywhere", () => {
    expect(extraAnswerText("sets", [{ weight: "140", unit: "kg", reps: "3", rpe: "8" }, { reps: "10" }])).toBe("140 kg × 3 @ 8, 10 reps");
    expect(formAnswerText({ question_id: "q", value_json: [{ weight: "100", unit: "lb", reps: "5" }] })).toBe("100 lb × 5");
    expect(formAnswerText({ question_id: "q", value_json: { agreed: true, name: "Jen" } })).toBe("Signed by Jen");
    expect(formAnswerText({ question_id: "q", value_json: { agreed: true } })).toBe("Agreed");
  });
  it("starts a sets table on its rows", () => {
    expect(setRowsFor(null, { rows: 3, row_label: "Top" }, "lb")).toHaveLength(3);
    expect(setRowsFor(null, { rows: 99 }, "kg")).toHaveLength(12);
    expect(setRowsFor([{ weight: 100, unit: "lb", reps: 5 }], {}, "kg")[0]).toMatchObject({ weight: "100", unit: "lb", reps: "5" });
  });
  it("summarises a slider like a rating, on its own scale", () => {
    const s = summarizeQuestion(
      { id: "q", label: "Energy", question_type: "slider", options: [], validation: { max: 5 } } as any,
      [{ name: "A", clientId: "c1", submissionId: "s1", at: "", answers: [{ question_id: "q", value_number: 4 }] } as any],
    );
    expect(s).toMatchObject({ kind: "numbers", average: 4 });
    expect((s as any).scale).toHaveLength(5);
  });
});

describe("template gallery", () => {
  it("covers every category with templates that use real question types", () => {
    for (const c of GALLERY_CATEGORIES) expect(FORM_TEMPLATES.some((t) => t.category === c)).toBe(true);
    const keys = new Set<string>();
    for (const t of FORM_TEMPLATES) {
      expect(keys.has(t.key)).toBe(false);
      keys.add(t.key);
      if (t.link) continue;
      expect(t.questions.length).toBeGreaterThan(0);
      for (const q of t.questions) expect(NF_QUESTION_TYPES).toContain(q.question_type as any);
    }
  });
  it("points follow-up rules at the right copied question", () => {
    const t = FORM_TEMPLATES.find((x) => x.key === "weekly_checkin")!;
    let n = 0;
    const rows = templateQuestionRows(t, () => `id${n++}`);
    const follow = rows.find((r) => (r.conditional_logic as any).show_if);
    const target = (follow!.conditional_logic as any).show_if[0].question_id;
    expect(rows.find((r) => r.id === target)!.label).toBe("Any pain or injuries?");
    expect(rows.every((r, i) => r.order_index === i)).toBe(true);
  });
  it("reuses a live JF Effect form instead of making a second one", () => {
    const meet = FORM_TEMPLATES.find((t) => t.key === "meet_checklist")!;
    const prep = FORM_TEMPLATES.find((t) => t.key === "final_prep_lifts")!;
    const forms = [
      { id: "m", title: "Meet Day — Final Preparation Checklist", form_type: "meet_checklist", settings: {} },
      { id: "p", title: "Final prep", form_type: "check_in", settings: { lift_request: true } },
      { id: "old", title: "Old", form_type: "meet_checklist", settings: {}, archived: true },
    ];
    expect(existingFor(meet, forms)?.id).toBe("m");
    expect(existingFor(prep, forms)?.id).toBe("p");
    expect(existingFor(FORM_TEMPLATES.find((t) => t.key === "testimonial")!, forms)).toBeNull();
  });
  it("searches and filters by category", () => {
    expect(galleryGroups("waiver").flatMap((g) => g.templates.map((t) => t.key))).toEqual(["waiver"]);
    expect(galleryGroups("", "Nutrition").map((g) => g.category)).toEqual(["Nutrition"]);
  });
});

describe("wiring", () => {
  it("remembers the dashboard view, grid by default", () => {
    expect(parseFormsView(null)).toBe("grid");
    expect(parseFormsView("list")).toBe("list");
    expect(parseFormsView("junk")).toBe("grid");
  });
  it("plays form videos in place and never behind a 'Watch lift video' button", () => {
    const prep = read("src/components/forms/prep-lift-review.tsx");
    expect(prep).not.toContain("Watch lift video");
    expect(prep).toContain("FormMediaStrip");
    expect(read("src/components/forms/form-responses.tsx")).toContain("<ResponseAnswers");
    expect(read("src/components/messages/messenger-checkin-card.tsx")).toContain("FormMediaStrip");
  });
  it("gives every full-screen video the same review controls", () => {
    expect(read("src/components/media-viewer-surface.tsx")).toContain("ReviewControls");
    expect(read("src/components/forms/form-media.tsx")).toContain("ReviewControls");
  });
  it("never lets 'Fix an answer' flatten a file, list or signature into text", () => {
    const src = read("src/components/clients/intake-answers-dialog.tsx");
    expect(src).toMatch(/NOT_EDITABLE = new Set\(\[[^\]]*"file"[^\]]*"signature"[^\]]*"checklist"/);
  });
  it("puts the Final Prep lift review on the athlete's competition file", () => {
    expect(read("src/components/competition/competition-tab.tsx")).toContain("<CompetitionPrepLifts");
  });
  it("final prep matches only a real final-prep request, never another lift request", () => {
    const prep = FORM_TEMPLATES.find((t) => t.key === "final_prep_lifts")!;
    const forms = [
      { id: "a", title: "Attempt Selection", settings: { lift_request: true } },
      { id: "f", title: "Final Prep Lift Review", settings: { lift_request: true } },
    ];
    expect(existingFor(prep, forms)?.id).toBe("f");
    expect(existingFor(prep, [forms[0]])).toBeNull();
  });
  it("keeps review notes within client_file_notes' allowed sources and a saved slider remembered", () => {
    const notes = read("src/components/forms/response-answers.tsx");
    expect(notes).toContain('source: "client_file"');
    expect(notes).toContain("quick_note_id: link");
    expect(read("src/components/forms/client-form-renderer.tsx")).toMatch(/"rating" \|\| q\.question_type === "slider"\) return prev\.value_number/);
  });
  it("never reads media off an old cached chat card and never spins on a file it can't sign", () => {
    expect(read("src/components/messages/messenger-checkin-card.tsx")).not.toMatch(/data\?\.media\.length/);
    const media = read("src/components/forms/form-media.tsx");
    expect(media).toContain("failedOf");
    expect(read("src/components/forms/prep-lift-review.tsx")).toContain('resolve: () => resolveLinkedLiftVideo(clip.ref ?? "", clientId)');
    expect(read("src/lib/form-lift-video.ts")).toContain("createSignedUrl(data[column], 60 * 60)");
  });
});
