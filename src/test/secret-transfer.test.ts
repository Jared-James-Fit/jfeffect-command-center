import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLOUDFLARE_ACCOUNT_ID,
  SECRET_NAMES,
  TARGET_SCRIPTS,
  fingerprint,
  nonceProblem,
  presentSecrets,
  putSecretRequest,
  scriptCheckRequest,
  tokenProblem,
} from "@/lib/secret-transfer";

const NONCE = "k3Vq9Zt7Lp2Wx8Rb5Nc1Hd6Fg4Js0MaY";

describe("secret transfer to Cloudflare", () => {
  it("covers exactly the names in the secrets template", () => {
    const tpl = fs.readFileSync(
      path.resolve(__dirname, "../../deploy/cloudflare/secrets.env.example"),
      "utf8",
    );
    const names = tpl
      .split("\n")
      .map((l) => l.match(/^([A-Z0-9_]+)=/)?.[1])
      .filter(Boolean)
      .sort();
    expect([...SECRET_NAMES].sort()).toEqual(names);
  });

  it("only ever targets the two JF Effect Workers", () => {
    expect([...TARGET_SCRIPTS]).toEqual(["jfeffect-staging", "jfeffect"]);
  });

  it("writes only to the JF Effect Cloudflare account", () => {
    expect(CLOUDFLARE_ACCOUNT_ID).toBe("e10958b17e19c8651d2257cab987c666");
    for (const script of TARGET_SCRIPTS) {
      expect(scriptCheckRequest(script, "x".repeat(40)).url).toBe(
        `https://api.cloudflare.com/client/v4/accounts/e10958b17e19c8651d2257cab987c666/workers/scripts/${script}/settings`,
      );
      const put = putSecretRequest(script, "x".repeat(40), "OPENAI_API_KEY", "v");
      expect(put.url).toBe(
        `https://api.cloudflare.com/client/v4/accounts/e10958b17e19c8651d2257cab987c666/workers/scripts/${script}/secrets`,
      );
      expect(put.init.method).toBe("PUT");
      expect(JSON.parse(String(put.init.body))).toEqual({
        name: "OPENAI_API_KEY",
        text: "v",
        type: "secret_text",
      });
    }
  });

  it("refuses a Worker or a name outside the lists", () => {
    expect(() =>
      putSecretRequest("someone-elses-worker", "x".repeat(40), "OPENAI_API_KEY", "v"),
    ).toThrow();
    expect(() => putSecretRequest("jfeffect", "x".repeat(40), "HOME" as never, "v")).toThrow();
  });

  it("fingerprints are keyed: same nonce matches, another nonce doesn't, and the value isn't in it", async () => {
    const a = await fingerprint(NONCE, "VAPID_SUBJECT", "mailto:a@b.c");
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await fingerprint(NONCE, "VAPID_SUBJECT", "mailto:a@b.c")).toBe(a);
    expect(
      await fingerprint(NONCE.split("").reverse().join(""), "VAPID_SUBJECT", "mailto:a@b.c"),
    ).not.toBe(a);
    expect(await fingerprint(NONCE, "VAPID_SUBJECT", "mailto:a@b.d")).not.toBe(a);
    // a plain SHA-256 of the value (guessable) is never what's shown
    const plain = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode("mailto:a@b.c")),
    )
      .toString("hex")
      .slice(0, 16);
    expect(a).not.toBe(plain);
  });

  it("asks for a long random nonce and a token-shaped token", () => {
    expect(nonceProblem("short")).toBeTruthy();
    expect(nonceProblem("a".repeat(40))).toBeTruthy();
    expect(nonceProblem(NONCE)).toBeNull();
    expect(tokenProblem("not a token")).toBeTruthy();
    expect(tokenProblem("Abc123_-".repeat(5))).toBeNull();
  });

  it("reads only allowed, non-empty values", () => {
    const got = presentSecrets({
      OPENAI_API_KEY: "k",
      STRIPE_SECRET_KEY: "",
      PATH: "/bin",
      HOME: "/root",
    });
    expect(got).toEqual([{ name: "OPENAI_API_KEY", value: "k" }]);
  });
});
