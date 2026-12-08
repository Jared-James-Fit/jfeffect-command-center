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
        {opening && slide.competition ? (
          <div className="mx-auto w-full max-w-sm">
            {slide.competition.achievement && (
              <div className={rise} style={timed(100)}>
                <h2 className="text-[clamp(1.9rem,8vw,3.25rem)] font-black leading-tight tracking-tight" data-recap-achievement>{slide.title}</h2>
                <p className="mt-2 text-sm leading-snug text-white/75">{slide.competition.achievement}</p>
                {slide.competition.rank && <p className="mt-3 text-sm font-semibold tabular-nums text-white/90">Monthly rank · {slide.competition.rank}</p>}
              </div>
            )}
            {!slide.competition.achievement && slide.competition.rank && (
              <div className={rise} style={timed(100)}>
                <p className="text-[clamp(3.5rem,16vw,6rem)] font-black leading-none tracking-tight tabular-nums">{slide.competition.rank}</p>
                <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-white/70">Monthly rank</p>
              </div>
            )}
            {!slide.competition.achievement && <h2 className={`mt-4 text-[clamp(1.35rem,6vw,2rem)] font-black leading-tight tracking-tight ${rise}`} style={timed(210)}>{slide.title}</h2>}
            {(slide.competition.workout != null || slide.competition.today != null) && (
              <dl className={`mt-5 grid gap-2 ${slide.competition.workout != null && slide.competition.today != null ? "grid-cols-2" : "grid-cols-1"} ${rise}`} style={timed(330)}>
                {[
                  { label: "This workout", value: slide.competition.workout },
                  { label: "Today’s total", value: slide.competition.today },
                ].filter((metric) => metric.value != null).map((metric) => (
                  <div key={metric.label} className="rounded-xl border border-white/15 bg-white/[0.06] p-3 text-left">
                    <dt className="text-xs font-semibold text-white/70">{metric.label}</dt>
                    <dd className="mt-1 text-[clamp(1.25rem,6vw,2rem)] font-black tabular-nums">{metric.value} <span className="text-xs font-semibold text-white/70">pts</span></dd>
                  </div>
                ))}
              </dl>
            )}
            {slide.competition.rival && (
              <div className={`mt-3 flex items-center justify-between gap-3 border-t border-white/15 pt-3 text-left ${rise}`} style={timed(480)}>
                <div className="min-w-0"><p className="text-xs text-white/70">{slide.competition.rival.label}</p><p className="truncate text-sm font-bold">{slide.competition.rival.name}</p></div>
                <p className="shrink-0 text-sm font-bold tabular-nums">{slide.competition.rival.gap}</p>
              </div>
            )}
            {slide.competition.status && <p className={`mt-3 text-sm text-white/70 ${rise}`} style={timed(480)}>{slide.competition.status}</p>}
          </div>
        ) : rank || points ? <>{hero}{headline}</> : <>{headline}{hero}</>}
        {rival && <div className={rise} style={timed(revealAt)}>{children}</div>}
        {slide.detail && !slide.dailyTotal && !slide.competition && (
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
