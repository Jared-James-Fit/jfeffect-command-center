import { useQuery } from "@tanstack/react-query";
import { getPostReading } from "@/lib/post-reading.functions";
import type { ReadingPost } from "@/lib/post-reading";
import { shortDate } from "./post-score";
import { openCommunityPost } from "@/lib/community-notifications";

function share(n: number, total: number) {
  return total ? `${Math.round(100 * n / total)}% (${n}/${total})` : "Awaiting readers";
}

function biggestDrop(p: ReadingPost) {
  let gap = 0;
  let after = 0;
  for (let i = 1; i < p.slide_reach.length; i++) {
    const lost = p.slide_reach[i - 1] - p.slide_reach[i];
    if (lost > gap) { gap = lost; after = i; }
  }
  return gap ? `Largest drop after slide ${after} (${p.slide_reach[after - 1]} → ${p.slide_reach[after]} readers).` : null;
}

export function PostReadingBoard() {
  const query = useQuery({ queryKey: ["crew-post-reading"], queryFn: () => getPostReading(), staleTime: 60_000 });
  const rows = query.data ?? [];
  const decks = rows.filter((p) => p.format === "bodybuilding");
  const anime = rows.filter((p) => p.format === "anime");
  const sum = (posts: ReadingPost[], field: "viewers" | "second_slide" | "finished" | "caption_offered" | "caption_opens") =>
    posts.reduce((total, post) => total + post[field], 0);
  const viewers = sum(decks, "viewers");
  return (
    <section className="rounded-3xl border border-border/70 bg-card p-4 shadow-sm">
      <h2 className="text-[16px] font-bold leading-tight">What the crew keeps reading</h2>
      <p className="mt-1 text-xs text-muted-foreground">Last 8 weeks · Each member counts once per post.</p>
      {query.isLoading ? <p className="mt-3 text-sm text-muted-foreground">Loading reading results…</p> :
        query.isError ? <button type="button" className="mt-3 text-sm underline" onClick={() => void query.refetch()}>Retry reading results</button> :
        !rows.length ? <p className="mt-3 text-sm text-muted-foreground">Results appear when members read a bodybuilding carousel or an anime caption.</p> : (
        <>
          <dl className="mt-4 space-y-3 text-[13px]">
            <div>
              <dt className="font-semibold">Bodybuilding carousels · {decks.length} posts</dt>
              <dd className="text-muted-foreground">Reached slide two · {share(sum(decks, "second_slide"), viewers)}</dd>
              <dd className="text-muted-foreground">Reached the final slide · {share(sum(decks, "finished"), viewers)}</dd>
            </div>
            <div>
              <dt className="font-semibold">Anime captions · {anime.length} posts</dt>
              <dd className="text-muted-foreground">Opened the full caption · {share(sum(anime, "caption_opens"), sum(anime, "caption_offered"))}</dd>
              <dd className="text-xs text-muted-foreground">Among members shown a shortened caption.</dd>
            </div>
          </dl>
          <details className="mt-4 border-t border-border pt-3">
            <summary className="cursor-pointer text-sm font-semibold">Results by post</summary>
            <ul className="divide-y divide-border">
              {rows.map((p) => <li key={p.post_id} className="py-2.5 text-[13px]">
                <button type="button" className="block max-w-full truncate text-left font-medium underline decoration-border underline-offset-2" onClick={() => openCommunityPost(p.post_id)}>{p.title}</button>
                <div className="text-xs text-muted-foreground">{shortDate(p.created_at)} · {p.viewers} {p.viewers === 1 ? "viewer" : "viewers"}</div>
                {p.format === "anime" ? <div>Opened · {share(p.caption_opens, p.caption_offered)}</div> : <>
                  <div>Readers by slide · {p.slide_reach.join(" → ")}</div>
                  {p.viewers >= 10 && <div className="text-muted-foreground">{biggestDrop(p)}</div>}
                </>}
              </li>)}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
