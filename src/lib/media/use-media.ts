/**
 * Data for the GIF & sticker picker and the admin library.
 *
 * Three sources, always shown apart (KLIPY's rule: no blending):
 * - KLIPY Trending / Search, called from this device, in KLIPY's own order;
 * - the coach's KLIPY picks (links kept in `chat_gifs`, tagged `klipy:<slug>`);
 * - the JF Effect library (the team's own GIFs and stickers).
 * Plus each person's favourites and recents. Nothing loads until the picker
 * opens; pages load as you scroll; identical requests share one call.
 */
import { useCallback, useMemo } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { listGifs } from "@/lib/chat-gifs";
import { filterLibrary, fromLibrary, MEDIA_CATEGORIES, type LibraryRow, type MediaItem, type MediaKind } from "@/lib/media/media";
import { getMediaConfig } from "@/lib/media/media.functions";
import { klipyBrowse, klipyShare, type KlipyConfig } from "@/lib/media/klipy";

const db = supabase as any;

export const mediaKeys = {
  config: ["media-config"] as const,
  library: ["media-library"] as const,
  browse: (kind: MediaKind, q: string) => ["media-browse", kind, q] as const,
  saved: (userId: string | undefined) => ["media-saved", userId] as const,
};

/** Is KLIPY connected for this app (key set on the server)? */
export function useMediaConfig(enabled = true) {
  const fetchConfig = useServerFn(getMediaConfig);
  return useQuery({
    queryKey: mediaKeys.config,
    queryFn: async () => (await fetchConfig()) as KlipyConfig,
    enabled,
    staleTime: 30 * 60_000,
    gcTime: 60 * 60_000,
    retry: 1,
  });
}

/** The library table (JF Effect library + coach's KLIPY picks), cached for the session. */
export function useMediaLibrary(enabled: boolean) {
  return useQuery({
    queryKey: mediaKeys.library,
    queryFn: async () => (await listGifs()) as unknown as LibraryRow[],
    enabled,
    staleTime: 10 * 60_000,
    gcTime: 60 * 60_000,
  });
}

/** The query a picker category stands for. */
export const categoryQuery = (category: string | null) =>
  category ? MEDIA_CATEGORIES.find((c) => c.label === category)?.q ?? category : "";

/**
 * KLIPY Trending (q = "") or Search, paged, exactly as KLIPY returns it
 * (pages concatenated; nothing removed, inserted or re-ranked).
 */
export function useKlipyBrowse(kind: MediaKind, q: string, userId: string | undefined, enabled: boolean) {
  const config = useMediaConfig(enabled);
  const cfg = config.data;
  const live = useInfiniteQuery({
    queryKey: mediaKeys.browse(kind, q.trim().toLowerCase()),
    enabled: enabled && !!cfg?.klipyKey && !!userId,
    initialPageParam: 1,
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
    retry: (n, e: any) => n < 1 && e?.message !== "rate_limited",
    queryFn: ({ pageParam }) => klipyBrowse(cfg!, { kind, q, page: pageParam, userId: userId! }),
    getNextPageParam: (last, all) => (last.hasNext && all.length < 20 ? all.length + 1 : undefined),
  });
  const items = useMemo(() => (live.data?.pages ?? []).flatMap((p) => p.items), [live.data]);
  return {
    connected: !!cfg?.klipyKey,
    configLoading: config.isLoading,
    items,
    loading: config.isLoading || (live.isLoading && live.fetchStatus !== "idle"),
    hasMore: !!live.hasNextPage,
    loadingMore: live.isFetchingNextPage,
    loadMore: () => { if (live.hasNextPage && !live.isFetchingNextPage) void live.fetchNextPage(); },
    error: live.isError ? ((live.error as Error)?.message === "rate_limited" ? "rate_limited" : "error") : null,
  };
}

/** The JF Effect library (or the coach's KLIPY picks), searched and filtered on the device. */
export function useLibraryItems(kind: MediaKind, q: string, category: string | null, source: "library" | "klipy", enabled: boolean) {
  const library = useMediaLibrary(enabled);
  const items = useMemo(
    () => filterLibrary(library.data ?? [], kind, q, category, source).map(fromLibrary),
    [library.data, kind, q, category, source],
  );
  return { items, loading: library.isLoading, error: library.isError };
}

type SavedRow = { ref: string; kind: MediaKind; item: MediaItem; is_favorite: boolean; last_used_at: string | null; favorited_at: string | null };

/** A person's favourites and recents, both kinds, in one small read. */
export function useSavedMedia(userId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: mediaKeys.saved(userId),
    enabled: enabled && !!userId,
    staleTime: 60_000,
    queryFn: async (): Promise<SavedRow[]> => {
      const { data, error } = await db
        .from("user_media_saved")
        .select("ref, kind, item, is_favorite, last_used_at, favorited_at")
        .eq("user_id", userId)
        .order("last_used_at", { ascending: false, nullsFirst: false })
        .limit(150);
      if (error) throw error;
      return (data ?? []) as SavedRow[];
    },
  });
}

export function splitSaved(rows: SavedRow[] | undefined, kind: MediaKind) {
  const mine = (rows ?? []).filter((r) => r.kind === kind && r.item?.url);
  return {
    recent: mine.filter((r) => r.last_used_at).map((r) => r.item),
    favorites: mine
      .filter((r) => r.is_favorite)
      .sort((a, b) => (b.favorited_at ?? "").localeCompare(a.favorited_at ?? ""))
      .map((r) => r.item),
    favoriteRefs: new Set(mine.filter((r) => r.is_favorite).map((r) => r.ref)),
  };
}

const slim = (m: MediaItem): MediaItem => ({ ...m, blur: null });

/** Star / unstar and "used just now": instant on screen, synced in the background. */
export function useSavedMediaActions(userId: string | undefined) {
  const qc = useQueryClient();
  const key = mediaKeys.saved(userId);

  const patch = useCallback((fn: (rows: SavedRow[]) => SavedRow[]) => {
    qc.setQueryData<SavedRow[]>(key, (old) => fn(old ?? []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc, userId]);

  const toggleFavorite = useMutation({
    mutationFn: async ({ item, on }: { item: MediaItem; on: boolean }) => {
      const now = new Date().toISOString();
      const { error } = await db.from("user_media_saved").upsert(
        { user_id: userId, ref: item.ref, kind: item.kind, item: slim(item), is_favorite: on, favorited_at: on ? now : null },
        { onConflict: "user_id,ref" },
      );
      if (error) throw error;
    },
    onMutate: ({ item, on }) => {
      const now = new Date().toISOString();
      patch((rows) => {
        const has = rows.some((r) => r.ref === item.ref);
        const next = rows.map((r) => (r.ref === item.ref ? { ...r, is_favorite: on, favorited_at: on ? now : null } : r));
        return has ? next : [{ ref: item.ref, kind: item.kind, item, is_favorite: on, favorited_at: on ? now : null, last_used_at: null }, ...next];
      });
    },
    onError: () => qc.invalidateQueries({ queryKey: key }),
  });

  /** `q`: the search that led to it ("" from Trending, a shelf or the library). */
  const markUsed = useCallback(async (item: MediaItem, q = "") => {
    if (!userId) return;
    const now = new Date().toISOString();
    let fav = false;
    let favAt: string | null = null;
    patch((rows) => {
      const old = rows.find((r) => r.ref === item.ref);
      fav = old?.is_favorite ?? false;
      favAt = old?.favorited_at ?? null;
      return [{ ref: item.ref, kind: item.kind, item, is_favorite: fav, favorited_at: favAt, last_used_at: now }, ...rows.filter((r) => r.ref !== item.ref)];
    });
    if (item.provider === "klipy") {
      const cfg = qc.getQueryData<KlipyConfig>(mediaKeys.config);
      void klipyShare(cfg, { kind: item.kind, slug: item.providerId, q, userId });
    }
    try {
      await db.from("user_media_saved").upsert(
        { user_id: userId, ref: item.ref, kind: item.kind, item: slim(item), last_used_at: now, is_favorite: fav, favorited_at: favAt },
        { onConflict: "user_id,ref" },
      );
    } catch { /* recents are a convenience */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, patch, qc]);

  return { toggleFavorite: (item: MediaItem, on: boolean) => toggleFavorite.mutate({ item, on }), markUsed };
}
