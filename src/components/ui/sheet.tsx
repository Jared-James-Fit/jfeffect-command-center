"use client";

import * as React from "react";
import * as SheetPrimitive from "@radix-ui/react-dialog";
import { cva, type VariantProps } from "class-variance-authority";

import { HeaderAction } from "@/components/ui/header-action";
import { OverlayHeader, withOverlayNavigation, type OverlayHeaderProps } from "@/components/ui/overlay-header";
import { useSwipeDownToClose } from "@/hooks/use-swipe-down-to-close";
import { focusOverlayOnOpen, keepOpenForToasts } from "@/lib/overlay-focus";
import { cn } from "@/lib/utils";
import { OverlayLayerContext, useOverlayLayer } from "@/lib/overlay-layer";

const Sheet = SheetPrimitive.Root;

const SheetTrigger = SheetPrimitive.Trigger;

const SheetClose = SheetPrimitive.Close;

const SheetPortal = SheetPrimitive.Portal;

const SheetOverlay = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Overlay
    className={cn(
      "fixed inset-0 z-50 bg-black/80  data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
    ref={ref}
  />
));
SheetOverlay.displayName = SheetPrimitive.Overlay.displayName;

const sheetVariants = cva(
  "fixed z-50 gap-4 bg-background dark:bg-card p-6 shadow-lg transition ease-in-out focus:outline-none data-[state=closed]:duration-300 data-[state=open]:duration-500 data-[state=open]:animate-in data-[state=closed]:animate-out",
  {
    variants: {
      side: {
        top: "inset-x-0 top-0 border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top",
        // phone-column: a phone on its side keeps it a centered sheet (styles.css)
        bottom:
          "phone-column inset-x-0 bottom-0 max-h-[100dvh] border-t pb-[max(1.5rem,env(safe-area-inset-bottom))] data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom",
        left: "inset-y-0 left-0 h-full w-3/4 border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left sm:max-w-sm",
        right:
          "inset-y-0 right-0 h-full w-3/4 border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:max-w-sm",
      },
    },
    defaultVariants: {
      side: "right",
    },
  },
);

interface SheetContentProps
  extends
    React.ComponentPropsWithoutRef<typeof SheetPrimitive.Content>,
    VariantProps<typeof sheetVariants> {
  hideCloseButton?: boolean;
  /**
   * Bottom sheets that render nearly full-height sit under the iOS status bar
   * / Dynamic Island. Reserve the part of the inset intersecting the header.
   */
  safeTopClose?: boolean;
  /**
   * A bottom sheet with a grip: one swipe down closes it (Instagram's,
   * useSwipeDownToClose). Off by default, since a sheet whose content is
   * dragged itself (a press-and-hold reorder) would fight it.
   */
  swipeToClose?: boolean;
  /** The dim behind it (default: black at 80%). A sheet over a story keeps the story showing through. */
  overlayClassName?: string;
}

const SheetContent = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Content>,
  SheetContentProps
>(({ side = "right", className, overlayClassName, children, hideCloseButton, safeTopClose, swipeToClose, onOpenAutoFocus, onPointerDownOutside, style, ...props }, ref) => {
  const layer = useOverlayLayer();
  // swipe down to close: the sheet's own element, closed through Radix (a Close it holds) so onOpenChange runs as for ✕
  const [node, setNode] = React.useState<HTMLDivElement | null>(null);
  const dragClose = React.useRef<HTMLButtonElement | null>(null);
  const setRefs = React.useCallback(
    (n: HTMLDivElement | null) => {
      setNode(n);
      if (typeof ref === "function") ref(n);
      else if (ref) ref.current = n;
    },
    [ref],
  );
  const swipes = !!swipeToClose && side === "bottom";
  useSwipeDownToClose(swipes ? node : null, swipes, () => dragClose.current?.click());
  const navigationInset = side === "bottom"
    ? safeTopClose ? "max(0px, calc(env(safe-area-inset-top) - 5dvh))" : undefined
    : "env(safe-area-inset-top)";
  return (
    <SheetPortal>
      <SheetOverlay className={overlayClassName} style={layer === undefined ? undefined : { zIndex: layer - 1 }} />
      <SheetPrimitive.Content
        ref={setRefs}
        className={cn(sheetVariants({ side }), layer !== undefined && "dark", className)}
        style={layer === undefined ? style : { ...style, zIndex: layer }}
        onOpenAutoFocus={(e) => focusOverlayOnOpen(e, onOpenAutoFocus)}
        onPointerDownOutside={(e) => keepOpenForToasts(e, onPointerDownOutside)}
        {...props}
      >
        <OverlayLayerContext.Provider value={layer}>
        {withOverlayNavigation(children, SheetHeader, !hideCloseButton && (
          <SheetClose asChild><HeaderAction action="close" /></SheetClose>
        ), navigationInset)}
        {swipes && <SheetPrimitive.Close ref={dragClose} hidden tabIndex={-1} aria-hidden />}
        </OverlayLayerContext.Provider>
      </SheetPrimitive.Content>
    </SheetPortal>
  );
});
SheetContent.displayName = SheetPrimitive.Content.displayName;

const SheetHeader = ({ className, ...props }: OverlayHeaderProps) => (
  <OverlayHeader className={cn("space-y-2", className)} {...props} />
);
SheetHeader.displayName = "SheetHeader";

const SheetFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn("flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2", className)}
    {...props}
  />
);
SheetFooter.displayName = "SheetFooter";

const SheetTitle = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Title>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Title
    ref={ref}
    className={cn("text-lg font-semibold text-foreground", className)}
    {...props}
  />
));
SheetTitle.displayName = SheetPrimitive.Title.displayName;

const SheetDescription = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Description>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
));
SheetDescription.displayName = SheetPrimitive.Description.displayName;

export {
  Sheet,
  SheetPortal,
  SheetOverlay,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
