/** Shared board scope: Everyone by default, Following for you and approved follows. Legacy coaching remains compatible. */
export type RankingsAudience = "coaching" | "community" | "following";

export const DEFAULT_AUDIENCE: RankingsAudience = "community";

/** The switch's two options, named for who is on them. */
export const AUDIENCE_OPTIONS: readonly (readonly [RankingsAudience, string])[] = [
  ["community", "Everyone"],
  ["following", "Following"],
];

export const audienceLabel = (a: RankingsAudience): string => (a === "following" ? "Following" : a === "coaching" ? "JF Effect Athletes" : "Everyone");

export function parseAudience(raw: unknown): RankingsAudience | null {
  return raw === "following" ? "following" : raw === "community" || raw === "coaching" ? "community" : null;
}

/** One key per person, so a phone shared by a coach "viewing as" a client keeps each one's own choice. */
export const audienceStorageKey = (userId: string | null | undefined) => `jf-rankings-audience:${userId ?? "anon"}`;

export function readStoredAudience(userId: string | null | undefined): RankingsAudience | null {
  try {
    return parseAudience(window.localStorage.getItem(audienceStorageKey(userId)));
  } catch {
    return null;
  }
}

export function writeStoredAudience(userId: string | null | undefined, audience: RankingsAudience) {
  try { window.localStorage.setItem(audienceStorageKey(userId), audience); } catch { /* private mode */ }
  listeners.forEach((l) => l());
}

const listeners = new Set<() => void>();
export const subscribeAudience = (l: () => void) => {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => { if (e.key?.startsWith("jf-rankings-audience:")) l(); };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
};

/**
 * Could this person be on that audience's boards? Everyone is on Community; JF Effect Athletes is coaching
 * clients. A member (or anyone not yet known) reads that board without a "you" and is told where they rank.
 */
export function onAudience(audience: RankingsAudience, tier: "coaching" | "self_serve" | null): boolean {
  return audience !== "coaching" || tier === "coaching";
}

/**
 * The audience for a surface that speaks about the person's own week (the Monday card in Crew's feed): their
 * remembered choice, else the audience they are actually on (a member has no JF Effect Athletes week, so
 * theirs is Community's).
 */
export function ownAudience(stored: RankingsAudience | null, _tier: "coaching" | "self_serve" | null): RankingsAudience {
  if (stored) return stored === "coaching" ? DEFAULT_AUDIENCE : stored;
  return DEFAULT_AUDIENCE;
}
