/** Pure audio selection and clip rules. No external-provider assumptions. */
export type MusicTrack = {
  id: string;
  title: string;
  artist: string;
  asset_key: string;
  duration: number;
  preview_start: number;
  genres: string[];
  moods: string[];
  categories: string[];
  intensity: number;
  saved?: boolean;
};
export type PostMusic = { track: MusicTrack; start: number; volume: number; original_volume: number };
export type MusicContext = {
  categories?: readonly string[];
  moods?: readonly string[];
  genres?: readonly string[];
  intensity?: number;
  recentIds?: readonly string[];
};
export function clipStart(track: Pick<MusicTrack, "duration">, start: number): number {
  if (!Number.isFinite(start) || !Number.isFinite(track.duration) || track.duration <= 0) return 0;
  return Math.min(Math.max(start, 0), Math.max(0, track.duration - 1));
}
export function musicVolume(volume: number, fallback = 0.5): number {
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : fallback;
}
const overlaps = (a: readonly string[], b: readonly string[] = []) => a.filter(x => b.includes(x)).length;
/** Only pass approved, playable tracks from the catalog RPC. No auto-attachment here. */
export function recommendMusic(tracks: readonly MusicTrack[], context: MusicContext): MusicTrack[] {
  const recent = context.recentIds ?? [];
  const score = (t: MusicTrack) =>
    5 * overlaps(t.categories, context.categories) +
    3 * overlaps(t.moods, context.moods) +
    2 * overlaps(t.genres, context.genres) +
    (t.saved ? 2 : 0) -
    (Number.isFinite(context.intensity) ? Math.abs(t.intensity - context.intensity!) * 2 : 0) -
    (recent.includes(t.id) ? 8 : 0);
  return [...tracks].sort((a,b) => score(b) - score(a) || a.id.localeCompare(b.id));
}
export function searchMusic(tracks: readonly MusicTrack[], query: string): MusicTrack[] {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return tracks.filter(t => {
    const searchable = [t.title, t.artist, ...t.genres, ...t.moods, ...t.categories].join(" ").toLowerCase().replaceAll("_", " ");
    return terms.every(term => searchable.includes(term));
  });
}
