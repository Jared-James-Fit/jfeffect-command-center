import type { MuscleRecovery } from "@/lib/analytics/today-recovery";

export function MuscleActivityContributions({ muscle }: { muscle: MuscleRecovery }) {
  if (!muscle.activities?.length) return null;
  const byImpact = [...muscle.activities].sort((a, b) => b.remaining - a.remaining);
  return (
    <div className="mt-2 space-y-1 text-xs text-muted-foreground">
      <p className="font-medium text-foreground">External activity</p>
      {byImpact.slice(0, 4).map((event) => (
        <p key={event.id}>
          {event.name} · {event.day} ·{" "}
          {event.remaining >= 0.5 ? "High" : event.remaining >= 0.2 ? "Moderate" : "Low"} estimated
          fatigue remaining
        </p>
      ))}
      {byImpact.length > 4 && <p>{byImpact.length - 4} other recent activities contributed.</p>}
    </div>
  );
}
