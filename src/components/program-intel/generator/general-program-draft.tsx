import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EditWithAiSheet } from "@/components/program-ai/edit-with-ai";
import { createTemplate, type TrainingStyle } from "@/lib/pl-programs";

/**
 * General programming uses the existing template engine, not the athlete pipeline.
 * No client ID, records, inferred setup, or client notes enter this component.
 * Only coach-entered general directions in the template editor go to the model.
 */
export function GeneralProgramDraft() {
  const qc = useQueryClient();
  const [style, setStyle] = useState<TrainingStyle>("bodybuilding");
  const [weeks, setWeeks] = useState(4);
  const [days, setDays] = useState(4);
  const [draft, setDraft] = useState<{ id: string; name: string; instruction: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);
  const create = async () => {
    if (creating.current) return;
    if (draft) { setOpen(true); return; }
    creating.current = true;
    setBusy(true);
    try {
      const name = "General " + style + " draft";
      const payload = { weeks_data: Array.from({ length: weeks }, (_, w) => ({
        week_index: w + 1,
        days: Array.from({ length: days }, (_, d) => ({ day_index: d + 1, title: "Day " + (d + 1), rows: [] })),
      })) };
      const template = await createTemplate({ name, template_type: "block", training_style: style, weeks, days_per_week: days, visibility: "private", payload });
      setDraft({ id: template.id, name, instruction: "Build this general " + style + " program for " + weeks + " weeks, " + days + " days per week. Fill every workout with exercises, sets, reps, effort targets and progression. Use relative effort, not invented starting weights." });
      setOpen(true);
      void qc.invalidateQueries({ queryKey: ["pl-templates"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create the draft.");
    } finally {
      creating.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3" data-testid="general-program-draft">
      <div>
        <p className="text-sm font-semibold">Build a general program with Cleo</p>
        <p className="mt-1 text-xs text-muted-foreground">Build and review a private library draft here. Client history and saved client notes are not included. Enter only general training instructions, without names, health details or other private records.</p>
      </div>
      {!draft && <div className="grid grid-cols-3 gap-2">
        <label className="min-w-0 space-y-1 text-xs text-muted-foreground">Style
          <select className="h-10 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground" value={style} onChange={e => setStyle(e.target.value as TrainingStyle)} disabled={busy}>
            <option value="bodybuilding">Bodybuilding</option><option value="powerlifting">Powerlifting</option><option value="strength">Strength</option><option value="lifestyle">General fitness</option><option value="hybrid">Hybrid</option>
          </select>
        </label>
        <label className="min-w-0 space-y-1 text-xs text-muted-foreground">Weeks
          <select className="h-10 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground" value={weeks} onChange={e => setWeeks(Number(e.target.value))} disabled={busy}>
            {Array.from({ length: 12 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="min-w-0 space-y-1 text-xs text-muted-foreground">Days/week
          <select className="h-10 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground" value={days} onChange={e => setDays(Number(e.target.value))} disabled={busy}>
            {Array.from({ length: 7 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>}
      <Button className="h-11 w-full" onClick={() => void create()} disabled={busy}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{draft ? "Continue general draft" : "Build with Cleo"}
      </Button>
      {draft && <Button variant="outline" className="h-11 w-full" asChild><Link to="/admin/program-library/$templateId" params={{ templateId: draft.id }}>Open draft for review and assignment</Link></Button>}
      {draft && open && <EditWithAiSheet open onOpenChange={setOpen} target={{ kind: "template", templateId: draft.id }} title={draft.name} initialText={draft.instruction} onApplied={() => { void qc.invalidateQueries({ queryKey: ["pl-templates"] }); }} />}
    </div>
  );
}
