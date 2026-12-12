import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Guards for the move off Lovable (docs/migration-ledger.md): nothing that
// builds or installs the app may depend on Lovable again. Extend this list as
// each remaining dependency is removed.
const read = (p: string) => readFileSync(p, "utf8");

describe("independence from Lovable: build and install", () => {
  it("builds with our own Vite config, not Lovable's", () => {
    const config = read("vite.config.ts");
    expect(config).not.toMatch(/from ["']@lovable\.dev\//);
    expect(config).toContain("tanstackStart(");
    expect(config).toContain('nitro({ defaultPreset: "cloudflare-module" })');
  });

  it("has no Lovable build package", () => {
    const pkg = JSON.parse(read("package.json"));
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(Object.keys(all)).not.toContain("@lovable.dev/vite-tanstack-config");
    expect(read("bunfig.toml")).not.toMatch(/lovable/i);
  });

  it("installs from the public npm registry, never Lovable's mirror", () => {
    for (const lock of ["bun.lock", "package-lock.json"])
      expect(read(lock)).not.toMatch(/lovable-core-prod/);
    for (const wf of readdirSync(".github/workflows"))
      expect(read(`.github/workflows/${wf}`)).not.toMatch(/lovable-core-prod/);
  });

  it("keeps Lovable's editor hooks out of the app (preview auth broker, error hook, editor framing)", () => {
    expect(existsSync("src/integrations/supabase/previewAuthStorage.ts")).toBe(false);
    expect(existsSync("src/lib/lovable-error-reporting.ts")).toBe(false);
    expect(readFileSync("src/integrations/supabase/client.ts", "utf8")).toContain("browserAuthStorage()");
    expect(readFileSync("src/lib/security-headers.ts", "utf8")).not.toMatch(/lovable\.(dev|app)/);
  });

  it("calls no Lovable connector gateway and reads no Lovable key", () => {
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${d}/${e.name}`] : [],
      );
    const callers = walk("src/lib")
      .concat(walk("src/routes"))
      .filter((f) => /connector-gateway\.lovable\.dev|LOVABLE_API_KEY|GOOGLE_CALENDAR_API_KEY/.test(readFileSync(f, "utf8")));
    expect(callers).toEqual([]);
  });

  it("never reaches the old Lovable Cloud project or allows its preview hosts", () => {
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${d}/${e.name}`] : [],
      );
    // The browser session key keeps the old project ref in its name (renaming it would sign everyone out).
    // Temporary: the final database export import reads one signed link on the old Storage
    // (isOldExportLink). Removed again once that copy is verified in R2.
    const callers = walk("src/lib")
      .concat(walk("src/routes"))
      .filter((f) => f !== "src/lib/backend-move/export-access.server.ts")
      .filter((f) => /ojrsinmwkqfuukfmtryx\.supabase\.co/.test(readFileSync(f, "utf8")));
    expect(callers).toEqual([]);
    expect(existsSync("src/routes/api/public/hooks/old-delta.ts")).toBe(false);
    expect(read("src/lib/scanner-safe-auth-link.ts")).not.toMatch(/lovable/i);
    expect(read(".github/workflows/deploy-cloudflare.yml")).not.toMatch(/SUPABASE_BACKEND/);
    expect(read("src/lib/email-identity.ts")).not.toMatch(/notify\.jfeffect\.com/);
  });
});
