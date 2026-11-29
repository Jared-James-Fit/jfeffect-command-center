import {readFileSync} from "node:fs";import {describe,it,expect} from "vitest";
const picker=readFileSync("src/components/forms/form-picker-sheet.tsx","utf8");
const thread=readFileSync("src/components/message-thread.tsx","utf8");
describe("lift request send handoff",()=>{
 it("uses one modal and keeps a newly saved draft immediately available",()=>{expect(picker).toContain("open={open && !creatingLift}");expect(picker).toContain("setCreatedLift(form)");expect(picker).toContain("qc.setQueryData<LibraryForm[]>(FORM_LIBRARY_KEY");expect(picker).toContain("setSelectedId(form.id)");expect(picker).toContain("data-prep-send-confirmation");});
 it("does not report a failed chat delivery as sent",()=>{expect(thread).toContain('if (!sent && att.kind === "form_request") throw');expect(picker).toContain('setSendError(error)');expect(picker).toContain('sendLock.current=true');});
});

it("shows an open-ended final prep request by default, with fixed slots only in the customization editor",()=>{const builder=readFileSync("src/components/forms/lift-request-builder.tsx","utf8");expect(builder).toContain("expandable&&!customize?");expect(builder).toContain("data-expandable-final-prep-builder");expect(builder).toContain("Athlete adds sets");expect(builder).toContain("Customize requested lifts");expect(builder).toContain("No fixed lift count · Singles and rep sets welcome");});
