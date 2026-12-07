import { useState } from "react";
import { useAuth } from "@/lib/auth";
import { AccountPovBanner, AccountPovFrame } from "@/components/pov/account-pov-chrome";
import { exitCoachPov } from "@/lib/pov/coach-pov-browser";

/** Real coach workspace POV, using the exact same red chrome as client POV. */
export function CoachPovChrome() {
  const { coachPov } = useAuth();
  const [exiting, setExiting] = useState(false);
  if (!coachPov) return null;
  return (
    <>
      <AccountPovFrame />
      <AccountPovBanner
        name={coachPov.name}
        status={exiting ? "Returning to admin…" : "Coach POV · View only"}
        onExit={() => {
          if (exiting) return;
          setExiting(true);
          void exitCoachPov();
        }}
      />
    </>
  );
}
