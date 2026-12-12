/**
 * Log food › Paste (Smart Import, Dec 12 2026): what they ate, or a day of a
 * plan, pasted from notes, a message or an AI. Read on the phone
 * (food-log-paste.ts: their own foods, the staples, the cookbook's; no AI, no
 * credits), checked, then logged as one entry a meal with one Undo. A line
 * it can't read is never guessed: drop it, or type the meal's macros.
 */
import { useMemo, useState } from "react";
import { Check, ClipboardPaste, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useStudioFoods } from "@/components/nutrition-studio/use-studio-foods";
import { pasteMealMacros, pasteMealText, readPastedFood, type PasteMeal } from "@/lib/food-log-paste";
import type { Macros } from "@/lib/nutrition-studio/model";
import { useLogFoods } from "./food-log-context";

type Row = { meal: PasteMeal; dropped: Set<number>; typed: Record<"kcal" | "protein" | "carbs" | "fat", string> | null; removed: boolean };

const r1 = (n: number) => Math.round(n * 10) / 10;
const fmt = (m: Macros) => `${Math.round(m.kcal).toLocaleString("en-CA")} kcal · ${Math.round(m.protein)} P · ${Math.round(m.carbs)} C · ${Math.round(m.fat)} F`;

function typedMacros(t: Row["typed"]): Macros | null {
  if (!t) return null;
  const n = (s: string) => (s.trim() === "" ? null : Number(s));
  const [kcal, protein, carbs, fat] = [n(t.kcal), n(t.protein), n(t.carbs), n(t.fat)];
  if ([protein, carbs, fat].some((v) => v == null || !Number.isFinite(v) || v < 0)) return null;
  const k = kcal != null && Number.isFinite(kcal) && kcal >= 0 ? kcal : protein! * 4 + carbs! * 4 + fat! * 9;
  return { kcal: k, protein: protein!, carbs: carbs!, fat: fat! };
}

export function PasteFoodTab({ loggedAt, onDone }: { loggedAt: string | undefined; onDone: () => void }) {
  // their own foods and the cookbook's recipes are read first, then the staples
  const { all: foods, readable: customs } = useStudioFoods();
  const logFoods = useLogFoods();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);

  const read = () => {
    const meals = readPastedFood(text, foods, customs);
    if (!meals.length) {
      toast.error("Nothing to log in that. Try one food a line, like “200g chicken breast”.");
      return;
    }
    setRows(meals.map((meal) => ({ meal, dropped: new Set(), typed: null, removed: false })));
  };
  const patch = (i: number, p: Partial<Row>) => setRows((list) => list && list.map((r, j) => (j === i ? { ...r, ...p } : r)));

  const live = useMemo(() => (rows ?? []).map((r, i) => ({ r, i })).filter(({ r }) => !r.removed), [rows]);
  const totals = live.map(({ r }) => pasteMealMacros(r.meal, r.dropped, typedMacros(r.typed)));
  const waiting = totals.filter((t) => !t).length;
  const sum = totals.reduce<Macros>((a, t) => (t ? { kcal: a.kcal + t.kcal, protein: a.protein + t.protein, carbs: a.carbs + t.carbs, fat: a.fat + t.fat } : a), { kcal: 0, protein: 0, carbs: 0, fat: 0 });

  const log = async () => {
    if (!live.length || waiting) return;
    setBusy(true);
    const meals = live.map(({ r }, k) => {
      const m = totals[k]!;
      return {
        name: r.meal.title,
        calories: Math.round(m.kcal),
        protein_g: r1(m.protein),
        carbs_g: r1(m.carbs),
        fat_g: r1(m.fat),
        source: "manual" as const,
        raw_text: pasteMealText(r.meal, r.dropped) || null,
        logged_at: loggedAt,
      };
    });
    const saved = await logFoods(meals);
    setBusy(false);
    if (saved === meals.length) {
      setRows(null);
      setText("");
      onDone();
    } else if (saved > 0) {
      // the ones that saved leave the list; the rest wait to be tried again
      const done = new Set(live.slice(0, saved).map(({ i }) => i));
      setRows((list) => list && list.map((r, j) => (done.has(j) ? { ...r, removed: true } : r)));
    }
  };

  if (!rows)
    return (
      <div className="space-y-3" data-paste-food>
        <p className="text-[13px] text-muted-foreground">What you ate, or a day of your plan. Meals split at “Breakfast”, “Meal 2” and so on; one food a line.</p>
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={"Breakfast\n3 eggs\n2 slices bread\n\nLunch\n200g chicken breast\n150g cooked rice"}
          className="min-h-[200px] text-base"
          aria-label="What you ate"
        />
        <Button className="h-12 w-full" disabled={!text.trim()} onClick={read} data-paste-food-read>
          <ClipboardPaste className="mr-2 h-4 w-4" /> Read it
        </Button>
      </div>
    );

  return (
    <div className="space-y-3" data-paste-food-review>
      {live.map(({ r, i }, k) => {
        const total = totals[k];
        return (
          <section key={i} className="rounded-2xl border border-border p-3" data-paste-meal>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-semibold">{r.meal.title}</div>
                <div className={cn("text-[12.5px]", total ? "text-muted-foreground" : "font-medium text-warning")}>
                  {total ? `${fmt(total)}${r.typed ? " · as typed" : r.meal.written ? " · as written" : ""}` : "Some of it couldn't be read"}
                </div>
              </div>
              <button type="button" onClick={() => patch(i, { removed: true })} className="h-8 rounded-lg px-2 text-muted-foreground hover:bg-secondary" aria-label={`Don't log ${r.meal.title}`}>
                <X className="h-4 w-4" />
              </button>
            </div>
            {r.meal.lines.length > 0 && (
              <ul className="mt-2 space-y-1">
                {r.meal.lines.map((l, li) => {
                  const off = r.dropped.has(li);
                  return (
                    <li key={li} className={cn("flex items-center gap-2 text-[13px]", off && "opacity-45 line-through")}>
                      {l.macros ? <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden /> : <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-warning" aria-hidden />}
                      <span className="min-w-0 flex-1 truncate">
                        {l.text}
                        {!l.macros && !off && <span className="text-muted-foreground"> · couldn't read</span>}
                      </span>
                      {!l.macros && !r.meal.written && !r.typed && (
                        <button
                          type="button"
                          onClick={() => {
                            const d = new Set(r.dropped);
                            if (off) d.delete(li);
                            else d.add(li);
                            patch(i, { dropped: d });
                          }}
                          className="h-7 shrink-0 rounded-md px-2 text-[12px] font-medium text-muted-foreground hover:bg-secondary"
                        >
                          {off ? "Keep" : "Drop"}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {!r.meal.written && (r.typed || !total) && (
              <div className="mt-2">
                {r.typed ? (
                  <div className="grid grid-cols-4 gap-1.5" data-paste-meal-macros>
                    {(["kcal", "protein", "carbs", "fat"] as const).map((key) => (
                      <Input
                        key={key}
                        inputMode="decimal"
                        aria-label={key === "kcal" ? "Calories" : key}
                        placeholder={key === "kcal" ? "kcal" : key[0].toUpperCase() + " g"}
                        value={r.typed![key]}
                        onChange={(e) => patch(i, { typed: { ...r.typed!, [key]: e.target.value.replace(/[^\d.]/g, "").slice(0, 6) } })}
                        className="h-9 text-base"
                      />
                    ))}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => patch(i, { typed: { kcal: "", protein: "", carbs: "", fat: "" } })}
                    className="text-[13px] font-semibold underline"
                  >
                    Type this meal's macros
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })}
      {waiting > 0 && <p className="text-center text-[12.5px] text-muted-foreground">Drop what couldn't be read, or type that meal's macros.</p>}
      <div className="flex gap-2">
        <Button variant="secondary" className="h-12" disabled={busy} onClick={() => setRows(null)}>
          Back
        </Button>
        <Button className="h-12 flex-1" disabled={!live.length || waiting > 0 || busy} onClick={() => void log()} data-paste-food-log>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Log {live.length === 1 ? "it" : `${live.length} meals`}
          {live.length && !waiting ? ` · ${Math.round(sum.kcal).toLocaleString("en-CA")} kcal` : ""}
        </Button>
      </div>
    </div>
  );
}
