import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs deploy script
import { buildWranglerConfig, parseDotenv } from "../../scripts/deploy/prepare-wrangler.mjs";

const settings = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../../deploy/cloudflare/worker-settings.json"), "utf8"),
);
const nitro = {
  compatibility_date: "2099-01-01",
  main: "index.mjs",
  assets: { binding: "ASSETS", directory: "../public" },
  name: "jared-james-fit-jfeffect-command-center",
  compatibility_flags: ["nodejs_compat"],
  no_bundle: true,
  rules: [{ type: "ESModule", globs: ["**/*.mjs", "**/*.js"] }],
};
const dotenv = parseDotenv(
  'SUPABASE_URL="https://x.supabase.co"\nVITE_SUPABASE_PUBLISHABLE_KEY="pub-key"\n',
);

describe("Cloudflare deploy config", () => {
  it("keeps Nitro's entry, assets and module rules", () => {
    const c = buildWranglerConfig(nitro, settings, "staging", dotenv);
    expect(c.main).toBe("index.mjs");
    expect(c.assets).toEqual(nitro.assets);
    expect(c.no_bundle).toBe(true);
    expect(c.rules).toEqual(nitro.rules);
  });

  it("pins the compatibility date instead of the build day", () => {
    expect(buildWranglerConfig(nitro, settings, "production", dotenv).compatibility_date).toBe(
      settings.common.compatibility_date,
    );
  });

  it("names staging and production apart and never exposes production on workers.dev", () => {
    const s = buildWranglerConfig(nitro, settings, "staging", dotenv);
    const p = buildWranglerConfig(nitro, settings, "production", dotenv);
    expect(s.name).toBe("jfeffect-staging");
    expect(p.name).toBe("jfeffect");
    expect(p.workers_dev).toBe(false);
    expect(p.preview_urls).toBe(false);
  });

  it("fills public values from .env (VITE_ fallback) and never asks for a secret", () => {
    const c = buildWranglerConfig(nitro, settings, "production", dotenv);
    expect(c.vars.SUPABASE_PUBLISHABLE_KEY).toBe("pub-key");
    expect(c.vars.SITE_URL).toBe("https://jfeffect.com");
    const names = Object.keys(c.vars).join(" ");
    expect(names).not.toMatch(/SECRET|SERVICE_ROLE|API_KEY|PASSWORD|TOKEN/);
  });

  it("routes jfeffect.com and www to the Worker only when asked, and only for production", () => {
    expect(buildWranglerConfig(nitro, settings, "production", dotenv).routes).toBeUndefined();
    expect(
      buildWranglerConfig(nitro, settings, "production", dotenv, { attachRoutes: true }).routes,
    ).toEqual([
      { pattern: "jfeffect.com/*", zone_name: "jfeffect.com" },
      { pattern: "www.jfeffect.com/*", zone_name: "jfeffect.com" },
    ]);
    expect(() =>
      buildWranglerConfig(nitro, settings, "staging", dotenv, { attachRoutes: true }),
    ).toThrow();
  });

  it("refuses an unknown environment and a missing public value", () => {
    expect(() => buildWranglerConfig(nitro, settings, "prod", dotenv)).toThrow();
    expect(() => buildWranglerConfig(nitro, settings, "production", {})).toThrow(/from-.env/);
  });

  it("keeps the Lovable backend unless a deploy names another project", () => {
    const keep = buildWranglerConfig(nitro, settings, "production", dotenv);
    expect(keep.vars.SUPABASE_URL).toBe(settings.common.vars.SUPABASE_URL);
    expect(keep.vars.SUPABASE_PUBLISHABLE_KEY).toBe("pub-key");
    const own = buildWranglerConfig(nitro, settings, "staging", dotenv, {
      backend: { url: "https://bxenedkkfefgfbenioei.supabase.co", publishableKey: "new-pub" },
    });
    expect(own.vars.SUPABASE_URL).toBe("https://bxenedkkfefgfbenioei.supabase.co");
    expect(own.vars.SUPABASE_PUBLISHABLE_KEY).toBe("new-pub");
    expect(own.vars.SITE_URL).toBe("https://staging.jfeffect.com");
  });

  it("refuses a malformed backend", () => {
    for (const backend of [
      { url: "https://evil.example.com", publishableKey: "k" },
      { url: "http://bxenedkkfefgfbenioei.supabase.co", publishableKey: "k" },
      { url: "https://bxenedkkfefgfbenioei.supabase.co", publishableKey: "" },
    ])
      expect(() => buildWranglerConfig(nitro, settings, "staging", dotenv, { backend })).toThrow();
  });
});
