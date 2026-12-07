import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import {
  applyPreparedTeamPhoto,
  readDraftTeamPhotos,
  saveDraftTeamPhoto,
} from "@/lib/team-profile-photo.server";

const state = vi.hoisted(() => ({ db: null as FakeDb | null }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.db;
  },
}));

beforeEach(() => {
  state.db = new FakeDb(
    {
      profiles: [
        { id: "team", avatar_url: null },
        { id: "client", avatar_url: "client/photo.jpg" },
      ],
      staff_invites: [{ id: "draft", redeemed_user_id: "team" }],
      coaches: [{ id: "coach", user_id: "team", profile_picture_url: "coach/avatar.jpg" }],
    },
    { app_settings: [["key"]] },
  );
});

describe("prepared team photos", () => {
  it("replaces or removes the photo on a draft with no login or email", async () => {
    await saveDraftTeamPhoto("draft", "draft/one.jpg");
    await saveDraftTeamPhoto("draft", "draft/two.jpg");
    expect(await readDraftTeamPhotos(["draft", "other"])).toEqual(
      new Map([["draft", "draft/two.jpg"]]),
    );
    await saveDraftTeamPhoto("draft", null);
    expect(await readDraftTeamPhotos(["draft"])).toEqual(new Map());
  });

  it("copies a draft photo only to the login that claimed it", async () => {
    await saveDraftTeamPhoto("draft", "draft/avatar.jpg");
    await applyPreparedTeamPhoto("staff", "draft", "client");
    await applyPreparedTeamPhoto("staff", "draft", "team");
    expect(state.db!.rows("profiles")).toEqual([
      { id: "team", avatar_url: "draft/avatar.jpg" },
      { id: "client", avatar_url: "client/photo.jpg" },
    ]);
  });

  it("keeps the coach's photo on activation and respects a later replacement on retries", async () => {
    await applyPreparedTeamPhoto("coach", "coach", "team");
    expect(state.db!.rows("profiles")[0].avatar_url).toBe("coach/avatar.jpg");
    state.db!.rows("profiles")[0].avatar_url = "team/new.jpg";
    await applyPreparedTeamPhoto("coach", "coach", "team");
    expect(state.db!.rows("profiles")[0].avatar_url).toBe("team/new.jpg");
  });
});
