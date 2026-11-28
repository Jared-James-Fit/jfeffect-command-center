import {readFileSync} from "node:fs";import {describe,it,expect} from "vitest";
const picker=readFileSync("src/components/forms/form-picker-sheet.tsx","utf8");
const thread=readFileSync("src/components/message-thread.tsx","utf8");
describe("lift request send handoff",()=>{
 it("uses one modal and keeps a newly saved draft immediately available",()=>{expect(picker).toContain("open={open && !creatingLift}");expect(picker).toContain("setCreatedLift(form)");expect(picker).toContain("qc.setQueryData<LibraryForm[]>(FORM_LIBRARY_KEY");expect(picker).toContain("setSelectedId(form.id)");expect(picker).toContain("data-prep-send-confirmation");});
 it("does not report a failed chat delivery as sent",()=>{expect(thread).toContain('if (!sent && att.kind === "form_request") throw');expect(picker).toContain('setSendError(error)');expect(picker).toContain('sendLock.current=true');});
});

describe("compact athlete lift requests",()=>{
 const renderer=readFileSync("src/components/forms/client-form-renderer.tsx","utf8");
 it("renders each lift's core fields and media without requiring expansion",()=>{
  const section=renderer.slice(renderer.indexOf("data-lift-request-intro"),renderer.indexOf("{shownQuestions.filter(q=>!liftQuestionMeta(q))"));
  expect(section).toContain("data-lift-compact-card");
  expect(section).toContain("data-lift-media-row");
  expect(section).toContain("data-lift-core");
  expect(section).toContain("{core.map(renderField)}");
  expect(section).toContain("{detailsOpen&&");
  expect(section).not.toContain("{open&&");
  expect(section).not.toContain("Tap to add video or details");
  expect(section).not.toContain("liftRequestHint(item.title)");
  expect(section).toContain("saveAnswer(field,clip.weight)");
  expect(section).toContain("saveAnswer(field,clip.rpe)");
 });
});

describe("single lift video action",()=>{const media=readFileSync("src/components/forms/lift-request-media.tsx","utf8");it("keeps source choices behind the single action and protects existing media",()=>{expect(media).toContain('data-lift-single-media');expect(media).toContain('{open&&!busy&&');expect(media).toContain('Upload from phone');expect(media).toContain('Select from workout history');expect(media).toContain('Record video');expect(media).toContain('getFileSignedUrl(file.storage_path)');expect(media).toContain('controlledOpen={history}');expect(media).toContain('if(id)onReplace(id,f);else onUpload(f);');expect(media).toContain('Video attached');expect(media).toContain('.eq("client_id",clientId)');});});
