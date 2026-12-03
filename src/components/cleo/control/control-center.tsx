/**
 * Cleo's Control Center (Admin → Settings → Cleo): every setting that shapes
 * Cleo, in plain words, searchable, with the recommended value under each one,
 * a reset per section, every saved version, the long-term memory, what Cleo
 * can do and what it did. Admins only (the page and every server function).
 *
 * Settings sections edit a draft; the bar at the bottom says what will change
 * and saves it as one new version. Memory, activity and versions act at once.
 */
import { useEffect, useMemo, useState } from "react";
import { useBlocker, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2, MoreHorizontal, RotateCcw, Search, X } from "lucide-react";
import { PageHeader } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { CleoAvatar } from "@/components/summer/cleo-avatar";
import { openSummer } from "@/lib/cleo-open";
import { getCleoControlFn, resetCleoConfigFn, saveCleoConfigFn } from "@/lib/cleo-control.functions";
import { saveSummerSettings } from "@/lib/business-books.functions";
import { CLEO_SECTIONS, PROACTIVE_LABEL, describeConfigChanges, modelLabel, searchSettings, type CleoConfig, type CleoSectionId } from "@/lib/cleo-config";
import { summerTone } from "@/lib/summer-persona";
import { CleoAccessCard } from "./cleo-access-card";
import { ApprovalsSection, BehaviourSection, CapabilitiesSection, KnowledgeSection, ModelSection, PersonalitySection, ProactiveSection, type Draft } from "./control-sections";
import { ActivitySection, CONTROL_KEY, MemorySection, VersionsSection } from "./control-live";

type ControlData = Awaited<ReturnType<typeof getCleoControlFn>>;

const DRAFT_SECTIONS = new Set<CleoSectionId>(["personality", "behaviour", "knowledge", "memory", "capabilities", "approvals", "proactive", "model"]);

function savedDraft(d: ControlData): Draft {
  return { config: d.config as CleoConfig, tone: summerTone(d.persona.tone).value, instructions: d.persona.instructions ?? "" };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function CleoControlCenter() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const getFn = useServerFn(getCleoControlFn);
  const saveFn = useServerFn(saveCleoConfigFn);
  const resetFn = useServerFn(resetCleoConfigFn);
  const personaFn = useServerFn(saveSummerSettings);
  const q = useQuery({ queryKey: CONTROL_KEY, queryFn: () => getFn() as Promise<ControlData>, staleTime: 15_000 });
  const [draft, setDraft] = useState<Draft | null>(null);
  // The version the draft was started from: Save refuses if anything was saved since (a restore, another admin).
  const [base, setBase] = useState<number | null>(null);
  // Your own tone and instructions as they were when the draft started: a change made meanwhile in Cleo's panel is never read as an edit here.
  const [basePersona, setBasePersona] = useState<{ tone: string; instructions: string } | null>(null);
  const [open, setOpen] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState<CleoSectionId | "all" | null>(null);

  const saved = useMemo(() => (q.data ? savedDraft(q.data) : null), [q.data]);
  const current = draft ?? saved;
  const titleOf = useMemo(() => {
    const m = new Map((q.data?.capabilities ?? []).map((c: any) => [c.kind, c.title]));
    return (k: string) => m.get(k) ?? k;
  }, [q.data?.capabilities]);
  const changes = useMemo(() => {
    if (!saved || !draft) return [] as string[];
    const out = describeConfigChanges(saved.config, draft.config, titleOf);
    const was = basePersona ?? saved;
    if (draft.tone !== was.tone) out.unshift(`Your tone: ${summerTone(was.tone).label} → ${summerTone(draft.tone).label}`);
    if (draft.instructions.trim() !== was.instructions.trim()) out.unshift("Your own instructions edited");
    return out;
  }, [saved, draft, titleOf, basePersona]);
  const dirty = changes.length > 0;

  // A link to a section (#knowledge, from Cleo or search) opens it.
  const hash = useRouterState({ select: (r) => r.location.hash });
  useEffect(() => {
    const id = String(hash ?? "").replace(/^#/, "");
    if (q.isSuccess && id && CLEO_SECTIONS.some((s) => s.id === id)) go(id as CleoSectionId);
  }, [q.isSuccess, hash]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving with unsaved changes asks first: another page in the app (the router) or closing the tab (the browser's own prompt).
  const leaving = useBlocker({
    shouldBlockFn: ({ current, next }) => dirty && current.pathname !== next.pathname,
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });

  function go(id: CleoSectionId) {
    setOpen((cur) => (cur.includes(id) ? cur : [...cur, id]));
    window.setTimeout(() => document.getElementById(`cleo-sec-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    // keep the router's own history state, so ← still goes back where the admin came from
    if (typeof history !== "undefined") history.replaceState(history.state, "", `#${id}`);
  }

  const patch = (fn: (d: Draft) => Draft) => {
    if (!draft && q.data && saved) {
      setBase(q.data.version);
      setBasePersona({ tone: saved.tone, instructions: saved.instructions });
    }
    setDraft((d) => fn(d ?? saved!));
  };
  const discard = () => {
    setDraft(null);
    setBase(null);
    setBasePersona(null);
  };
  /** A knowledge item with no title or words can't be saved: say which, in plain words. */
  const unfinished = draft?.config.knowledge.find((k) => !k.title.trim() || !k.body.trim()) ?? null;

  const save = async () => {
    if (!q.data || !draft || !saved) return;
    if (unfinished) {
      toast.error(`"${unfinished.title.trim() || "New instruction"}" needs a title and some words, or remove it.`);
      go("knowledge");
      return;
    }
    setSaving(true);
    try {
      if (!same(draft.config, saved.config)) {
        const r: any = await saveFn({ data: { config: draft.config, expected: base ?? q.data.version } });
        // what this admin just saved is the new base: a later failure (the tone below) never makes the next Save look stale
        if (typeof r?.version === "number") setBase(r.version);
      }
      const was = basePersona ?? saved;
      const toneChanged = draft.tone !== was.tone;
      const instructionsChanged = draft.instructions.trim() !== was.instructions.trim();
      if (toneChanged || instructionsChanged) {
        // Only what was changed here is sent; the other one is read fresh, so a change made in Cleo's panel meanwhile stays.
        const fresh = (await getFn()) as ControlData;
        await personaFn({
          data: {
            tone: toneChanged ? draft.tone : summerTone(fresh.persona.tone).value,
            instructions: (instructionsChanged ? draft.instructions.trim() : (fresh.persona.instructions ?? "").trim()) || null,
          },
        });
        void qc.invalidateQueries({ queryKey: ["summer-profile"] });
      }
      await qc.invalidateQueries({ queryKey: CONTROL_KEY });
      discard();
      toast.success("Saved. Cleo uses it from the next answer.");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save");
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    if (!q.data || !resetting) return;
    try {
      const r: any = await resetFn({ data: { section: resetting, expected: q.data.version } });
      await qc.invalidateQueries({ queryKey: CONTROL_KEY });
      discard();
      toast.success(r?.changes?.length ? `Back to the recommended settings (version ${r.version}).` : "Already on the recommended settings.");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't reset");
    } finally {
      setResetting(null);
    }
  };

  const openLink = (href: string) => void navigate({ href });
  const results = search.trim() ? searchSettings(search) : [];

  if (q.isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-3 p-4">
        <PageHeader title="Cleo" backTo="/admin/settings" />
        {[0, 1, 2, 3].map((i) => <div key={i} className="h-16 jf-skeleton rounded-2xl bg-muted" />)}
      </div>
    );
  }
  if (q.error || !q.data || !current) {
    return (
      <div className="mx-auto max-w-3xl space-y-3 p-4">
        <PageHeader title="Cleo" backTo="/admin/settings" />
        <Card className="p-4 text-[13px]">
          <p className="text-destructive">{String((q.error as any)?.message ?? "Couldn't load Cleo's settings.")}</p>
          <Button size="sm" variant="outline" className="mt-2 h-9" onClick={() => void q.refetch()}>Try again</Button>
        </Card>
      </div>
    );
  }
  const d = q.data;
  const cfg = current.config;
  const activeMemories = (d.memories as any[]).filter((m) => m.status === "active").length;
  const summary: Record<CleoSectionId, string> = {
    personality: `${summerTone(current.tone).label} · ${cfg.style.length} answers`,
    behaviour: cfg.behaviour.proactivity === "off" ? "Only what you ask" : cfg.behaviour.proactivity === "light" ? "Mentions what matters" : "Flags everything useful",
    knowledge: cfg.knowledge.length ? `${cfg.knowledge.filter((k) => k.enabled).length} on` : "None yet",
    memory: cfg.memory.enabled ? `${activeMemories} remembered` : "Off",
    capabilities: `${d.capabilities.length - cfg.capabilities.disabled.length} of ${d.capabilities.length} on`,
    approvals: !cfg.approvals.runRoutineNow ? "Everything asks first" : cfg.approvals.alwaysConfirm.length ? `Routine changes run when asked · ${cfg.approvals.alwaysConfirm.length} always ask` : "Routine changes run when asked",
    proactive: cfg.proactive.briefing ? "On" : "Off",
    model: `${modelLabel(cfg.model.primary)} · ${cfg.model.effort}`,
    activity: "",
    versions: d.version ? `Version ${d.version}` : "Recommended",
    access: "",
  };

  const body = (id: CleoSectionId) => {
    switch (id) {
      case "personality":
        return <PersonalitySection draft={current} patch={patch} />;
      case "behaviour":
        return <BehaviourSection draft={current} patch={patch} />;
      case "knowledge":
        return <KnowledgeSection draft={current} patch={patch} />;
      case "memory":
        return <MemorySection memories={d.memories as any} draft={current} patch={patch} />;
      case "capabilities":
        return <CapabilitiesSection draft={current} patch={patch} capabilities={d.capabilities as any} />;
      case "approvals":
        return <ApprovalsSection draft={current} patch={patch} capabilities={d.capabilities as any} />;
      case "proactive":
        return <ProactiveSection draft={current} patch={patch} />;
      case "model":
        return <ModelSection draft={current} patch={patch} usage={d.usage as any} fallbacks={d.fallbacks} />;
      case "activity":
        return open.includes("activity") ? <ActivitySection onOpen={openLink} /> : null;
      case "versions":
        return <VersionsSection versions={d.versions as any} current={d.version} blocked={dirty} />;
      case "access":
        return <div className="py-2"><CleoAccessCard /></div>;
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 pb-32" data-cleo-control>
      <PageHeader
        title="Cleo"
        backTo="/admin/settings"
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="h-10 w-10" aria-label="More"><MoreHorizontal className="h-5 w-5" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem onSelect={() => openSummer()}>Open Cleo</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openLink("/admin/settings/ai")}>AI models & credits</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openLink("/admin/usage")}>Usage & spend</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => (dirty ? toast.error("Save or discard your changes first.") : setResetting("all"))}>
                <RotateCcw className="mr-2 h-4 w-4" /> Reset everything to recommended
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <div className="flex items-center gap-3">
        <CleoAvatar />
        <p className="min-w-0 text-[13px] text-muted-foreground">
          How Cleo thinks, talks, what it knows and what it may do, for everyone who has Cleo. {d.version ? `Version ${d.version}${d.updatedAt ? `, saved ${new Date(d.updatedAt).toLocaleDateString()}${d.updatedBy ? ` by ${d.updatedBy}` : ""}` : ""}.` : "On the recommended settings."}
        </p>
      </div>
      {!d.migrated ? (
        <Card className="border-amber-500/40 p-3 text-[13px] text-amber-800 dark:text-amber-300">Cleo's settings need today's database update before they can be saved. Until then Cleo uses the recommended settings shown here.</Card>
      ) : null}

      <div className="sticky top-0 z-10 -mx-1 bg-background/95 px-1 py-1">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search Cleo's settings" className="h-11 pl-9 text-[15px]" aria-label="Search Cleo's settings" data-cleo-search />
          {search ? (
            <button type="button" onClick={() => setSearch("")} className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted" aria-label="Clear search"><X className="h-4 w-4" /></button>
          ) : null}
        </div>
        {search.trim() ? (
          <div className="mt-1 rounded-xl border border-border bg-background p-1 shadow-sm" data-cleo-search-results>
            {results.length ? (
              results.slice(0, 8).map((r) => (
                <button key={r.id} type="button" onClick={() => { go(r.section); setSearch(""); }} className="flex w-full cursor-pointer flex-col rounded-lg px-3 py-2 text-left hover:bg-muted">
                  <span className="text-[14px] font-medium">{r.label}</span>
                  <span className="text-[12px] text-muted-foreground">{CLEO_SECTIONS.find((s) => s.id === r.section)?.title} · {r.help}</span>
                </button>
              ))
            ) : (
              <p className="px-3 py-2 text-[13px] text-muted-foreground">No setting matches. Try other words, or ask Cleo.</p>
            )}
          </div>
        ) : null}
      </div>

      <Accordion type="multiple" value={open} onValueChange={setOpen} className="rounded-2xl border border-border">
        {CLEO_SECTIONS.map((s, i) => (
          <AccordionItem key={s.id} value={s.id} id={`cleo-sec-${s.id}`} className={i === CLEO_SECTIONS.length - 1 ? "border-b-0" : ""}>
            <AccordionTrigger className="gap-3 px-4 py-3.5 hover:no-underline">
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[15px] font-semibold">{s.title}</span>
                  {summary[s.id] ? <span className="shrink-0 text-[12px] font-normal text-muted-foreground">{summary[s.id]}</span> : null}
                </div>
                <div className="text-[12.5px] font-normal text-muted-foreground">{s.blurb}</div>
              </div>
            </AccordionTrigger>
            <AccordionContent className="px-4">
              {body(s.id)}
              {s.resettable && DRAFT_SECTIONS.has(s.id) ? (
                <div className="flex justify-end pt-1">
                  <Button size="sm" variant="ghost" className="h-9 text-muted-foreground" onClick={() => (dirty ? toast.error("Save or discard your changes first.") : setResetting(s.id))}>
                    <RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset to recommended
                  </Button>
                </div>
              ) : null}
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>

      <p className="text-[12px] text-muted-foreground">
        You can also tell Cleo what to change ("be more brief", "remember that we never discount", "turn on {PROACTIVE_LABEL.leads.toLowerCase()}"): it shows the change and waits for your Confirm.
      </p>

      {dirty ? (
        <div className="fixed left-0 z-40 px-3" style={{ right: "var(--cleo-open-w, 0px)", bottom: "calc(var(--bottom-nav-clearance, 0px) + 12px)" }} data-cleo-savebar>
          <div className="mx-auto flex max-w-3xl flex-col gap-2 rounded-2xl border border-border bg-background p-3 shadow-lg sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1 text-[13px]">
              <div className="font-medium">{changes.length} unsaved change{changes.length === 1 ? "" : "s"}</div>
              <div className="line-clamp-2 text-[12px] text-muted-foreground">{changes.join(" · ")}</div>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button variant="ghost" className="h-10" disabled={saving} onClick={discard}>Discard</Button>
              <Button className="h-10" disabled={saving || (!d.migrated && !same(current.config, saved!.config))} onClick={() => void save()}>
                {saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null} Save
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <AlertDialog open={leaving.status === "blocked"} onOpenChange={(o) => !o && leaving.reset?.()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>{changes.length} change{changes.length === 1 ? "" : "s"} to Cleo's settings haven't been saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => leaving.reset?.()}>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={() => leaving.proceed?.()}>Discard and leave</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!resetting} onOpenChange={(o) => !o && setResetting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{resetting === "all" ? "Reset everything to recommended?" : `Reset ${CLEO_SECTIONS.find((s) => s.id === resetting)?.title.toLowerCase()} to recommended?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {resetting === "knowledge" || resetting === "all" ? "Your knowledge and instructions are cleared too. " : ""}It's saved as a new version, so you can restore today's settings from Version history. Your memories and your own tone stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep as is</AlertDialogCancel>
            <AlertDialogAction onClick={() => void reset()}>Reset</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
