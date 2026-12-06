import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EditorReview } from "@/components/program-ai/editor-review";
import { TurnView } from "@/components/program-ai/edit-with-ai";
import { editorPlaces, liveEditorTarget, reviewChanges } from "@/lib/program-ai/editor-handoff";
import type { ResolvedChange } from "@/lib/program-ai/types";

vi.mock("@tanstack/react-router", async original => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  Link: ({ children, params, search }: any) => <a href={`/admin/blocks/${params.blockId}?${new URLSearchParams(search)}`}>{children}</a>,
}));

const suggestion: ResolvedChange = {
  id: "effort", title: "Cap the squat at RPE 7", why: "Keep room to progress.", basis: "speculative",
  evidence: [], ok: true, issues: [], touched: { workouts: 1, exercises: 1, weeks: ["Week 2"] }, ops: [],
  days: [{ ref: "B1W2D1", label: "Week 2 · Squat", kind: "changed", minutesBefore: null, minutesAfter: null,
    editorLocation: { blockId: "block", weekId: "week", dayId: "day", rowId: "row" },
    rows: [{ kind: "changed", before: "Back Squat · 3 × 5", after: "Back Squat · 3 × 5 @RPE 7 · Hold your depth." }] }],
};
const base = { id: "edit", instruction: "Review powerlifting prescriptions", status: "superseded", result: {
  planningOnly: true, changes: [], builderSuggestions: [suggestion], program: { blocks: [{ id: "block", ref: "B1", name: "Strength" }] },
} };
const weeks = [{ _dbId: "another-week" }, { _dbId: "week", days: [{ _dbId: "other" }, { _dbId: "day", rows: [{ _dbId: "other-row" }, { _dbId: "row" }] }] }];

describe("specialist program editor handoff", () => {
  it("keeps manual IDs out of Apply for new, mixed and older client reviews", () => {
    expect(reviewChanges(base, true)).toEqual({ writable: [], manual: [suggestion] });
    const safe = { ...suggestion, id: "metadata" };
    expect(reviewChanges({ ...base, result: { changes: [safe, suggestion], builderChangeIds: ["effort"] } }, true))
      .toEqual({ writable: [safe], manual: [suggestion] });
    const legacy = { ...base, result: { changes: [suggestion] } };
    expect(reviewChanges(legacy, true).writable).toEqual([]);
    expect(reviewChanges({ ...legacy, instruction: "Optimize this program" }, true).writable).toEqual([]);
    expect(reviewChanges(legacy, false).writable).toEqual([suggestion]);
    expect(reviewChanges({ ...legacy, status: "applied", applied_changes: ["effort"] }, true).manual).toEqual([]);
  });

  it("finds the real workout after a reorder, and leaves a removed exercise unfocused", () => {
    const [place] = editorPlaces(base, suggestion);
    expect(liveEditorTarget(place, weeks)).toEqual({ blockIndex: 0, week: 1, day: 1, row: 1, view: "day" });
    expect(liveEditorTarget({ ...place, rowId: "gone" }, weeks)).toBeNull();
    const old = { ...suggestion, days: suggestion.days.map(d => ({ ...d, editorLocation: undefined })) };
    const [legacy] = editorPlaces({ ...base, result: { ...base.result, refs: { B1W2D1E2: "row" } } }, old);
    expect(liveEditorTarget(legacy, weeks)?.row).toBe(1);
  });

  it("opens a client suggestion in the editor and displays the exact saved note beside the workout", () => {
    const view = renderToStaticMarkup(<TurnView turn={base} latest picked={new Set()} onToggle={vi.fn()} onUndo={vi.fn()}
      undoing={false} onRetry={vi.fn()} onRemember={vi.fn()} savedRules={new Set()} target={{ kind: "client", clientId: "client" }} />);
    expect(view).toContain("Open in program editor");
    expect(view).toContain("cleoReview=edit");
    expect(view).not.toContain('role="checkbox"');
    const qc = new QueryClient();
    qc.setQueryData(["program-editor-suggestion", "client", "edit"], base);
    const panel = (blockId: string) => renderToStaticMarkup(<QueryClientProvider client={qc}><EditorReview clientId="client"
      blockId={blockId} reviewId="edit" changeId="effort" part={0} weeks={weeks} /></QueryClientProvider>);
    expect(panel("block")).toContain("Hold your depth.");
    expect(panel("block")).toContain("Show workout");
    expect(panel("different-block")).not.toContain("Hold your depth.");
  });
});
