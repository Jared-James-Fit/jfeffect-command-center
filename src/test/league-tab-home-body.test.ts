import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clientBottomNav, clientNav } from "@/lib/admin-nav";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const home = read("src/routes/_authenticated/portal/index.tsx");
const card = read("src/components/portal/athlete-level-card.tsx");
const board = read("src/components/portal/strength-board.tsx");
const recap = read("src/components/portal/league-recap.tsx");
const hub = read("src/components/community/league-hub.tsx");
const screen = read("src/components/community/community-screen.tsx");
const crew = read("src/components/community/crew-list.tsx");

describe("the first tab is Crew: the feed and the rankings in one place", () => {
  it("the first tab says Crew, and the menu finds it by any name", () => {
    const first = clientBottomNav[0];
    expect(first).toMatchObject({ to: "/portal/community", label: "Crew" });
    const menu = clientNav.find((i) => i.to === "/portal/community");
    expect(menu?.label).toBe("Crew");
    expect(menu?.keywords).toEqual(expect.arrayContaining(["league", "leaderboard", "rankings", "community", "feed", "crew", "members"]));
  });
  it("one bar, no Feed · Rankings · You toggle: Rankings is the third tab in the bar (Crew · Following · Rankings), Activity the heart, you your photo", () => {
    expect(screen).not.toContain('aria-label="Crew view"');
    expect(screen).toContain("<RankingsHub />");
    // Rankings is a tab under the same bar as the feed, never a page with ‹ back
    // (a post on its own screen has its own ‹ back bar first: post-open.ts)
    expect(screen).toContain(') : scope.kind === "feed" || scope.kind === "rankings" ? (');
    expect(screen).toContain('tab={scope.kind === "rankings" ? "rankings" : feedTab}');
    expect(screen).not.toContain('<CrewBar label="Rankings"');
    expect(read("src/components/community/activity-heart.tsx")).toContain('aria-label={unread ? "Activity, new" : "Activity"}');
    // Find athletes (the members directory) opens from Activity's search or the top bar, and goes back where it came from
    expect(screen).toContain('const PARENT: Partial<Record<Tab, Tab>> = { activity: "feed", members: "feed", manage: "feed" };');
    expect(screen).toContain('const parent = scope.kind === "members" ? discoverBack : PARENT[scope.kind as Tab];');
    expect(read("src/components/community/crew-activity.tsx")).toContain('aria-label="Find people"');
    expect(crew).toContain("data-crew-me");
    expect(screen).toContain('onOpenMe={previewOnly ? undefined : () => go({ kind: "you" })}');
  });
  it("opens on the Feed; ranking links land on Rankings (Monthly or Strength)", () => {
    expect(screen).toContain('if (rankingsFromHash()) return { kind: "rankings" };');
    expect(screen).toContain('return { kind: "feed" };');
    // the link reader is its own module (Crew reads a link without loading the Rankings tab)
    expect(read("src/lib/rankings-hash.ts")).toContain('return /(rankings|league)=strength/.test(hash) ? "strength" : "monthly";');
    expect(hub).toContain("export { rankingsFromHash, type RankingsBoard };");
    expect(read("src/components/community/share-composer.tsx")).toContain('navigate({ to: "/portal/community", hash: "feed" })');
    expect(read("src/components/community/use-workout-studio.ts")).toContain('navigate({ to: "/portal/community", hash: "feed" })');
    expect(read("src/lib/push/app-events.server.ts")).toContain('url: () => "/portal/community#feed"');
  });
  it("only the feed clears the new-posts count (opening on Rankings doesn't)", () => {
    expect(screen).toContain('if (markedRef.current || !ranked.isSuccess || scope.kind !== "feed") return;');
  });
  it("a profile's back button returns to the tab you came from", () => {
    expect(screen).toContain('{TAB_LABEL[youAsPage ? "feed" : tab]}');
    expect(screen).toContain("const tab: Tab = view.kind === \"author\" ? view.from : view.kind;");
  });
  it("+ (post, meal, lock in, workout, write) is the bar's first button, Instagram's spot", () => {
    expect(screen).toContain('<BarButton label="Create a post" onClick={begin} data-crew-create>');
    expect(read("src/components/community/share-workout-picker.tsx")).toContain("aria-label={labelClassName ? label : undefined}");
  });
});

describe("Rankings", () => {
  it("Monthly and Strength: one board at a time, never stacked", () => {
    expect(hub).toContain('["monthly", "Monthly League"],\n  ["strength", "Hall of Strength"],');
    expect(hub).toContain("{BOARD_TABS.map(([k, label]) => (");
    expect(hub).toContain('board === "strength" ? (');
    expect(hub).toContain("<StrengthBoardSlide initialMode={opened.view?.mode} initialDivision={opened.view?.division} audience={audience} />");
    expect(hub).toContain("<AthleteLevelCard clientId={client.id}");
  });
  it("one Live mark, beside the days left on the month's board (not in the tabs); scoring rules folded under the board", () => {
    // the tabs are just the switch: nothing loud beside them
    expect(hub).not.toContain("<LiveMark");
    // the app's shared live indicator, once, and only while the month is open
    expect(card.match(/<LiveMark /g)?.length).toBe(1);
    expect(card).toContain("{!me?.month_closed && <><LiveMark size={6}>Live</LiveMark>");
    expect(card).not.toContain("animate-ping");
    expect(card).toContain("How points work");
    expect(card.match(/How to earn points/g)).toBeNull();
  });
  it("the Monthly board is titled by the month (October League), with the days left", () => {
    expect(card).toContain("{monthName(monthStart)} League");
    expect(card).toContain("{monthClockLabel(finalWeek)}");
  });
  it("Monthly: only the Top 10 (and you, if you're below it), never the whole roster; no record pills by names; every row opens that athlete", () => {
    expect(card).toContain("const SHOWN = 10;");
    expect(card).toContain("[...shown, ...(meBelow ? [meBelow] : [])]");
    expect(card).not.toContain("Show all");
    expect(card).not.toContain("RecordBadges");
    // last month's final standings: the same Top 10
    expect(card).toContain("{listed.map((r) => (");
    expect(card).toContain("onOpen={() => openAthlete(r.client_id)}");
    expect(card).toContain('hideCloseButton={sheet?.kind === "athlete"}');
    expect(card).not.toContain("View Rankings");
  });
  it("Strength: Top 10 on the page, Show all expands inline, Meets only is one toggle; no View Rankings", () => {
    expect(board).toContain("pickBoard(data, mode, lift, division, showAll ? Infinity : TOP)");
    expect(board).toContain('{showAll ? "Show top 10" : `Show all ${count} athletes`}');
    expect(board).toContain('aria-label="Record source"');
    expect(board).toContain("Gym PRs");
    expect(board).toContain("Meet PRs");
    const slide = board.slice(board.indexOf("export function StrengthBoardSlide("), board.indexOf("function KingTile("));
    expect(slide).not.toContain("View Rankings");
  });
  it("everything still opens: athlete details, careers, recap story", () => {
    expect(card).not.toContain('setOpen("levels")');
    expect(board).toContain("if (career) return <PowerliftingCareer athleteId={career} />;");
    expect(recap).toContain("You finished ${ordinal(recap.me.rank)}");
    expect(recap).toContain("<LeagueRecapStory recap={recap} open={open} onClose={() => setOpen(false)} />");
  });
  it("Logging Level is gone from the client app (its points still feed Milestones)", () => {
    expect(card).not.toContain("Logging Level</span>");
    expect(card).not.toContain("LevelsView");
    // Milestones: a row under the board (one tap away), not inside it
    expect(card).toContain('<MyAchievementsRow catalog={catalog} earned={earned} metrics={stats} variant="row" />');
    expect(card.indexOf("<MyAchievementsRow")).toBeGreaterThan(card.indexOf("final standings <ChevronRight"));
    expect(card.indexOf("<MyAchievementsRow")).toBeLessThan(card.indexOf("<HowPointsWork />"));
    expect(read("src/components/records/workout-points-card.tsx")).not.toContain("TrendingUp");
  });
  it("new-milestone reveals pop on Home, once (not again on Rankings)", () => {
    expect(home).toContain("{client?.id && <LevelCelebrations clientId={client.id} />}");
    expect(card).toContain("export function LevelCelebrations(");
    // only LevelCelebrations shows them
    expect(card.match(/<AchievementCelebrations /g)?.length).toBe(1);
  });
});

describe("Home: what you do today, then one card each for Bodyweight, Water and Progress", () => {
  it("the three cards follow each other (no tabs to find them); the standings left Home", () => {
    expect(home).not.toContain("<SwipeCards");
    const order = ["<BodyweightSummaryCard", "<HomeWaterCard", "<ProgressSummaryCard"].map((x) => home.indexOf(x));
    expect(order.every((i) => i > home.indexOf('aria-label="Progress"'))).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(home).not.toContain("<AthleteLevelCard");
    expect(home).not.toContain("<StrengthBoardSlide");
    expect(home).not.toContain("<HomeLeaguePreviews");
  });
  it("billing, agreements and account aren't repeated on Home (they're in the menus)", () => {
    expect(home).not.toContain("ManageAccordion");
    expect(home).not.toContain('title="Manage"');
  });
});

