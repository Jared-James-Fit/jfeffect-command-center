import type { ReadingFormat, ReadingPost } from "./post-reading";

/** Use mature posts with comparable opportunities to act. One small audience or a new post cannot set the next brief. */
export function readingBrief(posts: ReadingPost[], format: ReadingFormat, now = Date.now()): string | null {
  const isDeck = format === "bodybuilding";
  const measures = posts.flatMap((post) => {
    const age = now - Date.parse(post.created_at);
    const offered = isDeck ? post.viewers : post.caption_offered;
    const continued = isDeck ? post.second_slide : post.caption_opens;
    if (post.format !== format || !Number.isFinite(age) || age < 2 * 86_400_000 || offered < 10) return [];
    if (continued < 0 || continued > offered) return [];
    return [{ post, offered, continued, rate: (continued + 1) / (offered + 2) }];
  });
  if (measures.length < 3) return null;
  measures.sort((a, b) => b.rate - a.rate);
  const best = measures[0];
  const median = measures[Math.floor(measures.length / 2)];
  const next = isDeck ? "reached slide two" : "opened the full caption when offered";
  const sum = (metric: "offered" | "continued") => measures.reduce((n, m) => n + m[metric], 0);
  const observations = [
    `Across ${measures.length} measured posts, ${sum("continued")} of ${sum("offered")} reader-post pairs ${next}.`,
  ];
  if (best.rate - median.rate >= 0.15) {
    const title = best.post.title.replace(/\s+/g, " ").trim().slice(0, 110);
    observations.push(`One opener to study is ${JSON.stringify(title)}. ${best.continued} of ${best.offered} readers ${next}. Test one feature of that opening on a fresh topic. Never repeat the headline or treat its performance as proof of what caused it.`);
  }
  if (isDeck) {
    const finished = measures.reduce((n, m) => n + m.post.finished, 0);
    observations.push(`${finished} of ${sum("offered")} reached the last slide. On the next draft, test an earlier worked example if readers reach slide two and leave before the takeaway.`);
  }
  return observations.join(" ");
}
