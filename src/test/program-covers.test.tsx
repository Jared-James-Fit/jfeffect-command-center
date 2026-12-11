import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProgramCover } from "@/components/programs/program-cover";
import { JF_TEMPLATE_IDS, RUN_TEMPLATE_IDS } from "@/lib/jf-programs/template-ids";
import { programCover } from "@/lib/programs/program-cover";

describe("program cover illustrations", () => {
  it("ships distinct WebP covers for the whole official catalog, including renamed listings", () => {
    const photos = Object.entries({ ...JF_TEMPLATE_IDS, ...RUN_TEMPLATE_IDS }).map(([slug, id]) => {
      const { src } = programCover({ source_template_id: id, public_title: "Updated title" });
      expect(src).toBe(`/program-covers/${slug.slice(3)}.webp`);
      const file = readFileSync(`public${src}`);
      expect(file.toString("ascii", 0, 4)).toBe("RIFF");
      expect(file.toString("ascii", 8, 12)).toBe("WEBP");
      return file.toString("base64");
    });
    expect(new Set(photos).size).toBe(photos.length);
  });

  it("uses a listing's custom art first and its matched cover if the custom image breaks", () => {
    const id = RUN_TEMPLATE_IDS["jf-run-foundation"];
    const url = "https://example.com/my-running-cover.webp";
    expect(programCover({ source_template_id: id, cover_image_url: url })).toEqual({
      src: url, fallback: "/program-covers/run-foundation.webp",
    });
    expect(programCover({ source_template_id: id, cover_image_url: "  " }).src).toBe("/program-covers/run-foundation.webp");
  });

  it.each([
    [{ title: "Half-marathon tune-up" }, "distance-builder"],
    [{ title: "Intro to running", level: "beginner" }, "run-foundation"],
    [{ title: "Garage training", day_titles: ["Full-body dumbbell circuit"] }, "dumbbell-muscle-builder"],
    [{ title: "Meet prep", goal: "powerlifting", level: "advanced" }, "elite-powerlifting"],
    [{ public_title: "Travel", tags: ["no equipment"] }, "bodyweight-foundation"],
    [{}, "fitness-foundation"],
  ])("chooses local artwork for new and member-built programs", (program, expected) => {
    expect(programCover(program).src).toBe(`/program-covers/${expected}.webp`);
  });

  it("reserves space and lazy-loads list art while loading the detail image eagerly", () => {
    const card = renderToStaticMarkup(<ProgramCover program={{ goal: "strength" }} />);
    expect(card).toContain('src="/program-covers/strength-foundation.webp"');
    expect(card).toContain('loading="lazy"');
    expect(card).toContain('alt=""');
    const hero = renderToStaticMarkup(<ProgramCover program={{ goal: "strength" }} priority />);
    expect(hero).toContain('loading="eager"');
  });
});
