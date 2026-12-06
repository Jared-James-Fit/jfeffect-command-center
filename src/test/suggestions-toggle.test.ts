import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
const { LoadSuggestionsChip, LoadSuggestionsNudge, LoadSuggestionsDone, LoadSuggestionsDoneNote, nextTimeWhy } = await import("@/components/workout-day/load-suggestion-card");
const wdv = readFileSync("src/components/workout-day/WorkoutDayView.tsx", "utf8");

describe("suggestions: a switch on every exercise card, one state for the workout, off by default", () => {
  it("the chip is a switch that starts off", () => {
    const html = renderToStaticMarkup(createElement(LoadSuggestionsChip));
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain("Suggest");
  });

  it("lives in each card that can suggest, not at the top of the workout", () => {
    // the chip turns them on (in Suggested's half of the strip); once on, Suggested's explanation and the card's ⋯ turn them off
    // (a coach's % has its planned weight there instead: PlannedLoadCell)
    expect(wdv).toMatch(/const right = plannedView\s*\? \(done \|\| readonly \? null : <PlannedLoadCell view=\{plannedView\} onApply=\{[^}]+\} autoFillUpcomingSets=\{autoFillUpcomingSets\} \/>\)\s*: canSuggest && !readonly && !showSuggestionCard/);
    expect(wdv).toContain("<LoadSuggestionsChip highlight={!!suggestNudge} />");
    expect(wdv).toContain('{showSuggestionCard ? "Turn off weight suggestions" : "Suggest weights"}');
    const card = readFileSync("src/components/workout-day/load-suggestion-card.tsx", "utf8");
    expect(card).toContain('data-testid="load-suggestions-off"');
    expect(card).toContain('data-testid="load-range"');
    expect(wdv).not.toContain("LoadSuggestionsToggle");
    expect(wdv).toContain(": showSuggestionCard && loadModel && loadPlan");
    expect(wdv).not.toContain("suggested={!readonly && !isConfirmed && isNextSet");
  });

  it("a finished card shows how today ran instead of a stale range", () => {
    expect(wdv).toContain("const done = openSetCount === 0 && workedToday;");
    expect(renderToStaticMarkup(createElement(LoadSuggestionsDoneNote, { own: 1.034 }))).toContain("3% above your usual");
    expect(renderToStaticMarkup(createElement(LoadSuggestionsDoneNote, { own: 0.995 }))).toContain("right on your usual");
    // Never blank while Suggest is on: done, plus where to start next time.
    const bare = renderToStaticMarkup(createElement(LoadSuggestionsDoneNote, { own: null }));
    expect(bare).toContain("All sets in");
    expect(bare).not.toContain("your usual");
    const next = renderToStaticMarkup(createElement(LoadSuggestionsDone, {
      own: null, next: { low: 47.5, high: 52.5, target: 50, unit: "lb" }, plan: { reps: 15, rpe: 9.5 },
    }));
    expect(next).toContain(">Next time<");
    expect(next).toMatch(/50(<!-- -->)? (<!-- -->)?lb/);
    expect(next).toMatch(/15(<!-- -->)? @ (<!-- -->)?9.5/);
    expect(wdv).toContain("<LoadSuggestionsDone next={nextTimeHint} plan={nextTimeHint?.progression ? null : loadPlan} />");
    expect(wdv).toContain("<LoadSuggestionsDoneNote own={dayRead?.own ?? null} next={nextTimeHint} plan={loadPlan} today={todayRead} />");
  });

  it("says why next time's number moved: the change and how the sets felt vs the plan", () => {
    const plan = { reps: 7, rpe: 5 };
    const next = (target: number) => ({ low: target, high: target, target, unit: "lb" as const });
    expect(nextTimeWhy(next(240), { load: 235, rpe: 4 }, plan)).toBe("+5 lb · felt easier than planned (RPE 4 vs 5)");
    expect(nextTimeWhy(next(235), { load: 235, rpe: 5 }, plan)).toBe("Same weight · right on RPE 5");
    expect(nextTimeWhy(next(230), { load: 235, rpe: 6 }, plan)).toBe("−5 lb · felt harder than planned (RPE 6 vs 5)");
    expect(nextTimeWhy(next(235), { load: 235, rpe: 4.33 }, plan)).toBe("Same weight · felt a bit easier than planned (RPE 4.5 vs 5)");
    expect(nextTimeWhy(next(240), { load: 235, rpe: null }, plan)).toBe("+5 lb");
    const html = renderToStaticMarkup(createElement(LoadSuggestionsDoneNote, { own: null, next: next(240), plan, today: { load: 235, rpe: 4 } }));
    expect(html).toContain('data-testid="load-next-why"');
  });

  it("is a per-device UI preference with a safe fallback", async () => {
    const mod = await import("@/lib/load-suggestion-visibility");
    const store = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
    mod.setShowLoadSuggestions(true);
    expect(store.get("jf.workout.showLoadSuggestions")).toBe("1");
    mod.setShowLoadSuggestions(false);
    expect(store.get("jf.workout.showLoadSuggestions")).toBe("0");
    vi.stubGlobal("window", { localStorage: { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } } });
    expect(() => mod.setShowLoadSuggestions(true)).not.toThrow();
    vi.unstubAllGlobals();
  });
});

describe("try-it nudge: until tried once, once per app load, never in coach preview", () => {
  it("offers Try it and Not now", () => {
    const html = renderToStaticMarkup(createElement(LoadSuggestionsNudge, { onDismiss() {} }));
    expect(html).toContain("New: live weight suggestions");
    expect(html).toContain("Try it");
    expect(html).toContain('aria-label="Not now"');
  });

  it("tried is stored server-side; Not now lasts until the app reloads", async () => {
    const mod = await import("@/lib/load-suggestion-visibility");
    expect(mod.LOAD_SUGGESTIONS_TRIED_KEY).toBe("load_suggestions_tried");
    expect(mod.suggestionsNudgeDismissed()).toBe(false);
    mod.dismissSuggestionsNudgeForNow();
    expect(mod.suggestionsNudgeDismissed()).toBe(true);
    expect(wdv).toContain("queryFn: () => hasSeenFeature(suggestUserId!, LOAD_SUGGESTIONS_TRIED_KEY)");
    expect(wdv).toContain("void markFeatureSeen(suggestUserId, LOAD_SUGGESTIONS_TRIED_KEY);");
    expect(wdv).toContain("const suggestUserId = !isImpersonating ? authUser?.id ?? null : null;");
  });

  it("shows on one card only: the first that can suggest", () => {
    expect(wdv).toContain("((rows as any[]).find((r) => suggestEligible.includes(r.id))?.id ?? null)");
    expect(wdv).toContain("suggestNudge={suggestNudgeRowId === r.id ? hideSuggestNudge : null}");
  });
});
