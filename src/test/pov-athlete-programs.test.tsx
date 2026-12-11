import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ProgramListCard } from "@/components/athlete-programs/program-list-card";
import { povProgram, povPrograms } from "@/lib/pov/athlete-programs.server";
import { FakeDb } from "./helpers/plan-fakes";

vi.mock("@tanstack/react-router", async (load) => ({ ...(await load<object>()), Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
const target = { sessionId: "session", clientId: "nicole-client", userId: "nicole" };
const base = { archived_at: null, hidden_at: null, title: "", updated_at: "2026-12-05", weeks: 4, days_per_week: 1, exercise_count: 1, save_count: 0, start_count: 0,
  days: [{ title: "Pull", exercises: [{ exercise_id: "lift" }] }], plan: null };
const programs = [
  { ...base, id: "mine", owner_id: "nicole", visibility: "private", title: "My running block" },
  { ...base, id: "actor", owner_id: "staff", visibility: "private", title: "Staff private draft" },
  { ...base, id: "visible", owner_id: "friend", visibility: "community", title: "Visible plan" },
  { ...base, id: "private-profile", owner_id: "private", visibility: "community", title: "Unfollowed private author" },
  { ...base, id: "blocked", owner_id: "block", visibility: "community", title: "Blocked author" },
  { ...base, id: "hidden", owner_id: "friend", visibility: "community", hidden_at: "2026-10-01", title: "Moderated" },
  { ...base, id: "archived", owner_id: "friend", visibility: "community", archived_at: "2026-10-01", title: "Archived" },
];
function fixture() {
  const store = new FakeDb({ athlete_programs: programs, exercises: [{ id: "lift", name: "Deadlift" }] });
  const db = { from: store.from.bind(store), rpc: vi.fn(async (fn, args) => ({
    data: fn === "community_main_account" ? args._user_id : { user_id: args._user_id, name: args._user_id }, error: null,
  })) };
  const caller = { rpc: vi.fn(async (fn, args) => {
    if (fn === "athlete_programs_browse") return { data: programs.map((row) => ({ ...row, day_titles: row.days.map((day) => day.title), author: { user_id: row.owner_id } })), error: null };
    expect(fn).toBe("admin_pov_crew_read");
    expect(args._session).toBe(target.sessionId);
    const userId = args._args._user_id;
    return { data: { author: { user_id: userId, name: userId }, blocked: userId === "block", can_see: userId !== "private" }, error: null };
  }) };
  return { db: db as any, caller: caller as any };
}

it("renders the selected member's own running private program and its real exercises", async () => {
  const { db, caller } = fixture();
  const cards = await povPrograms(db, caller, target, "mine", {});
  expect(cards.map((card) => card.id)).toEqual(["mine"]);
  const html = renderToStaticMarkup(<ProgramListCard program={cards[0]} showAuthor={false} running />);
  expect(html).toContain("My running block");
  expect(html).not.toContain("Staff private draft");
  const detail = await povProgram(db, caller, target, "mine");
  expect(detail).toMatchObject({ is_mine: true, can_moderate: false, days: [{ title: "Pull", exercises: [{ name: "Deadlift" }] }] });
});

it("shows only the Crew programs available to the selected member, including on direct links", async () => {
  const { db, caller } = fixture();
  const cards = await povPrograms(db, caller, target, "community", {});
  expect(cards.map((card) => card.id)).toEqual(["visible"]);
  const html = renderToStaticMarkup(<ProgramListCard program={cards[0]} />);
  expect(html).toContain("Visible plan");
  for (const id of ["actor", "archived", "hidden", "blocked", "private-profile"]) {
    expect(await povProgram(db, caller, target, id)).toBeNull();
  }
});
