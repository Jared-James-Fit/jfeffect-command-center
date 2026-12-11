import { afterEach, describe, expect, it, vi } from "vitest";
import { DIAGRAM_FEED_BOX, paintBodybuildingDiagram } from "@/lib/bodybuilding-diagrams";
import { paintDeckSlide } from "@/lib/deck-cards";
import { deckSlideAlt, parseDeck } from "@/lib/post-decks";
import { COLOR } from "@/lib/post-design";

type Segment = { x1: number; y1: number; x2: number; y2: number; color: string; width: number };

function recordingContext() {
  const segments: Segment[] = [];
  const labels: string[] = [];
  const at: number[][] = [];
  let start = [0, 0], end = [0, 0];
  const state = {
    strokeStyle: "", lineWidth: 0, font: "",
    moveTo: (x: number, y: number) => { start = [x, y]; },
    lineTo: (x: number, y: number) => { end = [x, y]; },
    stroke: () => segments.push({
      x1: start[0], y1: start[1], x2: end[0], y2: end[1],
      color: state.strokeStyle, width: state.lineWidth,
    }),
    fillText: (words: string) => labels.push(words),
    translate: (x: number, y: number) => at.push([x, y]),
    measureText: (words: string) => ({ width: words.length * 16, actualBoundingBoxAscent: 24 }),
  };
  const ctx = new Proxy(state, {
    get: (obj, k: keyof typeof state) => obj[k] ?? (() => undefined),
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, segments, labels, at };
}

function curlFrame(phase?: number) {
  const result = recordingContext();
  paintBodybuildingDiagram(result.ctx, "curl_moment_arm", phase);
  const gap = result.segments.find(s => s.color === COLOR.redOnDark && s.y1 === s.y2 && s.width === 7);
  expect(gap).toBeDefined();
  const gravity = result.segments.find(s => s.x1 === gap!.x2 && s.x2 === gap!.x2 && s.y2 > s.y1 && s.width === 4);
  expect(gravity).toBeDefined();
  return { ...result, gap: gap! };
}

afterEach(() => vi.unstubAllGlobals());

describe("bodybuilding teaching diagrams", () => {
  it("the moving dumbbell's plumb line meets the shrinking horizontal moment arm; the elbow stays fixed", () => {
    const low = curlFrame(0), high = curlFrame(0.5);
    expect(high.gap.x1).toBe(low.gap.x1);
    expect(high.gap.x2 - high.gap.x1).toBeLessThan((low.gap.x2 - low.gap.x1) / 2);
    expect(curlFrame(1).gap).toEqual(low.gap);
    expect(curlFrame().labels).toEqual(expect.arrayContaining(["Elbow", "Near the top", "Gravity", "Moment arm"]));
  });

  it("a drop set lifts a lighter stack in the second phase and both loads in the poster", () => {
    function pins(phase?: number) {
      const { ctx, segments } = recordingContext();
      paintBodybuildingDiagram(ctx, "drop_set", phase);
      return segments.filter(s => s.color === COLOR.redOnDark && s.width === 7).map(s => s.y1);
    }
    const start = pins(0), firstRep = pins(0.25), secondRep = pins(0.75), still = pins();
    expect(start).toHaveLength(2);
    expect(start[0] - start[1]).toBe(2 * 28); // seven equal plates to five, about a 29% drop
    expect(firstRep[0]).toBeLessThan(start[0]);
    expect(firstRep[1]).toBe(start[1]);
    expect(secondRep[0]).toBe(start[0]);
    expect(secondRep[1]).toBeLessThan(start[1]);
    expect(still[0]).toBeLessThan(start[0]);
    expect(still[1]).toBeLessThan(start[1]);
  });

  it("stored slides paint in the same feed coordinates as live motion and expose the teaching in alt text", () => {
    const make = (mechanism: string) => parseDeck({ caption: "A lesson", theme: "paper", slides: [
      { type: "cover", title: "Your curl has a dead spot" },
      { type: "diagram", title: "Follow the weight", mechanism },
    ] })!;
    expect(make("unknown").slides[1]).not.toHaveProperty("mechanism");
    const deck = make("curl_moment_arm");
    expect(deckSlideAlt(deck, 1)).toContain("horizontal distance");
    const { ctx, at, labels } = recordingContext();
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => recordingContext().ctx }) });
    paintDeckSlide(ctx, { W: 1080, H: 1350, top: 88, bottom: 1262 }, deck, 1, null, null);
    expect(at).toContainEqual([DIAGRAM_FEED_BOX.x, DIAGRAM_FEED_BOX.y]);
    expect(labels).toContain("Moment arm");
    expect(DIAGRAM_FEED_BOX.x + DIAGRAM_FEED_BOX.width).toBeLessThan(900);
  });
});
