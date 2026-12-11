import { afterEach, describe, expect, it, vi } from "vitest";
import { linkSigningKey } from "@/lib/link-signing-key.server";

afterEach(() => vi.unstubAllEnvs());

describe("link signing key", () => {
  it("prefers the preserved key, so links signed before the backend move keep verifying", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "new-service-key");
    vi.stubEnv("LINK_SIGNING_KEY", "old-service-key");
    expect(linkSigningKey()).toBe("old-service-key");
  });

  it("falls back to the service key exactly as before when nothing is preserved", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    vi.stubEnv("LINK_SIGNING_KEY", "");
    expect(linkSigningKey()).toBe("service-key");
  });
});
