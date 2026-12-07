import { useState } from "react";
import { PenLine } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth";
import { AccountPovBanner, AccountPovFrame } from "@/components/pov/account-pov-chrome";
import { exitCoachPov } from "@/lib/pov/coach-pov-browser";
import { timeLeft } from "@/lib/pov/pov-rules";

/** Real coach workspace POV, with the same red chrome as client POV. */
export function CoachPovChrome() {
  const { coachPov, setCoachPovMode } = useAuth();
  const [exiting, setExiting] = useState(false);
  const [switching,setSwitching]=useState(false);
  if (!coachPov) return null;
  const finance=coachPov.targetRole==="finance";
  const editing=!finance && coachPov.mode==="edit" && Date.parse(coachPov.editUntil??"")>Date.now();
  const toggle=async()=>{
    if(switching||exiting||!setCoachPovMode)return;
    setSwitching(true);
    try {await setCoachPovMode(editing?"view":"edit");}
    catch(e){toast.error(e instanceof Error?e.message:"Could not change coach POV mode");}
    finally {setSwitching(false);}
  };
  return (
    <>
      <AccountPovFrame />
      <AccountPovBanner
        name={coachPov.name}
        mode={editing?"edit":"view"}
        status={exiting ? "Returning to admin…" : editing ? `Editing profile & tasks · ${timeLeft(coachPov.editUntil??null)} left` : finance?"Finance POV · View only":"Coach POV · View only"}
        onExit={() => {
          if (exiting) return;
          setExiting(true);
          void exitCoachPov();
        }}
      >
        {!finance && <label className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-xs font-semibold hover:bg-destructive/10" data-coach-pov-edit-toggle>
          <PenLine className="h-3.5 w-3.5" aria-hidden />
          <span>Edit</span>
          <Switch checked={editing} disabled={switching||exiting||!setCoachPovMode} onCheckedChange={()=>void toggle()} aria-label="Edit coach profile and assigned task status" />
        </label>}
      </AccountPovBanner>
    </>
  );
}
