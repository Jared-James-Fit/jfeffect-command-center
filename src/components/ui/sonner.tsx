import { Toaster as Sonner } from "sonner";
import { AlertCircle, AlertTriangle, Check, Info, Loader2 } from "lucide-react";
import { installToastSystem } from "@/lib/toast-system";

installToastSystem();

type ToasterProps = React.ComponentProps<typeof Sonner>;

/**
 * The app's shared floating confirmation, positioned above bottom controls by the
 * viewport offsets in styles.css. Look: `.toaster`
 * rules in styles.css. Behaviour (one at a time, dedupe, timing): toast-system.ts.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      className="toaster group"
      position="bottom-center"
      offset={{ bottom: "var(--toast-bottom)" }}
      mobileOffset={{ bottom: "var(--toast-bottom)", left: "max(16px, env(safe-area-inset-left))", right: "max(16px, env(safe-area-inset-right))" }}
      visibleToasts={1}
      gap={8}
      icons={{
        success: <Check className="size-4 text-emerald-500" strokeWidth={2.75} />,
        error: <AlertCircle className="size-4 text-red-500" strokeWidth={2.5} />,
        warning: <AlertTriangle className="size-4 text-amber-500" strokeWidth={2.5} />,
        info: <Info className="size-4 text-muted-foreground" strokeWidth={2.5} />,
        loading: <Loader2 className="size-4 animate-spin text-muted-foreground" />,
      }}
      toastOptions={{ unstyled: false, classNames: { toast: "jf-toast", title: "jf-toast-title", description: "jf-toast-desc", actionButton: "jf-toast-action", cancelButton: "jf-toast-cancel", icon: "jf-toast-icon" } }}
      {...props}
    />
  );
};

export { Toaster };
