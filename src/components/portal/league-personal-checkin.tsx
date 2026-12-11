import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { savePersonalLeagueCheckin } from "@/lib/workouts/recap-league.queries";

export function LeaguePersonalCheckin({ onSaved }: { onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const input = "min-h-11 rounded-lg border border-white/20 bg-[#242429] px-3 text-white";
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    try {
      if (!await savePersonalLeagueCheckin(Number(data.get("training")), Number(data.get("recovery")), String(data.get("focus")))) {
        throw new Error("Your check-in is still open.");
      }
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t save your check-in.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={save}>
      <p className="text-sm text-white/75">A private look back at your week.</p>
      {[["training", "How did training go?"], ["recovery", "How recovered did you feel?"]].map(([key, label]) => (
        <label key={key} className="grid gap-1.5 text-sm font-semibold">
          {label}
          <select name={key} className={input} defaultValue="" required>
            <option value="" disabled>Select a rating</option>
            {["Very low", "Low", "Moderate", "Good", "Excellent"].map((word, i) => <option value={i + 1} key={word}>{word}</option>)}
          </select>
        </label>
      ))}
      <label className="grid gap-1.5 text-sm font-semibold">
        What will you focus on next week?
        <select name="focus" className={input} defaultValue="" required>
          <option value="" disabled>Choose a focus</option>
          <option value="training">Training execution</option>
          <option value="recovery">Recovery</option>
          <option value="nutrition">Nutrition</option>
          <option value="consistency">Consistency</option>
        </select>
      </label>
      <button type="submit" disabled={busy} className="min-h-11 w-full rounded-xl bg-white px-4 text-sm font-bold text-[#131318] disabled:opacity-50">
        {busy ? "Saving…" : "Save check-in"}
      </button>
    </form>
  );
}
