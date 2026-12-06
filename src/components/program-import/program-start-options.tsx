import { Link } from "@tanstack/react-router";
import { ArrowRight, BookOpen, Hammer, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { BuildWithCleoRow } from "@/components/premium/premium-ui";
import { Button } from "@/components/ui/button";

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
      <div className="grid grid-cols-2 gap-2">
        <Button asChild variant="outline" className="h-auto min-h-11 whitespace-normal px-2">
          <Link to="/portal/programs/new" data-start-way="build"><Hammer aria-hidden /> Build my own</Link>
        </Button>
        <Button asChild variant="outline" className="h-auto min-h-11 whitespace-normal px-2">
          <Link to="/portal/programs/import" data-start-way="import"><Upload aria-hidden /> Import a program</Link>
        </Button>
      </div>
      <BuildWithCleoRow className="rounded-xl border text-left" />
    </div>
  );
}
