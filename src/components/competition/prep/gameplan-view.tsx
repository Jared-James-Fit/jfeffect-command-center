import { worksheetOptions, WORKSHEET_ATTEMPTS } from "@/lib/competition/worksheet";
import { entryTime, type Timeline } from "@/lib/competition/event-timeline";
/**
 * The gameplan as everyone reads it (coach, athlete, the meet-day screen):
 * attempts, each lift's warm-ups as its own small table, rack heights and gear,
 * the day's food and fluids, and who does what. Every block says what it is
 * (confirmed, from their records, a suggestion, not known yet). kg first with
 * lb beside it, in the same order on every screen and in the PDF.
 */
import { cn } from "@/lib/utils";
import { attemptCondition, attemptOptions, LIFTS, projectionDetails, rackText, SOURCE_WORD, type GameplanDoc, type PlanStatus } from "@/lib/competition/gameplan";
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
        <table className="w-full text-sm tabular-nums">
          <thead className="bg-muted text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="p-1.5 text-left font-medium">Lift</th>
              <th scope="col" className="p-1.5 text-left font-medium">Attempt (kg)</th>
              <th scope="col" className="p-1.5 text-center font-medium bg-red-100 text-red-900 dark:bg-red-950/60 dark:text-red-100">Lower</th>
              <th scope="col" className="p-1.5 text-center font-medium bg-amber-100 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100">Middle</th>
              <th scope="col" className="p-1.5 text-center font-medium bg-green-100 text-green-900 dark:bg-green-950/60 dark:text-green-100">Top end</th>
            </tr>
          </thead>
          {LIFTS.map((lift) => {
            const a = plan.attempts[lift];
            const rows = attemptOptions(a, incrementKg);
            return (
              <tbody key={lift} className="border-t border-border">
                {rows.map((row, index) => (
                  <tr key={index} className="even:bg-muted/30" data-attempt-row={index === 0 ? lift : undefined}>
                    {index === 0 ? (
                      <th scope="rowgroup" rowSpan={3} className="p-1.5 text-left align-top">
                        {WORD[lift]}
                        <span className="block max-w-32 text-xs font-normal text-muted-foreground" title={a?.note ?? undefined}>
                          {a?.source === "athlete" ? "Athlete-reported" : a?.status === "unconfirmed" || !a ? "Needs input" : SOURCE_WORD[a.source]}
                        </span>
                        {compact && lift !== "deadlift" ? <span className="block text-[11px] font-normal text-muted-foreground">{rackFor(lift)}</span> : null}
                        {opportunities.filter(item => item.lift === lift && item.required != null).map(item =>
                          <span key={item.id ?? item.title} className="block text-xs font-normal">
                            {item.title} · {item.required} kg{item.standardAttemptKg ? ` (${item.standardAttemptKg} kg standard)` : ""}
                          </span>)}
                      </th>
                    ) : null}
                    <td className="p-1.5"> {["Opener", "Second", "Third"][index]}
                      {feedback.filter(item => item.key === `${lift}.${ATTEMPTS[index]}`).map(item => <InlineAthleteFeedback key={item.key} item={item} />)}
                    </td>
                    {(["conservative", "preferred", "aggressive"] as const).map(path => {
                      const key = WORKSHEET_ATTEMPTS[index];
                      const kg = key ? worksheetOptions(a, key)[path === "conservative" ? 0 : path === "preferred" ? 1 : 2] ?? null : null;
                      const condition = attemptCondition(rows, index, kg, incrementKg);
                      return (
                        <td key={path} className={cn("p-2 text-center align-top text-base font-semibold", path === "conservative" && "bg-red-100 text-red-900 dark:bg-red-950/60 dark:text-red-100", path === "preferred" && "bg-amber-100 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100", path === "aggressive" && "bg-green-100 text-green-900 dark:bg-green-950/60 dark:text-green-100")}>
                          {kg ?? <span className="text-muted-foreground" aria-label="No supported option">–</span>}
                          {condition ? <span className="block text-[10px] font-normal text-muted-foreground">≤ {kg == null ? "" : kg - incrementKg} prior</span> : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
          {([["Opening total", totals.opening, false], ["Conservative", totals.conservative.kg, totals.conservative.usesPreferred],
            ["Preferred", totals.preferred.kg, false], ["Aggressive", totals.aggressive.kg, totals.aggressive.usesPreferred]] as const)
            .filter(([, kg]) => kg != null).map(([label, kg, fallback]) => (
              <div key={label} className="flex gap-1.5"><dt className="text-muted-foreground">{label}</dt><dd className="font-semibold">{kg} kg{fallback ? "*" : ""}</dd></div>
            ))}
        </dl>
        <p className="text-xs text-muted-foreground">
          Lower after a hard make, middle when it moves as planned, top end after a clean, easy make. After a miss, repeat and correct the cause.
          {totals.conservative.usesPreferred || totals.aggressive.usesPreferred ? " *Totals use preferred weights where that path has no alternative." : ""}
        </p>
      </section>

      {lifts.some((l) => plan.warmups[l]?.rows.length) ? (
        <section className="grid gap-3 sm:grid-cols-3" data-gameplan-warmups>
          {LIFTS.map((l) => {
            const w = plan.warmups[l];
            if (!w?.rows.length) return null;
            return (
              <div key={l} className="border-t border-border py-3" data-warmup-lift={l}>
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-[15px] font-semibold">{WORD[l]} warm-ups</h3>
                  <StatusWord status={asTiming(w.status)} />
                </div>
                {compact && l !== "deadlift" ? <p className="text-xs text-muted-foreground">{rackFor(l)}</p> : null}
                <table className="mt-1 w-full text-[15px] tabular-nums">
                  <tbody>
                    {w.rows.map((r, i) => (
                      <tr key={i} className="border-t border-border first:border-0">
                        <td className="py-1.5"><Weight kg={r.kg} />
                          {r.note ? <span className="block text-xs text-muted-foreground">{r.note}</span> : null}
                          {feedback.filter(item => item.key === `${l}.warmup.${i}`).map(item => <InlineAthleteFeedback key={item.key} item={item} />)}
                        </td>
                        <td className="py-1.5 text-right font-semibold">×{r.reps}</td>
                        {!compact || timeline ? (
                          <td className="w-24 py-1.5 text-right text-[12px] text-muted-foreground">
                            {warmupTiming.get(`${l}_wu_${i + 1}`)?.at != null
                              ? entryTime(warmupTiming.get(`${l}_wu_${i + 1}`)!)
                              : r.minutesBefore != null ? `${r.minutesBefore} min out` : ""}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                    {plan.attempts[l]?.opener != null ? (
                      <tr className="border-t border-border">
                        <td className="py-1.5 text-[13px] text-muted-foreground">Opener</td>
                        <td className="py-1.5 text-right"><span className="font-semibold text-primary">{plan.attempts[l]!.opener} kg</span></td>
                        {!compact || timeline ? <td /> : null}
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            );
          })}
        </section>
      ) : null}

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

      {(["squat", "bench", "deadlift"] as const).some((l) => plan.cues?.[l]?.length) || plan.instructions?.length ? (
        <section className="border-t border-border py-3" data-gameplan-cues>
          <h3 className="text-[15px] font-semibold">Technical cues and instructions</h3>
          <dl className="mt-1 grid grid-cols-[5.5rem_1fr] gap-y-1 text-[14.5px]">
            {(["squat", "bench", "deadlift"] as const)
              .filter((l) => plan.cues?.[l]?.length)
              .map((l) => (
                <div key={l} className="contents">
                  <dt className="capitalize text-muted-foreground">{l}</dt>
                  <dd>{plan.cues![l]!.join(" · ")}</dd>
                </div>
              ))}
          </dl>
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
