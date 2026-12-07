import type { CSSProperties, ReactNode } from "react";
import { formatLeaguePoints } from "@/lib/league-points";
import type { FinishSlide } from "@/lib/workouts/finish-story";

type Props = {
  slide: FinishSlide;
  revealAt: number;
  paused: boolean;
  still: boolean;
  children?: ReactNode;
  actions?: ReactNode;
};

export function WorkoutFinishChapter({ slide, revealAt, paused, still, children, actions }: Props) {
  const opening = slide.id === "opening";
  const rival = slide.id === "rival";
  const rank = slide.id === "standing" || slide.id === "strength";
  const points = slide.id === "league" || slide.id === "habits" || slide.id === "opportunity";
  const label = slide.id === "opportunity" && slide.label === "Points within reach" ? "Quickest win" : slide.label;
  const rise = still ? "" : "jf-rc-rise";
  const valueAnimation = !still && slide.cue === "fanfare" ? "jf-rc-pop" : rise;
  const timed = (ms: number): CSSProperties => ({ animationDelay: `${ms}ms`, animationPlayState: "var(--recap-play)" });
  const hero = slide.value && (
    <p className={`jf-story-value ${valueAnimation}`} style={timed(revealAt)}>
      {slide.value}{slide.unit && <span className="jf-story-unit">{slide.unit}</span>}
    </p>
  );
  const headline = <h2 className={`jf-story-title ${rise}`} style={timed(opening ? 410 : 85)}>{slide.title}</h2>;

  return (
    <article
      className="jf-story-chapter"
      data-scene={slide.id}
      style={{ "--recap-play": paused ? "paused" : "running" } as CSSProperties}
    >
      <div aria-live="polite" aria-atomic="true">
        <p className={`jf-story-label ${rise}`} style={timed(0)}>{label}</p>
        {rank || points ? <>{hero}{headline}</> : <>{headline}{hero}</>}
        {rival && <div className={rise} style={timed(revealAt)}>{children}</div>}
        {slide.detail && !slide.dailyTotal && (
          <p className={`jf-story-detail ${rise}`} style={timed(opening ? 510 : revealAt + 110)}>{slide.detail}</p>
        )}
        {slide.dailyTotal && (
          <div className={`mt-4 flex items-center justify-between gap-4 rounded-2xl border border-white/15 bg-white/[0.06] px-4 py-3 text-left ${rise}`} style={timed(revealAt + 110)}>
            <div><p className="text-xs font-bold uppercase tracking-wider text-white/75">Today’s total</p><p className="mt-1 text-xs text-white/60">Includes this workout</p></div>
            <p className="shrink-0 text-2xl font-black tabular-nums">{slide.dailyTotal} <span className="text-sm font-semibold text-white/65">pts</span></p>
          </div>
        )}
        {!!slide.comparison?.length && (
          <dl className={`jf-story-comparison ${rise}`} style={timed(revealAt + 120)}>
            {slide.comparison.map((bar) => (
              <div key={bar.label} data-current={bar.today || undefined}>
                <dt>{bar.label}</dt><dd>{bar.value}</dd>
                <div className="jf-story-comparison-track" aria-hidden="true"><span style={{ width: `${bar.share * 100}%` }} /></div>
              </div>
            ))}
          </dl>
        )}
        {!!slide.sources?.length && (
          <ul className={`jf-story-sources ${rise}`} style={timed(revealAt + 110)} aria-label="Point sources">
            {slide.sources.map((source) => <li key={source.label}>{source.label} <strong>+{formatLeaguePoints(source.points)}</strong></li>)}
          </ul>
        )}
        {!rival && children && <div className={rise} style={timed(revealAt + 120)}>{children}</div>}
      </div>
      {actions && <div className="jf-story-actions">{actions}</div>}
    </article>
  );
}
