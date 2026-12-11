import { highlightSegments } from "@/lib/exercise-search";

/**
 * Renders an exercise name with every matched keyword marked, including
 * out-of-order and alias-expanded matches.
 */
export function HighlightedExerciseName({
  text,
  terms,
  className,
}: {
  text: string;
  terms: readonly string[];
  className?: string;
}) {
  if (!terms.length) return <span className={className}>{text}</span>;
  const segments = highlightSegments(text, terms);
  return (
    <span className={className}>
      {segments.map((s, i) =>
        s.match ? (
          <mark
            key={i}
            className="rounded-[2px] bg-primary/20 font-semibold text-foreground"
          >
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </span>
  );
}
