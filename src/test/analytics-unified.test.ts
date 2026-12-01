import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8");
const dash = read("src/components/analytics/client-analytics-dashboard.tsx");

describe("one analytics experience for the coach and the athlete", () => {
  it("the coach's analytics page is the shared dashboard with the coach's extras, not a second set of charts", () => {
    const admin = read("src/routes/_authenticated/admin/client-programs.$clientId.analytics.tsx");
    expect(admin).toContain("<ClientAnalyticsDashboard");
    expect(admin).toMatch(/\n\s+coach\n/);
    expect(admin).not.toContain("LineChart");
    expect(admin).not.toContain("weeklyMuscleVolume");
    // back goes to the client's Training tab, where the coach came from
    expect(admin).toContain("backTo={clientTrainingHref(clientId)}");
    // the client profile's copy is the coach's too
    expect(read("src/route-pages/_authenticated/admin/clients.$id.tsx")).toMatch(/hideBodyweight\s+coach\s+\/>/);
    // and the athlete's own page isn't
    expect(read("src/routes/_authenticated/portal/workouts.analytics.tsx")).not.toMatch(/\bcoach\b\s*\n/);
  });

  it("exposes three clear destinations and routes older links to their relevant section", () => {
    for (const v of ['["overview", "Overview"]', '["strength", "Progress"]', '["recovery", "Recovery"]']) expect(dash).toContain(v);
    expect(dash).not.toContain('["training", "Training"]');
    expect(dash).not.toContain('["records", "Records"]');
    for (const v of ["training", "volume", "consistency", "calendar"]) expect(dash).toContain(v + ': "overview"');
    expect(dash).toContain('window.location.hash === "#recovery") return "recovery"');
    expect(dash).toContain('records: "strength"');
    expect(dash).toContain('lifetime: "strength"');
    expect(dash).toContain('label="Records & competitions"');
    expect(dash).toContain('data-training-muscles');
    expect(dash).toContain("detailed");
    expect(read("src/components/analytics/lift-progress-card.tsx")).toContain("(!bare || detailed)");
    for (const f of ["src/routes/_authenticated/portal/workouts.analytics.tsx", "src/routes/_authenticated/admin/client-programs.$clientId.analytics.tsx"]) {
      expect(read(f), f).toContain("onViewChange={(v) => navigate(");
      expect(read(f), f).toContain("viewFromSearch(search.view)");
    }
  });

  it("keeps primary analytics prominent and opens records through controlled state", () => {
    expect(dash).toContain('label="Records & competitions" open={recordsOpen} onOpenChange={setRecordsOpen}');
    expect(dash).toContain('if(v==="records")setRecordsOpen(true)');
    expect(dash).not.toContain('querySelector("details")');
    expect(dash).toContain('onSectionChange={setRecordSection}');
    expect(dash.indexOf('id="analytics-muscles"')).toBeLessThan(dash.indexOf('title="Training calendar"'));
    expect(dash).not.toContain('label="Training & recovery details"');
    expect(dash).not.toContain("<KpiStrip");
    expect(dash).not.toContain("<ConsistencyBlock");
    expect(dash).toContain('data-analytics-view="recovery"');
    const map = read("src/components/analytics/muscle-map.tsx");
    expect(map).toContain('label="Body map view"');
    expect(map).toContain("onMarkPick");
    expect(map).toContain("data-muscle-sheet");
    expect(map).not.toContain("Least trained priority");
    expect(map).toContain("Muscles trained");
    expect(map).toContain("r.cam.yaw += dx * 0.012");
    expect(map).toContain("r.cam.zoom = Math.max(1, Math.min(3.2");
    expect(map).toContain("data-analytics-recovery-reports");
    const calendar=read("src/components/analytics/performance-calendar.tsx");
    expect(calendar).toContain("Previous month");
    expect(calendar).toContain('aria-label="Calendar metric"');
    expect(calendar).toContain("planned days trained");
    expect(calendar).not.toContain("<ChipRow");
  });

  it("volume uses the shared training-load read without a Cleo observation card", () => {
    expect(dash).toContain("useTrainingLoad({");
    expect(dash).not.toContain("CleoObservationCard");
    expect(dash).not.toContain("pickObservation");
    expect(dash).not.toContain("useCleoAccess");
    expect(dash.indexOf("<PerformanceCalendar")).toBeGreaterThan(-1);
    expect(dash.indexOf('label="Recent workouts"')).toBeGreaterThan(dash.indexOf("<PerformanceCalendar"));
    expect(dash).toContain("<TrainingLoadSection");
    expect(dash).not.toContain("weeklyMuscleVolume");
    // squat · bench · deadlift sections only for someone who trains them; programming detail only for the coach
    expect(dash).toMatch(/\{hasPowerlifting &&(?:\s*\(|\s*<Segmented)/);
    expect(dash).toMatch(/\{coach && \(\s*<MoreDetail label="Programming detail \(coach\)">\s*<SectionErrorBoundary label="Powerlifting exposure">/);
  });

  it("a weekly number says what it divides by (this week so far, or a week's average)", () => {
    expect(dash).not.toContain("<KpiStrip");
    expect(dash).not.toContain('label="Sets in range"');
  });

  it("the Workouts Performance card is the one way in, drawn from the athlete's own training", () => {
    const card = read("src/components/performance-card.tsx");
    expect(card).toContain("data-analytics-entry");
    expect(card).toContain("data-performance-heatmap");
    expect(card).toContain("buildCalendar({");
    expect(card).not.toContain("See all analytics");
  });

  it("the block editor links straight to how the block is landing", () => {
    expect(read("src/routes/_authenticated/admin/blocks.$blockId.tsx")).toContain('search={{ filter: "exact_block", blockId, view: "training" } as any}');
  });
});


describe("compact body analytics on Workouts", () => {
  it("uses the shared interactive model with a single full analytics entry", () => {
    const workout = read("src/components/workouts/recovery-performance.tsx");
    const section = workout.slice(workout.indexOf("export function RecoveryPerformanceSection"), workout.indexOf("export function RecoveryDetail"));
    expect(section).toContain("<MuscleMap");
    expect(section).toContain("compact read={read}");
    expect(section).toContain("Estimated readiness");
    expect(section).toContain("Full analytics");
    expect(section).not.toContain("preview heightClass");
    expect(section).not.toContain("lifted this week");
    expect(section).toContain("resultsToLoadSets");
  });
  it("keeps secondary details optional and warnings visible without inferring current pain", () => {
    const map = read("src/components/analytics/muscle-map.tsx");
    expect(map).toContain("mx-auto w-full max-w-md");
    expect(map).toContain("h-[clamp(240px,36dvh,320px)]");
    expect(map).toContain("!compactControls && (");
    expect(map).toContain("data-analytics-recovery-reports");
    expect(map).toContain("inline onPick");
    expect(map).toContain("setHistoryOpen(true)");
    expect(map).toContain("setReadinessOpen(true)");
    expect(map).toContain('label:"Symptoms"');
    expect(map).not.toContain("Anatomy detail</summary>");
    expect(map).toContain('aria-label="Navigate anatomy"');
    expect(map).toContain("Expand body viewer");
    expect(map).toContain("slice(0,3)");
    expect(map).toContain("Past reports are not confirmation of current symptoms.");
    expect(map).toContain("data-recent-severe-report");
    expect(map).toContain("data-muscle-sheet");
  });
});
