import { describe, expect, it } from "vitest";
import { handoverSession, tokenIssuer } from "@/integrations/supabase/session-handover";

const b64url = (o: object) =>
  btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (claims: object) => `${b64url({ alg: "HS256" })}.${b64url(claims)}.sig`;
const OLD = "https://ojrsinmwkqfuukfmtryx.supabase.co";
const NEW = "https://bxenedkkfefgfbenioei.supabase.co";
const session = (iss: string, extra: object = {}) =>
  JSON.stringify({
    access_token: jwt({ iss: `${iss}/auth/v1`, sub: "u1" }),
    refresh_token: "r1",
    expires_at: 4102444800,
    user: { id: "u1" },
    ...extra,
  });

describe("session handover after the backend move", () => {
  it("reads the issuer from a base64url JWT", () => {
    expect(tokenIssuer(jwt({ iss: `${OLD}/auth/v1` }))).toBe(`${OLD}/auth/v1`);
    expect(tokenIssuer("not-a-jwt")).toBeNull();
    expect(tokenIssuer(undefined)).toBeNull();
    expect(tokenIssuer("a.@@@.c")).toBeNull();
  });

  it("changes nothing while the token comes from the current backend (today)", () => {
    expect(handoverSession(session(OLD), OLD)).toBeNull();
  });

  it("marks an old-backend session expired so its carried-over refresh token is used at once", () => {
    const next = handoverSession(session(OLD), NEW);
    expect(next).not.toBeNull();
    const parsed = JSON.parse(next!);
    expect(parsed.expires_at).toBe(0);
    expect(parsed.refresh_token).toBe("r1");
    expect(parsed.user).toEqual({ id: "u1" });
    // Idempotent: a second load leaves it alone.
    expect(handoverSession(next, NEW)).toBeNull();
  });

  it("ignores empty, corrupt, refresh-less or unreadable sessions", () => {
    expect(handoverSession(null, NEW)).toBeNull();
    expect(handoverSession("{oops", NEW)).toBeNull();
    expect(
      handoverSession(JSON.stringify({ access_token: jwt({ iss: `${OLD}/auth/v1` }) }), NEW),
    ).toBeNull();
    expect(
      handoverSession(JSON.stringify({ access_token: "x", refresh_token: "r" }), NEW),
    ).toBeNull();
    expect(handoverSession(session("not a url"), NEW)).toBeNull();
  });
});
