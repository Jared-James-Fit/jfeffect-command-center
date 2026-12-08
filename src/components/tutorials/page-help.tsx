import { useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, CircleHelp } from "lucide-react";
import { useServiceTier } from "@/lib/service-tier";
import { pageGuideFor, type PageGuide } from "@/lib/tutorials/page-help";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";

type Placement = "title" | "menu";

function GuideSheet({ guide, placement, menuLabel }: { guide: PageGuide; placement: Placement; menuLabel?: string }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"guide" | "faq">("guide");
  const changeOpen = (next: boolean) => {
    if (next) setView("guide");
    setOpen(next);
  };
  return (
    <Sheet open={open} onOpenChange={changeOpen}>
      <SheetTrigger asChild>
        {placement === "menu" ? (
          <button type="button" className="flex min-h-[48px] w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-muted/50" data-page-help-menu>
            <CircleHelp className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 text-sm font-medium">{menuLabel ?? "Help for this page"}</span>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        ) : (
          <button type="button" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Help for ${guide.title}`} title="Quick guide & FAQ" data-page-help-trigger>
            <CircleHelp className="h-[17px] w-[17px]" aria-hidden />
          </button>
        )}
      </SheetTrigger>
      {open && (
        <SheetContent side="bottom" swipeToClose className="mx-auto flex max-h-[85dvh] max-w-lg flex-col gap-0 overflow-hidden rounded-t-2xl p-0" data-page-help={guide.id}>
          <SheetHeader className="shrink-0 px-5 pb-3 pt-4 text-left">
            <SheetTitle>{guide.title}</SheetTitle>
            <SheetDescription>Learn the essentials, then get back to it.</SheetDescription>
          </SheetHeader>
          <div className="px-5 pb-2">
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1" role="group" aria-label="Help content">
              <button type="button" aria-pressed={view === "guide"} onClick={() => setView("guide")} className={`min-h-10 rounded-md text-sm font-medium transition-colors ${view === "guide" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>Quick guide</button>
              <button type="button" aria-pressed={view === "faq"} onClick={() => setView("faq")} className={`min-h-10 rounded-md text-sm font-medium transition-colors ${view === "faq" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>FAQ</button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-2">
            {view === "guide" ? (
              <ol className="space-y-4 py-2">
                {guide.steps.map((step, i) => (
                  <li key={step.title} className="flex items-start gap-3">
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary" aria-hidden>{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-semibold leading-6">{step.title}</h3>
                      <p className="text-sm leading-relaxed text-muted-foreground">{step.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="divide-y divide-border">
                {guide.faq.length ? guide.faq.map(([question, answer]) => (
                  <details key={question} className="group">
                    <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
                      {question}
                      <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
                    </summary>
                    <p className="pb-3 text-sm leading-relaxed text-muted-foreground">{answer}</p>
                  </details>
                )) : <p className="py-3 text-sm text-muted-foreground">Review the quick guide or contact support for more help.</p>}
              </div>
            )}
          </div>
          <div className="shrink-0 border-t border-border px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <Button className="w-full" onClick={() => changeOpen(false)}>Done</Button>
          </div>
        </SheetContent>
      )}
    </Sheet>
  );
}

function PortalPageHelp({ path, search, placement, menuLabel }: { path: string; search: string; placement: Placement; menuLabel?: string }) {
  const { tier, loading } = useServiceTier();
  const guide = loading ? null : pageGuideFor(path, search, tier);
  return guide ? <GuideSheet key={guide.id} guide={guide} placement={placement} menuLabel={menuLabel} /> : null;
}

/** Passive, on-demand only. Uses the viewed athlete's tier in client POV. */
export function PageHelpButton({ placement = "title", menuLabel }: { placement?: Placement; menuLabel?: string }) {
  const path = useRouterState({ select: state => state.location.pathname });
  const search = useRouterState({ select: state => state.location.searchStr });
  if (path === "/portal" || path.startsWith("/portal/")) {
    return <PortalPageHelp path={path} search={search} placement={placement} menuLabel={menuLabel} />;
  }
  const guide = pageGuideFor(path, search);
  return guide ? <GuideSheet key={guide.id} guide={guide} placement={placement} menuLabel={menuLabel} /> : null;
}
