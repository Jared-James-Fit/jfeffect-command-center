import { loadPostReadingCohort } from "./post-reading.server";
import { readingBrief } from "./post-reading-feedback";
import type { ReadingFormat } from "./post-reading";

/** Optional editorial context. An analytics outage must never hold a scheduled post. */
export async function loadReadingBrief(format: ReadingFormat): Promise<string | null> {
  try {
    return readingBrief(await loadPostReadingCohort(format), format);
  } catch {
    return null;
  }
}
