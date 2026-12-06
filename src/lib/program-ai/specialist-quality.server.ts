import { programQualityFor } from "@/lib/program-quality.server";
import type { ProgramSnapshot } from "./types";

/** The score on the Training tab can cover multiple assignments. Use it only for the program it measures. */
export async function specialistQualityContext(db: any, clientId: string, snap: ProgramSnapshot): Promise<string | null> {
  const { quality, scoredBlockIds } = await programQualityFor(db, clientId);
  const selected = new Set(snap.blocks.map(block => block.id));
  if (!quality || !scoredBlockIds.length || !scoredBlockIds.every(id => selected.has(id))) return null;
  const gaps = quality.opportunities.slice(0, 5).map(({ label, title, why }) => `- ${label}: ${title}. ${why}`);
  return [
    "Training tab design check for the assigned workouts, before any changes:",
    quality.score === null ? "Not enough evidence to score the design." : `Current score ${quality.score}/100; ${quality.confidence} confidence.`,
    quality.verdict.headline,
    ...gaps,
    "Address relevant findings within the requested review. Only the app can measure the score after an applied change.",
  ].join("\n");
}
