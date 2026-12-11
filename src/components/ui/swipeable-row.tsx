import { useRef, useState, type ReactNode, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import { feedback } from "@/lib/feedback";

export type SwipeAction = {
  key: string;
  label: string;
  icon?: ReactNode;
  color: "primary" | "destructive" | "muted";
  onSelect: () => void | Promise<void>;
};

type Direction = "leading" | "trailing";
const widthFor = (actions: SwipeAction[]) => actions.length * 88;
type Press = { id: number; x: number; y: number; offset: number; axis?: "horizontal" | "vertical" };

/** Swipe left reveals trailing actions. Messaging can also reveal a leading action. */
export function SwipeableRow({ children, actions, leadingActions = [], className, disabled }: {
  children: ReactNode;
  actions: SwipeAction[];
  leadingActions?: SwipeAction[];
  className?: string;
  disabled?: boolean;
}) {
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<Direction | null>(null);
  const [revealed, setRevealed] = useState<Direction | null>(null);
  const [tracking, setTracking] = useState(false);
  const press = useRef<Press | null>(null);
  const suppressClick = useRef(false);
  const trailingWidth = widthFor(actions);
  const leadingWidth = widthFor(leadingActions);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || !event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    if (event.target instanceof Element && event.target.closest("[data-swipe-ignore]")) return;
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, offset };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = press.current;
    if (!current || current.id !== event.pointerId) return;
    const deltaX = event.clientX - current.x;
    const deltaY = event.clientY - current.y;
    if (!current.axis) {
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) <= 8) return;
      current.axis = Math.abs(deltaX) > Math.abs(deltaY) * 1.35 ? "horizontal" : "vertical";
      if (current.axis === "horizontal") {
        suppressClick.current = true;
        setTracking(true);
        // Touch already has implicit capture. Moving it would cancel the
        // descendant's hold and can lose subsequent moves in WebKit.
        if (event.pointerType !== "touch") {
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer ended */ }
        }
      }
    }
    if (current.axis !== "horizontal") return;
    const shift = Math.max(-trailingWidth, Math.min(leadingWidth, current.offset + deltaX));
    if (shift !== 0) setRevealed(shift > 0 ? "leading" : "trailing");
    setOffset(shift);
  };
  const settle = (direction: Direction | null) => {
    setOpen(direction);
    setOffset(direction === "leading" ? leadingWidth : direction === "trailing" ? -trailingWidth : 0);
    if (direction) setRevealed(direction);
    else if (offset === 0) setRevealed(null);
  };
  const end = (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
    const current = press.current;
    if (!current || current.id !== event.pointerId) return;
    press.current = null;
    if (current.axis !== "horizontal") return;
    setTracking(false);
    if (cancelled) return settle(open);
    const final = current.offset + event.clientX - current.x;
    const direction = leadingWidth && final > Math.min(56, leadingWidth / 2) ? "leading"
      : trailingWidth && final < -Math.min(56, trailingWidth / 2) ? "trailing" : null;
    if (direction && direction !== open) feedback("press");
    if (direction !== open) feedback("swipe");
    settle(direction);
  };

  return (
    <div className={cn("relative overflow-hidden select-none", className)}>
      {([{ direction: "leading", items: leadingActions, width: leadingWidth }, {
        direction: "trailing", items: actions, width: trailingWidth,
      }] as const).map(({ direction, items, width }) => items.length > 0 && (
        <div
          key={direction}
          className={cn("absolute inset-y-0 flex items-stretch", direction === "leading" ? "left-0" : "right-0")}
          style={{ width, visibility: revealed === direction ? "visible" : "hidden" }}
          aria-hidden={open !== direction}
          data-swipe-actions
        >
          {items.map((action) => (
            <button
              key={action.key}
              type="button"
              tabIndex={open === direction ? 0 : -1}
              onClick={async (event) => {
                event.stopPropagation();
                settle(null);
                await action.onSelect();
              }}
              className={cn(
                "flex flex-1 flex-col items-center justify-center gap-1 px-2 text-[11px] font-bold text-white",
                action.color === "destructive" && "bg-red-500 active:bg-red-600",
                action.color === "primary" && "bg-blue-500 active:bg-blue-600",
                action.color === "muted" && "bg-zinc-500 active:bg-zinc-600",
              )}
            >
              {action.icon}
              <span>{action.label}</span>
            </button>
          ))}
        </div>
      ))}
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => end(event)}
        onPointerCancel={(event) => end(event, true)}
        onLostPointerCapture={(event) => { if (event.target === event.currentTarget) end(event, true); }}
        onClickCapture={(event) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            event.preventDefault();
            event.stopPropagation();
          } else if (open) {
            event.preventDefault();
            event.stopPropagation();
            settle(null);
          }
        }}
        onTransitionEnd={(event) => {
          if (event.target === event.currentTarget && event.propertyName === "transform" && offset === 0 && !open) setRevealed(null);
        }}
        style={{
          transform: `translate3d(${offset}px, 0, 0)`,
          transition: tracking ? "none" : "transform 200ms ease",
          touchAction: "pan-y",
        }}
        className="relative bg-card"
      >
        {children}
      </div>
    </div>
  );
}
