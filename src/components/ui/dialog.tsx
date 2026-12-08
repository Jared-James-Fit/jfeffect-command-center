"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";

import { HeaderAction } from "@/components/ui/header-action";
import { OverlayHeader, withOverlayNavigation, type OverlayHeaderProps } from "@/components/ui/overlay-header";
import { focusOverlayOnOpen, keepOpenForToasts } from "@/lib/overlay-focus";
import { cn } from "@/lib/utils";
import { OverlayLayerContext, useOverlayLayer } from "@/lib/overlay-layer";

const Dialog = DialogPrimitive.Root;

const DialogTrigger = DialogPrimitive.Trigger;

const DialogPortal = DialogPrimitive.Portal;

const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/80  data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

type DialogContentProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  /** Consumers with their own exit action can suppress the default Close. */
  showBackButton?: boolean;
  /** e.g. fading the dim behind it while it's dragged away (Crew Stories). */
  overlayStyle?: React.CSSProperties;
};

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(({ className, children, showBackButton = true, onOpenAutoFocus, overlayStyle, onPointerDownOutside, style, ...props }, ref) => {
  const layer = useOverlayLayer();
  return (
  <DialogPortal>
    <DialogOverlay style={layer === undefined ? overlayStyle : { ...overlayStyle, zIndex: layer - 1 }} />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        "fixed left-[50%] top-[50%] z-50 grid w-[calc(100vw-1.5rem)] max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background dark:bg-card p-4 sm:p-6 shadow-lg duration-200 focus:outline-none max-h-[calc(100dvh-max(2rem,2*env(safe-area-inset-top),2*env(safe-area-inset-bottom)))] overflow-x-hidden overflow-y-auto data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 sm:rounded-lg",
        layer !== undefined && "dark",
        className,
      )}
      style={layer === undefined ? style : { ...style, zIndex: layer }}
      onOpenAutoFocus={(e) => focusOverlayOnOpen(e, onOpenAutoFocus)}
      onPointerDownOutside={(e) => keepOpenForToasts(e, onPointerDownOutside)}
      {...props}
    >
      <OverlayLayerContext.Provider value={layer}>
      {withOverlayNavigation(children, DialogHeader, showBackButton && (
        <DialogClose asChild><HeaderAction action="close" data-dialog-dismiss /></DialogClose>
      ))}
      </OverlayLayerContext.Provider>
    </DialogPrimitive.Content>
  </DialogPortal>
  );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({ className, ...props }: OverlayHeaderProps) => (
  <OverlayHeader className={cn("space-y-1.5", className)} {...props} />
);
DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-0 sm:space-x-2", className)}
    {...props}
  />
);
DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-lg font-semibold leading-none tracking-tight", className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
