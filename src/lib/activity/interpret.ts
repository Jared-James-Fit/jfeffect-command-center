import { describePain } from "@/lib/pain/describe";
import {
  ACTIVITY_PROFILES,
  activityDayBefore,
  activityType,
  emptyActivity,
  type ActivityDraft,
} from "./external";

export function interpretActivities(text: string, today: string) {
  const dateIn = (words: string) => {
    const iso = words.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
    if (iso && !Number.isNaN(Date.parse(iso))) return iso;
    if (/\bday before yesterday\b/i.test(words)) return activityDayBefore(today, 2);
    if (/\byesterday\b/i.test(words)) return activityDayBefore(today, 1);
    const ago = words.match(/\b(\d{1,3}) days? ago\b/i);
    if (ago) return activityDayBefore(today, Number(ago[1]));
    const weekday = words.match(
      /\b(?:last |on )(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/i,
    );
    if (weekday) {
      const index = [
        "sunday",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
      ].indexOf(weekday[1].toLowerCase());
      const current = new Date(today + "T00:00:00Z").getUTCDay();
      return activityDayBefore(today, (7 + current - index) % 7 || 7);
    }
    return /\btoday\b/i.test(words) ? today : null;
  };
  let day = today;
  const chunks = text
    .trim()
    .split(
      /\s*(?:[;\n]+|\b(?:and )?then\b|\balso\b)\s*|\s*(?:,|\band\b)\s*(?=(?:i\s+)?(?:went|played|did|ran|hiked|walked|cycled|swam|biked|jogged)\b)/i,
    )
    .filter(Boolean);
  return chunks
    .reduce<Array<{ draft: ActivityDraft; symptoms: ReturnType<typeof describePain> }>>(
      (entries, words) => {
        const type = activityType(words);
        const hours = words.match(/\b(\d+(?:\.\d+)?|an?|half an?)\s*(?:hours?|hrs?|h)\b/i);
        const mins = words.match(/\b(\d+)\s*(?:minutes?|mins?|m)\b/i);
        const symptoms = describePain(words);
        symptoms.places = symptoms.places.filter(
          (place) =>
            place.symptom ||
            place.score != null ||
            place.change ||
            place.feel.length ||
            /\b(?:hurt\w*|pain\w*|injur\w*|discomfort)\b/i.test(place.note),
        );
        if (
          entries.length &&
          type === "other" &&
          !hours &&
          !mins &&
          (symptoms.places.length || symptoms.leftover?.length)
        ) {
          const previous = entries[entries.length - 1].symptoms;
          previous.places.push(...symptoms.places);
          previous.leftover = [...(previous.leftover ?? []), ...(symptoms.leftover ?? [])];
          return entries;
        }
        day = dateIn(words) ?? day;
        const hourWords = hours?.[1].toLowerCase() ?? "0";
        const hourMinutes = hourWords.startsWith("half")
          ? 30
          : hourWords === "a" || hourWords === "an"
            ? 60
            : Number(hourWords) * 60;
        const minutes = Math.round(hourMinutes + (mins ? Number(mins[1]) : 0));
        const intensity = /\b(?:intense|hard|vigorous|all.out|very tough)\b/i.test(words)
          ? "hard"
          : /\b(?:easy|light|gentle|casual)\b/i.test(words)
            ? "easy"
            : /\b(?:moderate|medium|steady)\b/i.test(words)
              ? "moderate"
              : null;
        const named = type === "court" ? ACTIVITY_PROFILES.court.words.exec(words)?.[0] : null;
        const other = words
          .split(/[,\d]|\b(?:for|today|yesterday|last|on)\b/i)[0]
          .trim()
          .replace(/^(?:i\s+)?(?:did|played|went|worked)\s+/i, "")
          .trim();
        const activity = named
          ? named[0].toUpperCase() + named.slice(1).toLowerCase()
          : type === "other"
            ? other.slice(0, 80)
            : ACTIVITY_PROFILES[type].label;
        entries.push({
          draft: { ...emptyActivity(day), activity, type, minutes: minutes || null, intensity },
          symptoms,
        });
        return entries;
      },
      [],
    )
    .slice(0, 8);
}
