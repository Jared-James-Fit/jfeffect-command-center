import { Target } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { SectionErrorBoundary } from "@/components/section-error-boundary";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { MacroTargetsChart } from "./MacroTargetsChart";
import { FoodLogEntry } from "./TodaysIntakeCard";

type DailyTargetsProps = {
  targets?: Omit<ComponentProps<typeof MacroTargetsChart>, "compact">;
  title?: string;
  source?: ReactNode;
  action?: ReactNode;
  details?: ReactNode;
  children?: ReactNode;
  className?: string;
  freeMember?: boolean;
};

/** One place to read the selected day's targets and open the account's food log. */
export function DailyTargetsCard({
  targets, title = "Daily targets", source, action, details, children, className, freeMember,
}: DailyTargetsProps) {
  return (
    <Card className={cn("overflow-hidden", className)} data-daily-targets>
      <SectionErrorBoundary label="Nutrition targets">
        <div className="space-y-3 p-4 md:p-5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold">
              <Target className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              {title}
            </h2>
            {action}
          </div>
          {source && <div className="text-xs text-muted-foreground">{source}</div>}
          {targets && <MacroTargetsChart {...targets} compact />}
          {children}
          {details}
        </div>
      </SectionErrorBoundary>
      <SectionErrorBoundary label="Food log">
        <FoodLogEntry freeMember={freeMember} />
      </SectionErrorBoundary>
    </Card>
  );
}
