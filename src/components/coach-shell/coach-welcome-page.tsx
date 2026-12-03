import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { saveCoachOnboardingFn } from "@/lib/coach-shell/business.functions";
import { useMyBusiness } from "@/lib/coach-shell/use-my-business";

const SPECIALTIES = ["Powerlifting", "Bodybuilding", "Strength", "Nutrition", "Weight loss", "Athletes", "Rehab", "General fitness"];

/** A new coach's first screen: who they are, what they coach, then the places to start. */
export function CoachWelcomePage() {
  const biz = useMyBusiness();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [bio, setBio] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const save = useMutation({
    mutationFn: () => saveCoachOnboardingFn({ data: { bio, specialties: picked, finish: true } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["my-business"] }); navigate({ to: "/admin" }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const toggle = (s: string) => setPicked((p) => (p.includes(s) ? p.filter((x) => x !== s) : p.length < 8 ? [...p, s] : p));
  return (
    <div className="mx-auto max-w-lg space-y-4 p-4">
      <div>
        <h1 className="text-[22px] font-semibold">Welcome{biz.data?.name ? ` to ${biz.data.name}` : ""}</h1>
        <p className="text-[13px] text-muted-foreground">Two quick answers, then you're in.</p>
      </div>
      <Card className="space-y-3 p-4">
        <p className="text-[14px] font-medium">What do you coach?</p>
        <div className="flex flex-wrap gap-2">
          {SPECIALTIES.map((s) => (
            <button key={s} type="button" onClick={() => toggle(s)}
              className={`h-9 rounded-full border px-3 text-[13px] ${picked.includes(s) ? "border-foreground bg-foreground text-background" : "bg-background"}`}>{s}</button>
          ))}
        </div>
        <p className="text-[14px] font-medium">A line about you (optional)</p>
        <Textarea rows={3} maxLength={600} value={bio} onChange={(e) => setBio(e.target.value)} placeholder="Shown to your clients" />
        <Button loading={save.isPending} onClick={() => save.mutate()}>Start coaching</Button>
      </Card>
      <Card className="space-y-1 p-4 text-[13px] text-muted-foreground">
        <p className="font-medium text-foreground">Where to start</p>
        <p>Clients: invite your first client and assign a program.</p>
        <p>Programs: build one, or import a spreadsheet, document or photo.</p>
        <p>Nutrition: write or import a meal plan.</p>
      </Card>
    </div>
  );
}
