/** The same coach-visible instruction opens a review in either editing mode. */
export const EXPERT_REVIEW_ASK = {
  powerlifting: "Review powerlifting prescriptions",
  bodybuilding: "Review bodybuilding prescriptions",
  readability: "Improve block titles and coaching notes",
} as const;

export type ExpertReview = keyof typeof EXPERT_REVIEW_ASK;

function requestWords(instruction: string): string {
  return instruction.replace(/^\[Looking at:\s*[^\]\n]+\]\s*/i, "").trim()
    .replace(/[.!?]$/, "").replace(/\s+in block \d+$/i, "").trim()
    .replace(/^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, "").toLowerCase();
}

export function expertReviewFor(instruction: string): ExpertReview | null {
  const ask = requestWords(instruction);
  for (const [mode, words] of Object.entries(EXPERT_REVIEW_ASK)) {
    if (ask === words.toLowerCase()) return mode as ExpertReview;
  }
  const nerd = /^(?:(?:give me|add|suggest) )?(powerlifting|bodybuilding) nerd (?:suggestions|review)(?: (?:for|on) (?:this|the|my|their) (?:plan|program|block))?$/.exec(ask);
  if (nerd) return nerd[1] as ExpertReview;
  const specialist = /^(?:suggest|propose) (powerlifting|bodybuilding) (?:improvements|suggestions|refinements)$/.exec(ask)
    ?? /^review (?:this|the|their|my) (?:block|program|plan) for (powerlifting|bodybuilding)$/.exec(ask);
  if (specialist) return specialist[1] as ExpertReview;
  if (/^(?:improve|review) (?:this|the|their|my) (?:block|program|plan)(?:'s)? readability$/.test(ask)) return "readability";
  return null;
}

/** Exact broad asks only. Targeted repairs and selected quality issues stay in the usual workflow. */
export function isGeneralOptimizationRequest(instruction: string): boolean {
  return /^(?:optimize|optimise|polish) (?:(?:this|the|their|my|existing|saved) )?(?:training )?(?:program|block|plan)(?: for me)?$/.test(requestWords(instruction));
}

/** These actions produce bounded reviews of the saved plan. */
export function isProgramReviewRequest(instruction: string): boolean {
  return !!expertReviewFor(instruction) || isGeneralOptimizationRequest(instruction);
}
