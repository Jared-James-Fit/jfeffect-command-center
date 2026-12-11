/**
 * "Where is…" / "how do I change…": the pages and settings Cleo can link,
 * searched by words. Pure: the server hands it the route registry, the staff
 * menu and the Control Center's own settings (cleo-config's index), so every
 * link Cleo gives is a real page the person's role can open.
 */
export type FindEntry = { label: string; to: string; where?: string | null; keywords?: readonly string[]; description?: string | null };

const STOP = new Set(["the", "a", "an", "to", "of", "in", "on", "for", "and", "my", "i", "where", "is", "how", "do", "can", "change", "find", "go", "open", "page", "setting", "settings", "set", "up", "with", "what", "it", "me", "edit", "manage"]);

/** Words that mean the same thing in how people ask. */
const SYNONYMS: Record<string, string[]> = {
  money: ["sales", "payments", "billing", "books"],
  payment: ["payments", "billing", "sales"],
  texts: ["sms"],
  text: ["sms"],
  ai: ["cleo", "models"],
  assistant: ["cleo"],
  program: ["programs", "training", "templates"],
  workout: ["workouts", "training", "programs"],
  food: ["nutrition", "meal"],
  diet: ["nutrition"],
  meet: ["competition", "competitions"],
  calls: ["call", "appointments", "calendar"],
  booking: ["book", "appointments", "calendar"],
  members: ["membership", "member"],
  team: ["coaches", "staff"],
};

function words(q: string): string[] {
  return q
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

function stem(w: string): string {
  return w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w;
}

/** The best few pages for a question, most likely first. */
export function findInApp(query: string, entries: FindEntry[], limit = 6): FindEntry[] {
  const ws = words(query);
  if (!ws.length) return [];
  const scored: Array<{ e: FindEntry; score: number }> = [];
  for (const e of entries) {
    if (!e.to) continue;
    const label = e.label.toLowerCase();
    const hay = [label, (e.where ?? "").toLowerCase(), (e.description ?? "").toLowerCase(), ...(e.keywords ?? []).map((k) => k.toLowerCase())].join(" ");
    let score = 0;
    let hits = 0;
    for (const w of ws) {
      const forms = [w, stem(w), ...(SYNONYMS[w] ?? [])];
      const inLabel = forms.some((f) => label.includes(f));
      const inHay = forms.some((f) => hay.includes(f));
      if (inLabel) score += 4;
      else if (inHay) score += 2;
      if (inLabel || inHay) hits++;
    }
    if (!hits) continue;
    // every word found beats most words found
    if (hits === ws.length) score += 3;
    if (label === ws.join(" ")) score += 5;
    scored.push({ e, score });
  }
  // the best match per page (several settings can live on one page)
  const seen = new Set<string>();
  return scored
    .sort((a, b) => b.score - a.score || a.e.label.length - b.e.label.length)
    .filter((x) => (seen.has(x.e.to) ? false : (seen.add(x.e.to), true)))
    .slice(0, limit)
    .map((x) => x.e);
}
