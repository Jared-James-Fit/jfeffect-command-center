import { Link } from "@tanstack/react-router";
import { ArrowRight, BookOpen, CircleHelp } from "lucide-react";
import { openTutorial } from "@/lib/tutorials/open";
import { cn } from "@/lib/utils";
import { BuildWithCleoRow } from "@/components/premium/premium-ui";
import { Button } from "@/components/ui/button";
import { PROGRAM_ADD_ACTIONS } from "@/components/workouts/add-menu";

/** Browsing starts in the JF library, with Crew beside it. Build and Import open their own tools. */
export function ProgramStartOptions({ className, browse = true }: { className?: string; browse?: boolean }) {
  return (
    <div className={cn("space-y-2", className)} data-program-start-options>
      {browse && (
        <Button asChild className="min-h-12 w-full justify-between px-4">
          <Link to="/portal/programs" search={{ tab: "jf" }} data-start-way="browse">
            <span className="inline-flex items-center gap-2"><BookOpen aria-hidden /> Browse programs</span>
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      )}
      {/* the Workouts + menu's actions (PROGRAM_ADD_ACTIONS), in its order; a tile uses the short label */}
      <div className="grid grid-cols-3 gap-2">
        {PROGRAM_ADD_ACTIONS.filter((a) => a.key !== "browse").map((a) => (
          <Button key={a.key} asChild variant="outline" className="h-auto min-h-16 flex-col gap-1 whitespace-normal px-1.5 py-2 text-center text-[12.5px] leading-tight">
            <Link to={a.to as any} search={(a.search ?? {}) as any} data-start-way={a.key === "upload" ? "import" : a.key}>
              <a.icon aria-hidden /> {a.short}
            </Link>
          </Button>
        ))}
      </div>
      <BuildWithCleoRow className="rounded-xl border text-left" />
      <HowItWorksLink className="mx-auto" />
    </div>
  );
}

/** Opens the animated "How to add a program" walkthrough (the portal's tutorial gate shows it). */
export function HowItWorksLink({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={() => openTutorial("programs")}
      className={cn("flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-muted-foreground transition hover:text-foreground", className)}
      data-add-program-how
    >
      <CircleHelp className="h-4 w-4" aria-hidden /> How it works
    </button>
  );
}
