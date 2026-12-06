import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deckProblems } from "@/lib/post-deck-checks";
import { deckHeadline, parseDeck } from "@/lib/post-decks";
import { cleanSticker } from "@/lib/lessons";
import { deckSource, writeDeck, writerPrompt } from "@/lib/post-decks.server";

const seed = readFileSync("supabase/migrations/20271214100000_bodybuilding_swipe_lessons.sql", "utf8");
const items = Array.from(seed.matchAll(/\$body\$([\s\S]*?)\$body\$,\s*\$item\$([\s\S]*?)\$item\$/g), ([, body, data]) => ({
  body,
  item: JSON.parse(data),
}));

describe("curated bodybuilding lessons", () => {
  it("supplies the same valid application checks on a fresh install and an upgrade", () => {
    const upgrade = readFileSync("supabase/migrations/20271214100300_bodybuilding_application_checks.sql", "utf8");
    for (const [key, correct] of [["bb-rep-range", "Yes, reps went up"], ["bb-rir-check", "4 reps"]]) {
      const { story } = items.find(({ item }) => item.key === key)!.item;
      expect(cleanSticker(story).ok).toBe(true);
      expect(story.options.map((o: { label: string }) => o.label)).toContain(correct);
      // A quiz choice is not a vote for the topic of the next lesson.
      expect(story.options.every((o: { tag?: string }) => !o.tag)).toBe(true);
      expect(upgrade).toContain(JSON.stringify(story));
    }
  });

  it("keeps the bodybuilding style on future drafts and returns a single cover for another draft", async () => {
    const { body, item } = items[0];
    const source = deckSource("lesson", body, item);
    expect(source.bodybuilding).toBe(true);
    expect(deckSource("lesson", body, { ...item, track: "methods" }).bodybuilding).toBe(true);
    expect(deckSource("lesson", body, { ...item, track: "strength" }).bodybuilding).toBe(false);
    expect(writerPrompt(source, { recentCovers: [], notes: [] })).toContain("BODYBUILDING SWIPE LESSON");
    const coverOnly = { ...item.deck, slides: [item.deck.slides[0]] };
    const result = await writeDeck(source, {
      ask: async () => ({ text: JSON.stringify(coverOnly), model: "test" }),
      theme: "paper", recentCovers: [],
    });
    expect(result.ok).toBe(false);
    expect(result.attempts[0].problems.join(" ")).toContain("needs a swipe carousel");
  });

  it("matches the first teaching swipe to the exercise and rejects an unrelated drawing", () => {
    const options = { recentCovers: [], notes: [] };
    const data = { track: "hypertrophy", title: "What happens halfway through your curl?" };
    const source = deckSource("lesson", "A standing dumbbell curl has a longer horizontal gap against gravity when the forearm is level.", data);
    expect(source.mechanism).toBe("curl_moment_arm");
    expect(writerPrompt(source, options)).toContain('"mechanism":"curl_moment_arm"');
    expect(deckSource("lesson", "In a cable curl the pulley sets the direction of pull.", data).mechanism).toBeUndefined();
    const drop = deckSource("lesson", "Use a machine and reduce the load before continuing.", { track: "methods", title: "Making a drop set count" });
    expect(drop.mechanism).toBe("drop_set");
    const { item, body } = items[0];
    const deck = parseDeck({ ...item.deck, slides: [item.deck.slides[0], { type: "diagram", title: "Check the gap", mechanism: "curl_moment_arm" }, ...item.deck.slides.slice(2)] })!;
    const checks = (mechanism?: typeof source.mechanism) => deckProblems(deck, { source: body, diagram: true, mechanism }).join(" ");
    expect(checks("curl_moment_arm")).not.toContain("does not match");
    expect(checks("drop_set")).toContain("first swipe");
    expect(checks()).toContain("does not match");
  });

  it("has a distinct library key and checked source for each of the six lessons", () => {
    expect(items).toHaveLength(6);
    expect(new Set(items.map(({ item }) => item.key)).size).toBe(items.length);
    for (const { item } of items) {
      expect(item.key).toMatch(/^bb-/);
      expect(["hypertrophy", "methods"]).toContain(item.track);
      expect(item.refs[0].url).toMatch(/^https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/\d+\/$/);
    }
  });

  for (const { item, body } of items) {
    it(`renders ${item.key} as a complete deck that passes the publisher's editorial checks`, () => {
      const deck = parseDeck(item.deck);
      expect(deck).not.toBeNull();
      expect(deck!.slides).toHaveLength(5);
      const others = items.filter((row) => row.item.key !== item.key);
      expect(deckProblems(deck!, {
        source: body,
        recentCovers: others.map(({ item }) => deckHeadline(item.deck)),
        recentCaptions: others.map(({ item }) => item.deck.caption),
      })).toEqual([]);
    });
  }
});
