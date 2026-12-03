import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("build memory allowance", () => {
  it("gives the preview build the same 12 GiB heap as production", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      scripts: Record<string, string>;
    };
    const production = pkg.scripts["build"]?.match(/--max-old-space-size=(\d+)/)?.[1];
    const preview = pkg.scripts["build:dev"]?.match(/--max-old-space-size=(\d+)/)?.[1];
    expect(production).toBe("12288");
    expect(preview).toBe(production);
  });
});