import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({}), storage: { from: () => ({}) }, auth: { getUser: async () => ({ data: { user: null } }) } } }));
vi.mock("@tanstack/react-router", () => ({ Link: (p: any) => <a href="#">{p.children}</a>, useNavigate: () => () => {} }));

import { FormThumb } from "@/components/forms/form-thumb";
import { FormMediaStrip } from "@/components/forms/form-media";
import { AcknowledgementInput, SetsInput, SliderInput, TimeInput } from "@/components/forms/extra-field-inputs";
import { RelatedRecords } from "@/components/forms/response-answers";
import { ChecklistAnswers, computeFormReadiness } from "@/components/forms/readiness-view";

const wrap = (el: React.ReactElement) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{el}</QueryClientProvider>);

describe("new form components render", () => {
  it("shows the full categorized checklist inline without an extra click, while compact contexts stay folded", () => {
    const questions = [{ id: "gear", label: "Clothing and equipment", question_type: "checklist", required: true, options: ["Singlet", "Belt", "Wrist wraps", "Knee sleeves"], validation: { ready_label: "Packed" }, conditional_logic: null, order_index: 0 }];
    const answers = [{ question_id: "gear", value_text: null, value_number: null, value_json: [{ key: "singlet", label: "Singlet", state: "ready" }, { key: "belt", label: "Belt", state: "need" }, { key: "wrist-wraps", label: "Wrist wraps", state: "na" }] }];
    const data = { ...computeFormReadiness({}, questions, answers), questions, updatedAt: null, submittedAt: null };
    const html = wrap(<ChecklistAnswers data={data} inline />);
    for (const label of ["Checklist responses", "Clothing and equipment", "Singlet", "Packed", "Still need", "N/A", "Not marked"]) expect(html).toContain(label);
    expect(html).not.toContain("Every item");
    const compact = wrap(<ChecklistAnswers data={data} />);
    expect(compact).toContain("Every item");
    expect(compact).not.toContain("Singlet");
  });
  it("draws a form's first questions as its preview", () => {
    const html = wrap(<FormThumb title="Weekly check-in" questions={[{ label: "Energy", question_type: "slider" }, { label: "Goal", question_type: "single_choice", options: ["Strength", "Muscle"] }]} />);
    expect(html).toContain("Weekly check-in");
    expect(html).toContain("Strength");
  });
  it("shows a video tile with its play button and expand, a document as a card", () => {
    const html = wrap(
      <FormMediaStrip
        items={[
          { key: "v", kind: "video", name: "squat.mov", source: { bucket: "form-uploads", path: "a/b.mov" }, caption: { title: "Squat", lines: ["140 kg × 3 @ RPE 8"] } },
          { key: "d", kind: "pdf", name: "plan.pdf", source: { bucket: "form-uploads", path: "a/c.pdf" }, caption: { title: "Plan", lines: [] } },
        ]}
      />,
    );
    expect(html).toContain("data-form-media-video");
    expect(html).toContain("Play Squat");
    expect(html).toContain("Open Squat full screen");
    expect(html).toContain("plan.pdf");
  });
  it("renders the newer inputs", () => {
    expect(wrap(<SliderInput validation={{ min: 1, max: 5, min_label: "Low" }} value={3} readOnly={false} label="Energy" onChange={() => {}} />)).toContain("Low");
    expect(wrap(<SetsInput validation={{ rows: 2 }} value={null} readOnly={false} unit="kg" onChange={() => {}} />)).toContain("Add a set");
    expect(wrap(<AcknowledgementInput value={{ agreed: true, at: "" }} readOnly={false} label="I agree" onChange={() => {}} />)).toContain("Agreed");
    expect(wrap(<TimeInput value="07:30" readOnly={false} onChange={() => {}} />)).toContain("07:30");
  });
  it("links a competition form to the athlete's competition tab", () => {
    const html = wrap(<RelatedRecords clientId="c" formType="meet_checklist" title="Meet Day checklist" />);
    expect(html).toContain("Competition");
  });
});
