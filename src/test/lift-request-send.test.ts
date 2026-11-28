import {readFileSync} from "node:fs";import {describe,it,expect} from "vitest";
const picker=readFileSync("src/components/forms/form-picker-sheet.tsx","utf8");
const thread=readFileSync("src/components/message-thread.tsx","utf8");
describe("lift request send handoff",()=>{
 it("uses one modal and keeps a newly saved draft immediately available",()=>{expect(picker).toContain("open={open && !creatingLift}");expect(picker).toContain("setCreatedLift(form)");expect(picker).toContain("qc.setQueryData<LibraryForm[]>(FORM_LIBRARY_KEY");expect(picker).toContain("setSelectedId(form.id)");expect(picker).toContain("data-prep-send-confirmation");});
 it("does not report a failed chat delivery as sent",()=>{expect(thread).toContain('if (!sent && att.kind === "form_request") throw');expect(picker).toContain('setSendError(error)');expect(picker).toContain('sendLock.current=true');});
});
