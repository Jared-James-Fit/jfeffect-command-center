import { afterEach, describe, expect, it, vi } from "vitest";
import { linkSigningKey } from "@/lib/link-signing-key.server";
import { linkKeyState, preserveLinkKeyProblem } from "@/lib/secret-transfer.server";

const OLD = "https://ojrsinmwkqfuukfmtryx.supabase.co";
const NEW = "https://bxenedkkfefgfbenioei.supabase.co";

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

  it("reports its state without revealing a value", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k1");
    vi.stubEnv("LINK_SIGNING_KEY", "");
    expect(linkKeyState()).toBe("unset");
    vi.stubEnv("LINK_SIGNING_KEY", "k1");
    expect(linkKeyState()).toBe("same-as-service-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k2");
    expect(linkKeyState()).toBe("differs-from-service-key");
  });
});

describe("preserving the old service key", () => {
  const ok = { JF_DEPLOY_ENV: "production", SUPABASE_URL: OLD, SUPABASE_SERVICE_ROLE_KEY: "old" };

  it("is allowed only on production, on the old backend, once", () => {
    expect(preserveLinkKeyProblem(ok)).toBeNull();
    expect(preserveLinkKeyProblem({ ...ok, JF_DEPLOY_ENV: "staging" })).toMatch(/production/);
    expect(preserveLinkKeyProblem({ ...ok, JF_DEPLOY_ENV: undefined })).toMatch(/production/);
    expect(preserveLinkKeyProblem({ ...ok, SUPABASE_URL: NEW })).toMatch(/old backend/);
    expect(preserveLinkKeyProblem({ ...ok, SUPABASE_SERVICE_ROLE_KEY: "" })).toMatch(
      /no service key/,
    );
    expect(preserveLinkKeyProblem({ ...ok, LINK_SIGNING_KEY: "x" })).toMatch(/already set/);
  });
});
