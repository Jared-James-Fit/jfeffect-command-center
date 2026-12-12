import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { stepWeek } from "@/lib/workouts/week-layout";
import { WeekNav, WeekStrip } from "@/components/workouts/week-strip";
import { localStartOfToday, toLocalISO } from "@/lib/today";
import { addDays } from "date-fns";

/**
 * Dec 12 2026: the Workouts week is always the horizontal Monday–Sunday calendar,
 * for every account (clients, members, View as). The vertical list option is gone,
 * and a list saved on someone's account before is ignored.
 */
const read = (p: string) => readFileSync(p, "utf8");
const page = read("src/components/workouts/WorkoutsExperience.tsx");

describe("the week is always the horizontal calendar", () => {
  it("has no list layout and no layout setting", () => {
    expect(existsSync("src/components/workouts/week-split-view.tsx")).toBe(false);
    expect(page).not.toContain("WeekSplitView");
    expect(page).not.toContain("data-week-layout-switch");
    expect(page).not.toContain("workoutsWeek");
    expect(page).not.toContain("weekLayout");
    expect(read("src/components/workouts/week-strip.tsx")).not.toContain("WeekLayoutToggle");
  });
  it("the page draws the nav once, the calendar without its own arrows, the card right under", () => {
    expect(page).toMatch(/<WeekNav[\s\S]{0,300}onOpenMonth=/);
    expect(page).toMatch(/<WeekStrip[\s\S]{0,300}nav=\{false\}/);
    expect(page).toContain('data-workouts-week="calendar"');
    expect(page).toMatch(/<div ref=\{dayCardRef\}[^>]*data-workouts-day>\s*<SelectedDayList/);
  });
});

describe("week navigation", () => {
  const today = new Date(2026, 10, 25); // Wed
  it("lands on today whenever it comes back to the current week", () => {
    expect(toLocalISO(stepWeek(new Date(2026, 11, 3), -1, today))).toBe("2026-11-25");
    expect(toLocalISO(stepWeek(new Date(2026, 10, 16), 1, today))).toBe("2026-11-25");
    expect(toLocalISO(stepWeek(new Date(2026, 11, 6), -1, new Date(2026, 10, 23)))).toBe("2026-11-23");
  });
  it("keeps the weekday on any other week", () => {
    expect(toLocalISO(stepWeek(today, 1, today))).toBe("2026-12-02");
    expect(toLocalISO(stepWeek(today, -1, today))).toBe("2026-11-18");
    expect(toLocalISO(stepWeek(new Date(2026, 11, 10), -1, today))).toBe("2026-12-03");
  });
  it("one nav: the dates, the week's done count, Today once off it", () => {
    const html = renderToStaticMarkup(
      createElement(WeekNav, { selectedDate: localStartOfToday(), onSelectDate: () => {}, progress: { done: 2, planned: 4 } }),
    );
    expect(html).toContain('aria-label="Previous week"');
    expect(html).toContain('aria-label="Next week"');
    expect(html).toContain("2 of 4 done");
    expect(html).not.toContain("data-week-today");
    const off = renderToStaticMarkup(
      createElement(WeekNav, { selectedDate: addDays(localStartOfToday(), 14), onSelectDate: () => {} }),
    );
    expect(off).toContain("data-week-today");
    const month = renderToStaticMarkup(createElement(WeekNav, { selectedDate: localStartOfToday(), onSelectDate: () => {}, onOpenMonth: () => {} }));
    expect(month).toContain("data-open-month");
  });
});

describe("the calendar tells the days apart", () => {
  const today = localStartOfToday();
  const iso = toLocalISO(today);
  const item = { day: { id: "d1", title: "Squat & Bench" }, week: {}, block: {}, completion: null, scheduledDate: iso } as any;
  const byDate = new Map([[iso, [item]]]);
  const picked = addDays(today, today.getDay() === 0 ? -1 : 1);

  it("the picked day filled, today a ring, rest days quieter, no arrows of its own", () => {
    const html = renderToStaticMarkup(
      createElement(WeekStrip, { selectedDate: picked, onSelectDate: () => {}, byDate, flat: true, nav: false }),
    );
    expect(html).not.toContain('aria-label="Previous week"');
    expect(html).toMatch(/aria-pressed="true"[^>]*data-day="[^"]+"[^>]*data-rest="true"/);
    expect(html).toContain("bg-foreground text-background");
    expect(html).toContain("ring-1 ring-inset ring-foreground/40");
    expect((html.match(/data-rest="true"/g) ?? []).length).toBe(6);
  });
  it("a day nothing can be dragged from never reads as disabled", () => {
    expect(read("src/components/workouts/calendar-day-dnd.tsx")).toContain("...(canDrag ? drag.attributes : {}),");
  });
});
