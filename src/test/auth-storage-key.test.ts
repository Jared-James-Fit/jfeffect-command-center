import { describe, expect, it } from "vitest";
import { AUTH_STORAGE_KEY } from "@/integrations/supabase/client";

describe("auth storage key", () => {
  it("matches the key supabase-js derives for the original project, so no one is signed out today", () => {
    const url = "https://ojrsinmwkqfuukfmtryx.supabase.co";
    expect(AUTH_STORAGE_KEY).toBe(`sb-${new URL(url).hostname.split(".")[0]}-auth-token`);
  });

  it("keeps the shape the session-hint and auth helpers scan for", () => {
    expect(AUTH_STORAGE_KEY.startsWith("sb-")).toBe(true);
    expect(AUTH_STORAGE_KEY.endsWith("-auth-token")).toBe(true);
  });
});
