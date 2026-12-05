import { AttemptMatrix } from "./attempt-matrix";
import { entryTime, type Timeline } from "@/lib/competition/event-timeline";
/**
 * The gameplan as everyone reads it (coach, athlete, the meet-day screen):
 * attempts, each lift's warm-ups as its own small table, rack heights and gear,
 * the day's food and fluids, and who does what. Every block says what it is
 * (confirmed, from their records, a suggestion, not known yet). kg first with
 * lb beside it, in the same order on every screen and in the PDF.
 */
import { cn } from "@/lib/utils";
import { LIFTS, projectionDetails, rackText, SOURCE_WORD } from "@/lib/competition/gameplan";
import type { GameplanDoc, PlanStatus } from "@/lib/competition/gameplan";
import { toLb } from "@/lib/competition/rules";
import type { Lift } from "@/lib/competition/types";
import { StatusWord } from "./prep-ui";
import { ATTEMPTS, type reviewFeedback } from "@/lib/competition/attempt-confirmation";

function InlineAthleteFeedback({ item }: { item: ReturnType<typeof reviewFeedback>[number] }) {
  return <p id={`gameplan-feedback-${item.key}`} data-gameplan-feedback className="mt-0.5 break-words text-xs text-muted-foreground">
    <span className="font-medium text-warning">Athlete feedback</span>
    {item.requested ? <span> · {item.key.includes(".warmup.") && /^\d+(?:[.,]\d+)?$/.test(item.requested) ? `${item.requested} kg` : item.requested}</span> : null}
    {item.note ? <span className="block">{item.note}</span> : null}
  </p>;
}

const WORD: Record<Lift, string> = { squat: "Squat", bench: "Bench", deadlift: "Deadlift" };
const asTiming = (s: PlanStatus) => (s === "recommended" ? "recommended" : s);

export function Weight({ kg, className }: { kg: number | null | undefined; className?: string }) {
  if (kg == null) return <span className={cn("text-muted-foreground", className)}>–</span>;
  return (
    <span className={cn("tabular-nums", className)}>
      <span className="font-semibold">{kg} kg</span>
      <span className="ml-1 text-[0.8em] text-muted-foreground">{toLb(kg)} lb</span>
    </span>
  );
}

export function GameplanView({ plan, compact = false, incrementKg = 2.5, feedback = [], opportunities = [], timeline }: {
  plan: GameplanDoc; compact?: boolean; incrementKg?: number;
  feedback?: ReturnType<typeof reviewFeedback>;
  timeline?: Timeline;
  opportunities?: { id?: string; lift: string; title: string; required: number | null; standardAttemptKg?: number }[];
}) {
  const totals = projectionDetails(plan, incrementKg);
  const lifts = LIFTS.filter((l) => plan.attempts[l] || plan.warmups[l]);
  const rackFor = (lift: "squat" | "bench") => rackText(plan.equipment.racks[lift]) || "Rack to confirm";
  const warmupTiming = new Map(timeline?.entries.filter(entry => entry.kind === "warmup_set").map(entry => [entry.key, entry]));
  return (
    <div className="space-y-3" data-gameplan-view>
      <section className="space-y-2" data-gameplan-attempts>
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="font-semibold">Attempt strategy</h3>
          <span className="text-xs text-muted-foreground">All weights in kg</span>
        </div>
        {LIFTS.map(lift => <section key={lift} className="border-b border-border pb-3" data-attempt-row={lift}>
          <div className="mb-2 flex items-baseline justify-between gap-2"><h4 className="text-base font-semibold">{WORD[lift]}</h4>
            <span className="text-xs text-muted-foreground">{plan.attempts[lift]?.status === "confirmed" ? SOURCE_WORD[plan.attempts[lift]?.source ?? "coach"] : "Provisional"}</span>
          </div>
          <div className="grid gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="min-w-0">
              <AttemptMatrix line={plan.attempts[lift]} lift={lift} step={incrementKg} />
              {plan.warmups[lift]?.rows.length ? <table className="mt-2 w-full text-sm tabular-nums" data-warmup-lift={lift}>
                <thead><tr className="text-xs text-muted-foreground"><th className="text-left font-normal">Warm-up kg</th><th className="text-right font-normal">Reps</th><th className="text-right font-normal">Timing</th></tr></thead>
                <tbody>{plan.warmups[lift]?.rows.map((r, i) => {
                  const at = warmupTiming.get(`${lift}_wu_${i + 1}`);
                  return <tr key={i} className="border-t border-border"><td className="py-1.5"><Weight kg={r.kg} />{r.note ? <span className="block text-xs text-muted-foreground">{r.note}</span> : null}
                    {feedback.filter(item => item.key === `${lift}.warmup.${i}`).map(item => <InlineAthleteFeedback key={item.key} item={item} />)}</td>
                    <td className="text-right">×{r.reps}</td><td className="text-right text-xs text-muted-foreground">{at?.at != null ? entryTime(at) : r.minutesBefore != null ? `${r.minutesBefore} min out` : "—"}</td></tr>;
                })}</tbody>
              </table> : null}
            </div>
            <div className="space-y-1 text-sm">
              {plan.attempts[lift]?.note ? <p>{plan.attempts[lift]?.note}</p> : null}
              {plan.cues[lift]?.map((cue, i) => <p key={i} className="text-muted-foreground">{cue}</p>)}
              {lift !== "deadlift" ? <p className="text-xs text-muted-foreground">{rackFor(lift)}</p> : null}
              {feedback.filter(item => item.key.startsWith(`${lift}.`) && !item.key.includes(".warmup.")).map(item => <InlineAthleteFeedback key={item.key} item={item} />)}
              {opportunities.filter(item => item.lift === lift && item.required != null).map(item => <p key={item.id ?? item.title} className="text-xs">{item.title} · {item.required} kg</p>)}
            </div>
          </div>
        </section>)}
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
          {([["Opening total", totals.opening, false], ["Conservative", totals.conservative.kg, totals.conservative.usesPreferred],
            ["Preferred", totals.preferred.kg, false], ["Aggressive", totals.aggressive.kg, totals.aggressive.usesPreferred]] as const)
            .filter(([, kg]) => kg != null).map(([label, kg, fallback]) => (
              <div key={label} className="flex gap-1.5"><dt className="text-muted-foreground">{label}</dt><dd className="font-semibold">{kg} kg{fallback ? "*" : ""}</dd></div>
            ))}
        </dl>
        <p className="text-xs text-muted-foreground">
          Use conservative after a hard make, preferred when it moves as planned, and aggressive after a clean, easy make. After a miss, repeat and correct the cause. A dash means there is no supported weight.
          {totals.conservative.usesPreferred || totals.aggressive.usesPreferred ? " *Totals use preferred weights where that path has no alternative." : ""}
        </p>
      </section>

      <section className="border-t border-border py-3" data-gameplan-equipment>
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-[15px] font-semibold">Racks and equipment</h3>
          <StatusWord status={asTiming(plan.equipment.status)} />
        </div>
        <dl className="mt-1 grid grid-cols-[5.5rem_1fr] gap-y-1 text-[14.5px]">
          <dt className="text-muted-foreground">Squat</dt>
          <dd>{rackText(plan.equipment.racks.squat) || <span className="text-muted-foreground">Not set yet</span>}</dd>
          <dt className="text-muted-foreground">Bench</dt>
          <dd>{rackText(plan.equipment.racks.bench) || <span className="text-muted-foreground">Not set yet</span>}</dd>
          {plan.equipment.gear.length ? (
            <>
              <dt className="text-muted-foreground">Gear</dt>
              <dd>{plan.equipment.gear.join(", ")}</dd>
            </>
          ) : null}
        </dl>
      </section>

      {plan.instructions?.length ? (
        <section className="border-t border-border py-3" data-gameplan-cues>
          <h3 className="text-[15px] font-semibold">Technical cues and instructions</h3>
          {plan.instructions?.length ? (
            <ul className="mt-2 space-y-1 text-[14px]">
              {plan.instructions.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {plan.day.afterWeighIn.length || plan.day.during.length || plan.day.caffeine || plan.day.notes.length ? <section className="border-t border-border py-3" data-gameplan-day>
        <h3 className="text-[15px] font-semibold">Food, fluids and the day</h3>
        <ul className="mt-1 space-y-1 text-[14.5px]">
          {[...plan.day.afterWeighIn, ...plan.day.during].map((t, i) => (
            <li key={i}>{t}</li>
          ))}
          {plan.day.caffeine ? <li>Caffeine: {plan.day.caffeine}</li> : null}
          {plan.day.notes.map((t, i) => (
            <li key={`n${i}`} className="text-muted-foreground">{t}</li>
          ))}
        </ul>
      </section> : null}

      {plan.contacts.length ? (
        <details className="border-t border-border py-3" data-gameplan-contacts>
          <summary className="cursor-pointer text-sm font-medium">Meet contacts</summary>
          <ul className="mt-1 space-y-1.5 text-[14.5px]">
            {plan.contacts.map((c, i) => (
              <li key={i}>
                <span className="font-medium">{c.name}</span> <span className="text-muted-foreground">· {c.role}</span>
                {c.phone ? (
                  <a className="ml-1 underline-offset-2 hover:underline" href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}>
                    {c.phone}
                  </a>
                ) : null}
                {c.responsibility ? <span className="block text-[12.5px] text-muted-foreground">{c.responsibility}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {plan.why.length && !compact ? (
        <details className="rounded-2xl border border-border px-4 py-3 text-[13px]">
          <summary className="cursor-pointer text-muted-foreground">Why these numbers</summary>
          <ul className="mt-2 space-y-1 text-muted-foreground">
            {plan.why.map((w, i) => (
              <li key={i}>· {w}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
