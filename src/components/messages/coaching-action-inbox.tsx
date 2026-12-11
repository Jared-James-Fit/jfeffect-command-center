import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { OWNER_STAFF, OWNER_PERSONAL } from "@/lib/linked-owner";

export type CoachingAction = {
  id: string;
  personId: string;
  person: string;
  issue: string;
  action: string;
  at: string | null;
  urgent?: boolean;
  viewed?: boolean;
  context?: string;
  priority?: number;
};

export function ActionCount({ count }: { count: number }) {
  return count > 0 ? (
    <span className="text-[13px] font-semibold tabular-nums text-muted-foreground" aria-label={`${count} outstanding`} data-action-count>{count}</span>
  ) : null;
}

export function CoachingActionList({
  items, onOpen, empty = "Nothing waiting on you.",
}: {
  items: CoachingAction[];
  onOpen: (id: string) => void;
  empty?: string;
}) {
  const groups = new Map<string, CoachingAction[]>();
  for (const item of items) {
    const key = `${item.urgent ? "urgent" : "regular"}:${item.priority ?? 0}:${item.personId}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  if (!groups.size) return <p className="px-4 py-10 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="divide-y divide-border">
      {[...groups].map(([key, group]) => (
        <section key={key} className="px-4 py-2">
          <h3 className="px-2 pt-1 text-sm font-semibold">{group[0].person}</h3>
          <ul>
            {group.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => onOpen(item.id)} data-coaching-action={item.id}
                  className="flex min-h-14 w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-secondary/50 focus-visible:outline-2 focus-visible:outline-primary">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">
                      {item.urgent && <span className="mr-1.5 text-xs font-semibold text-warning">Urgent</span>}
                      {item.issue}
                    </span>
                    <span className="block text-[13px] text-muted-foreground">
                      {item.action}{item.context && ` · ${item.context}`}
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-xs text-muted-foreground">
                    {item.at && <ActionTime at={item.at} />}
                    {item.viewed !== undefined && (
                      <span className={cn("block", !item.viewed && "font-semibold text-primary")}>
                        {item.viewed ? "Viewed" : "New"}
                      </span>
                    )}
                  </span>
                  <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ActionTime({ at }: { at: string }) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time dateTime={at} title={date.toLocaleString()} className="block">
      {date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
      <span className="block">{date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
    </time>
  );
}

/** Keep a separate scroll position for each list filter when opening an action. */
export function useActionScroll(active: boolean, view: string) {
  const position = useRef(new Map<string, number>());
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (active && node) node.scrollTop = position.current.get(view) ?? 0;
  }, [active, view]);
  return {
    ref,
    onScroll: () => {
      if (ref.current) position.current.set(view, ref.current.scrollTop);
    },
  };
}

const VIEW_EVENT = "jf-coaching-action-viewed";

function subscribeViews(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(VIEW_EVENT, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(VIEW_EVENT, listener);
  };
}

/** Browser view receipts for sources without a server-side opened timestamp. */
export function useActionViews(category: string, linkedWork: boolean) {
  const { user } = useAuth();
  const account = linkedWork && user?.id === OWNER_PERSONAL ? OWNER_STAFF : user?.id;
  const key = `jf-coaching-viewed:${account}:${category}`;
  const snapshot = useCallback(() => {
    try { return window.localStorage.getItem(key) ?? "[]"; }
    catch { return "[]"; }
  }, [key]);
  const raw = useSyncExternalStore(subscribeViews, snapshot, () => "[]");
  let viewed: string[];
  try {
    const parsed: unknown = JSON.parse(raw);
    viewed = Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    viewed = [];
  }
  return {
    viewed: new Set(viewed),
    markViewed: (id: string) => {
      try {
        window.localStorage.setItem(key, JSON.stringify([...viewed.filter((old) => old !== id).slice(-199), id]));
        window.dispatchEvent(new Event(VIEW_EVENT));
      } catch {
        // Viewing has no effect on the source task when storage is unavailable.
      }
    },
  };
}

export function CoachingActionSheet({
  open, onOpenChange, title, count, filter, onFilter, list, detail, onBack,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  count: number;
  filter: string;
  onFilter: ReactNode;
  list: ReactNode;
  detail?: ReactNode;
  onBack?: () => void;
}) {
  const scroll = useActionScroll(open && !detail, filter);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" swipeToClose hideCloseButton
        className="mx-auto flex h-[min(82svh,42rem)] w-full max-w-xl flex-col gap-0 overflow-hidden rounded-t-3xl p-0"
        data-coaching-action-inbox={title}>
        <SheetHeader className="shrink-0 border-b border-border px-4 pb-2 pt-4 text-left">
          <div className="flex items-center gap-2">
            {onBack && <Button type="button" variant="ghost" size="icon" onClick={onBack} aria-label={`Back to ${title}`}><ArrowLeft className="h-5 w-5" /></Button>}
            <SheetTitle className="min-w-0 flex-1 text-lg">{title}</SheetTitle>
            <ActionCount count={count} />
            <Button type="button" variant="ghost" size="icon" onClick={() => onOpenChange(false)} aria-label="Close"><X className="h-5 w-5" /></Button>
          </div>
          <SheetDescription className="sr-only">Outstanding actions</SheetDescription>
          {!detail && onFilter}
        </SheetHeader>
        {detail ? <div className="min-h-0 flex-1 overflow-y-auto p-4" data-sheet-scroll>{detail}</div> : (
          <div {...scroll} className="min-h-0 flex-1 overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom))]" data-sheet-scroll>
            {list}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function ActionFilters<T extends string>({ options, value, onChange }: {
  options: ReadonlyArray<readonly [T, string]>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex gap-1" role="group" aria-label="Filter actions">
      {options.map(([id, label]) => (
        <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}
          className={cn("min-h-9 rounded-full px-3 text-[13px] font-semibold", id === value ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground")}>
          {label}
        </button>
      ))}
    </div>
  );
}
