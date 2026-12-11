import { forwardRef } from "react";
import { ArrowLeft, X } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface HeaderActionProps extends Omit<ButtonProps, "asChild" | "children" | "size" | "variant"> {
  action?: "back" | "close";
  label?: string;
  iconOnly?: boolean;
}

export const HeaderAction = forwardRef<HTMLButtonElement, HeaderActionProps>(
  ({ action = "back", label = action === "back" ? "Back" : "Close", iconOnly, className, ...props }, ref) => {
    const Icon = action === "back" ? ArrowLeft : X;
    return (
      <Button
        ref={ref}
        type="button"
        variant="ghost"
        aria-label={label}
        className={cn(
          "h-11 min-w-11 shrink-0 gap-1.5 rounded-full border border-border bg-muted/50 px-3 py-0 hover:bg-muted",
          iconOnly && "w-11 px-0",
          className,
        )}
        {...props}
      >
        <Icon aria-hidden="true" />
        <span className={iconOnly ? "sr-only" : "max-[359px]:sr-only"}>{label}</span>
      </Button>
    );
  },
);
HeaderAction.displayName = "HeaderAction";
