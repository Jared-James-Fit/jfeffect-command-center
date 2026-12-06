import { beforeEach, describe, expect, it, vi } from "vitest";
import { savePostReading, loadPostReadingCohort } from "@/lib/post-reading.server";

type DbRow = Record<string, any>;
const state = vi.hoisted(() => ({
  rows: new Map<string, DbRow>(),
  staff: false,
  caption: "Add this to the next session.",
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      const q: any = {
        select: () => q, eq: () => q, in: () => q, gt: () => q, not: () => q, gte: () => q, is: () => q, order: () => q, limit: () => q,
        upsert: (rows: DbRow[], options: any) => {
          expect(options).toEqual({ onConflict: "id", ignoreDuplicates: true });
          rows.forEach((r) => state.rows.set(r.id, r));
          return { error: null };
        },
        then(resolve: any) {
          const data = table === "media_activity_events" ? [...state.rows.values()] :
            table === "community_posts" ? [{ ...lesson(), series_data: { ...lesson().series_extra, deck: lesson().deck }, series_extra: undefined, deck: undefined }] :
            table === "user_roles" && state.staff ? [{ user_id: "staff-login" }] : [];
          resolve({ data, error: null });
        },
      };
      return q;
    },
  },
}));

function lesson() {
  return {
    id: "post", series: "lesson", created_at: new Date().toISOString(), caption: state.caption,
    series_extra: { track: "hypertrophy" }, deck: { slides: [{ type: "cover", title: "One session" }, { type: "takeaway", title: "Two sets" }], caption: state.caption },
  };
}

function caller(visible = true) {
  return { rpc: (name: string) => name === "community_post"
    ? { data: visible ? lesson() : null, error: visible ? null : "not visible" }
    : { data: "reader", error: null } } as any;
}

describe("Crew reading storage", () => {
  beforeEach(() => {
    state.rows.clear();
    state.staff = false;
    state.caption = "Add this to the next session.";
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
  });

  it("merges concurrent marks across logins, exposes only counts, and resets the comparison after an edit", async () => {
    await Promise.all([
      savePostReading(caller(), "reader-login-a", "post", ["slide-1", "slide-2"]),
      savePostReading(caller(), "reader-login-b", "post", ["slide-2"]),
    ]);
    expect(state.rows.size).toBe(3);
    expect(JSON.stringify([...state.rows.values()])).not.toContain("reader");
    expect(await loadPostReadingCohort("bodybuilding")).toMatchObject([{ viewers: 1, second_slide: 1, finished: 1, slide_reach: [1, 1] }]);
    expect(await loadPostReadingCohort("anime")).toEqual([]);
    state.caption = "A fresh caption.";
    expect(await loadPostReadingCohort()).toEqual([]);
  });
  it("excludes linked staff and posts the signed-in reader cannot open", async () => {
    state.staff = true;
    await savePostReading(caller(), "personal-login", "post", ["slide-2"]);
    await expect(savePostReading(caller(false), "member", "post", ["slide-1"])).rejects.toThrow();
    expect(state.rows.size).toBe(0);
  });
});
