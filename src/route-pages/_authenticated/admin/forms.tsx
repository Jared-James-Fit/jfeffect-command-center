import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, useMemo, useState } from "react";
import { PageHeader } from "@/components/app-shell";
import { cn } from "@/lib/utils";
import { AdminNativeForms } from "@/route-pages/_authenticated/admin/native-forms";
import { FilloutSubmissionsPage } from "@/route-pages/_authenticated/admin/fillout-submissions";
import { ApplicationsInbox } from "@/route-pages/_authenticated/admin/sales.coaching-applications";
import { AgreementsAdminPage } from "@/route-pages/_authenticated/admin/agreements.index";
import { ReviewsTab } from "@/components/forms/reviews-tab";
import { RequestsTab } from "@/components/forms/requests-tab";
import { AiSettingsTab } from "@/components/forms/ai-settings-tab";
import { SchedulerTab } from "@/components/forms/scheduler-tab";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Plus, ExternalLink, Copy, MoreHorizontal, Pencil, Archive, Trash2, ArchiveRestore, FileEdit, Users, X, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { listForms, archiveForm, deleteForm, listFormAssignments, assignFormToClient, unassignFormFromClient, type FormLink } from "@/lib/form-links";
import { supabase } from "@/integrations/supabase/client";
import { FormLinkDialog } from "@/components/form-link-dialog";
import { DoubleConfirmDeleteDialog } from "@/components/double-confirm-delete-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ActionButton } from "@/components/action-button";
import { WEBSITE_FORMS, websiteFormUrl } from "@/lib/website-forms";
import { getWebsiteFormStats } from "@/lib/coaching-applications.functions";
import { useServerFn } from "@tanstack/react-start";
import { TABS, LAST_TAB_KEY, isAdminOnlyTab, isMoreTab, type TabKey } from "@/route-pages/_authenticated/admin/forms-tabs";
import { useAuth } from "@/lib/auth";
import { SubmissionsInbox } from "@/components/forms/submissions-inbox";
import { AdminCoachingSchedules } from "@/components/admin/coaching-schedules";
import { CardSkeleton } from "@/components/loading";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { getRouteApi as __getRouteApi } from "@tanstack/react-router";
const Route = __getRouteApi("/_authenticated/admin/forms");

// Agreements is a tab's body: loaded when it's opened (AGENTS.md, what a screen loads).
const RequirementsWorkspace = lazyWithRetry(() =>
  import("@/components/requirements/requirements-workspace").then((m) => ({ default: m.RequirementsWorkspace })),
);




export function FormsWorkspacePage() {
  const { tab, sub, kind, status, view } = Route.useSearch();
  const navigate = useNavigate();

  // Persist last tab so direct /admin/forms hits remember the choice, while
  // explicit `?tab=` URLs always win (handled in validateSearch above).
  useMemo(() => {
    try { window.localStorage.setItem(LAST_TAB_KEY, tab); } catch {}
  }, [tab]);

  const setTab = (next: TabKey) => {
    navigate({ to: "/admin/forms", search: { tab: next }, replace: false });
  };

  const mainTabs = TABS.filter((t) => !("hidden" in t && t.hidden) && !("more" in t && t.more));
  const isAdmin = useAuth().accountRole === "admin";
  const moreTabs = TABS.filter((t) => "more" in t && t.more && (isAdmin || !isAdminOnlyTab(t.value)));
  const moreActive = isMoreTab(tab) ? moreTabs.find((t) => t.value === tab) : undefined;

  return (
    <>
      <PageHeader
        title="Forms"
      />
      <div className="border-b border-border bg-background/50">
        <div className="-mb-px flex gap-1 overflow-x-auto px-2 md:px-4">
          {mainTabs.map((t) => {
            const active = t.value === tab;
            return (
              <button
                key={t.value}
                type="button"
                onClick={() => setTab(t.value)}
                className={cn(
                  "shrink-0 whitespace-nowrap border-b-2 px-3 py-3 text-sm font-semibold transition-colors",
                  active
                    ? "border-foreground text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
                aria-current={active ? "page" : undefined}
              >
                {t.label}
              </button>
            );
          })}
          {/* Everything used now and then: one tap away, out of the way. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 whitespace-nowrap border-b-2 px-3 py-3 text-sm font-semibold transition-colors",
                  moreActive ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {moreActive ? moreActive.label : "More"} <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {moreTabs.map((t) => (
                <DropdownMenuItem key={t.value} onClick={() => setTab(t.value)} className={cn(t.value === tab && "font-semibold")}>
                  {t.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div>
        {tab === "submissions" && <SubmissionsInbox key={`${kind ?? "all"}:${status ?? "all"}`} initialKind={kind} initialStatus={status} />}
        {tab === "reviews" && <ReviewsTab />}
        {tab === "fillout" && <FilloutSubmissionsPage embedded />}
        {tab === "requests" && <RequestsTab key={kind ?? "all"} initialKind={kind === "progress" ? undefined : kind} />}
        {tab === "builder" && <BuilderRouter sub={sub} />}
        {tab === "requirements" && (
          <Suspense fallback={<CardSkeleton className="m-4 md:m-6" lines={4} label="Loading agreements" />}>
            <RequirementsWorkspace initialView={view} />
          </Suspense>
        )}
        {tab === "applications" && <ApplicationsInbox embedded />}
        {tab === "agreements" && <AgreementsAdminPage embedded />}
        {tab === "integrations" && <IntegrationsPanel />}
        {tab === "scheduler" && <SchedulerTab />}
        {tab === "schedules" && <AdminCoachingSchedules />}
        {tab === "ai-settings" && (isAdmin ? <AiSettingsTab /> : <p className="p-6 text-sm text-muted-foreground">Only an admin can open this.</p>)}
      </div>
    </>
  );
}

/**
 * Builder tab sub-router. `sub` query param selects between native forms,
 * document forms, and check-in style forms — keeping legacy deep-links alive.
 */
/**
 * Forms tab: the forms you send (native and external, in one list with when
 * each was last used), document links and the website's public forms.
 */
function BuilderRouter({ sub }: { sub?: string }) {
  const navigate = useNavigate();
  const current: "app" | "document" | "website" =
    sub === "document-forms" ? "document" : sub === "website" ? "website" : "app";
  const setSub = (next: "app" | "document" | "website") => {
    navigate({
      to: "/admin/forms",
      search: { tab: "builder", sub: next === "app" ? undefined : next === "document" ? "document-forms" : "website" },
    });
  };
  return (
    <>
      <div className="flex gap-1 overflow-x-auto border-b border-border bg-background/30 px-2 py-2 md:px-4">
        <SubTab active={current === "app"} onClick={() => setSub("app")} label="App forms" />
        <SubTab active={current === "document"} onClick={() => setSub("document")} label="Document links" />
        <SubTab active={current === "website"} onClick={() => setSub("website")} label="Website forms" />
      </div>
      {current === "app" && <AdminNativeForms embedded />}
      {current === "document" && <DocumentFormsPanel embedded />}
      {current === "website" && <WebsiteFormsPanel />}
    </>
  );
}

function SubTab({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "h-9 rounded-md px-3 text-[14px] font-medium transition-colors",
        active ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
}

function IntegrationsPanel() {
  return (
    <div className="p-4 md:p-6 space-y-3 max-w-3xl">
      <Card className="p-5">
        <div className="text-sm font-bold mb-1">Fillout</div>
        <p className="text-xs text-muted-foreground mb-3">
          Fillout submissions are ingested through the webhook at
          <code className="mx-1 rounded bg-muted px-1 py-0.5 text-[11px]">/api/public/hooks/fillout</code>.
          Unmatched submissions appear in <strong>More → Fillout inbox</strong>.
        </p>
        <a
          href="/admin/forms?tab=fillout"
          className="text-xs font-semibold text-primary hover:underline"
        >
          Open Fillout submissions →
        </a>
      </Card>
      <Card className="p-5">
        <div className="text-sm font-bold mb-1">SignNow</div>
        <p className="text-xs text-muted-foreground mb-3">
          Agreement signing is handled through SignNow. The webhook lives at
          <code className="mx-1 rounded bg-muted px-1 py-0.5 text-[11px]">/api/public/signnow-webhook</code>.
        </p>
        <a
          href="/admin/forms?tab=agreements"
          className="text-xs font-semibold text-primary hover:underline"
        >
          Open external agreements →
        </a>
      </Card>
    </div>
  );
}

export function DocumentFormsPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const qc = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<FormLink | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<FormLink | null>(null);
  const [assignTarget, setAssignTarget] = useState<FormLink | null>(null);

  const { data: forms = [], isLoading } = useQuery({
    queryKey: ["forms-list", showArchived],
    queryFn: () => listForms({ includeArchived: showArchived }),
  });

  function refresh() { qc.invalidateQueries({ queryKey: ["forms-list"] }); }

  function copyUrl(url: string) {
    navigator.clipboard.writeText(url).then(() => toast.success("Link copied"));
  }

  return (
    <>
      {!embedded && (
        <PageHeader title="Forms" subtitle="Store and organize Fillout-style forms. Assign them to clients." />
      )}
      <div className="p-4 md:p-8 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Button variant={showArchived ? "outline" : "default"} size="sm" onClick={() => setShowArchived(false)}>Active</Button>
            <Button variant={showArchived ? "default" : "outline"} size="sm" onClick={() => setShowArchived(true)}>Include archived</Button>
          </div>
          <Button onClick={() => { setEditing(null); setDialogOpen(true); }}>
            <Plus className="mr-2 h-4 w-4" /> New Form
          </Button>
        </div>

        {isLoading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : forms.length === 0 ? (
          <Card className="border-border bg-card p-8 text-center">
            <FileEdit className="mx-auto h-8 w-8 text-muted-foreground" />
            <div className="mt-3 font-semibold">No forms yet</div>
            <p className="text-sm text-muted-foreground">Add your first Fillout form link.</p>
          </Card>
        ) : (
          <div className="grid gap-3">
            {forms.map((f) => (
              <Card key={f.id} className="border-border bg-card p-4">
                <div className="flex items-start gap-3 flex-wrap">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <div className="font-bold truncate">{f.title}</div>
                      <Badge variant="outline" className="text-xs">{f.form_type}{f.custom_type ? `: ${f.custom_type}` : ""}</Badge>
                      {f.visible_to_client && <Badge variant="outline" className="text-xs border-emerald-500/40 bg-emerald-500/10 text-emerald-300">Visible to all clients</Badge>}
                      {!f.active && <Badge variant="outline" className="text-xs border-amber-500/40 bg-amber-500/10 text-amber-300">Inactive</Badge>}
                      {f.archived && <Badge variant="outline" className="text-xs">Archived</Badge>}
                    </div>
                    {f.description && <p className="mt-1 text-sm text-muted-foreground">{f.description}</p>}
                    {f.archived && f.archived_reason === "unused" && (
                      <p className="mt-1 text-xs text-muted-foreground">Archived on its own: not used in 2 months. Restore to use it again.</p>
                    )}
                    <div className="mt-1 text-xs text-muted-foreground truncate">{f.url}</div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button size="sm" variant="outline" onClick={() => copyUrl(f.url)}><Copy className="h-3.5 w-3.5" /></Button>
                    <a href={f.url} target="_blank" rel="noreferrer"><Button size="sm"><ExternalLink className="mr-1 h-3.5 w-3.5" />Open</Button></a>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button size="sm" variant="ghost"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => { setEditing(f); setDialogOpen(true); }}><Pencil className="mr-2 h-4 w-4" />Edit</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setAssignTarget(f)}><Users className="mr-2 h-4 w-4" />Assign to clients</DropdownMenuItem>
                        <DropdownMenuItem onClick={async () => { await archiveForm(f.id, !f.archived); refresh(); toast.success(f.archived ? "Restored" : "Archived"); }}>
                          {f.archived ? <><ArchiveRestore className="mr-2 h-4 w-4" />Restore</> : <><Archive className="mr-2 h-4 w-4" />Archive</>}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="text-destructive" onClick={() => setDeleteTarget(f)}><Trash2 className="mr-2 h-4 w-4" />Delete</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>

      <FormLinkDialog open={dialogOpen} onOpenChange={setDialogOpen} initial={editing} onSaved={refresh} />
      <DoubleConfirmDeleteDialog
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}
        title="Delete form?"
        message={`This will permanently remove "${deleteTarget?.title}".`}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await deleteForm(deleteTarget.id);
          setDeleteTarget(null);
          refresh();
          toast.success("Deleted");
        }}
      />
      <AssignFormDialog form={assignTarget} onClose={() => setAssignTarget(null)} />
    </>
  );
}

function AssignFormDialog({ form, onClose }: { form: FormLink | null; onClose: () => void }) {
  const qc = useQueryClient();
  const open = !!form;
  const [selected, setSelected] = useState<string>("");

  const { data: clients = [] } = useQuery({
    queryKey: ["clients-select-min"],
    enabled: open,
    queryFn: async () => {
      const { data } = await supabase.from("clients").select("id, full_name").eq("archived", false).order("full_name");
      return data ?? [];
    },
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["form-assignments", form?.id],
    enabled: open && !!form?.id,
    queryFn: () => listFormAssignments(form!.id),
  });

  async function add() {
    if (!selected || !form) return;
    await assignFormToClient(form.id, selected);
    qc.invalidateQueries({ queryKey: ["form-assignments", form.id] });
    setSelected("");
  }

  async function remove(clientId: string) {
    if (!form) return;
    await unassignFormFromClient(form.id, clientId);
    qc.invalidateQueries({ queryKey: ["form-assignments", form.id] });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Assign "{form?.title}" to clients</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="flex gap-2">
            <Select value={selected} onValueChange={setSelected}>
              <SelectTrigger className="flex-1"><SelectValue placeholder="Select client…" /></SelectTrigger>
              <SelectContent>
                {clients.map((c: any) => <SelectItem key={c.id} value={c.id}>{c.full_name}</SelectItem>)}
              </SelectContent>
            </Select>
            <ActionButton onAction={add} disabled={!selected} loadingLabel="Assigning…" successLabel="Assigned" successToast="Client assigned">
              Assign
            </ActionButton>
          </div>
          <div className="space-y-1">
            {assignments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No clients assigned yet.{form?.visible_to_client ? " This form is also visible to all clients." : ""}</p>
            ) : assignments.map((a: any) => (
              <div key={a.client_id} className="flex items-center justify-between rounded border border-border bg-secondary/30 px-3 py-2 text-sm">
                <span>{a.clients?.full_name ?? a.client_id}</span>
                <Button size="sm" variant="ghost" onClick={() => remove(a.client_id)}><X className="h-4 w-4" /></Button>
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
/**
 * Website Forms — the live public forms that feed the coaching application
 * pipeline. This extends the existing forms workspace; it is not a new form
 * system. Test opens append `?test=1`, which marks the resulting submission
 * as a test so it stays out of lead metrics.
 */
function WebsiteFormsPanel() {
  const statsFn = useServerFn(getWebsiteFormStats);
  const { data } = useQuery({ queryKey: ["website-form-stats"], queryFn: () => statsFn() });
  const stats = (data?.stats ?? {}) as Record<string, { count: number; test_count: number; last_at: string | null; paths: string[] }>;

  return (
    <div className="space-y-3 p-4 md:p-6">
      <p className="text-xs text-muted-foreground">
        Live public forms on the website. Submissions land in <strong>Applications</strong> and the CRM.
      </p>
      <div className="grid gap-3">
        {WEBSITE_FORMS.map((f) => {
          const s = stats[f.name];
          const usedOn = s?.paths?.length ? s.paths.join(", ") : f.path;
          return (
            <Card key={f.id} className="border-border bg-card p-4">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="truncate font-bold">{f.name}</div>
                    <Badge
                      variant="outline"
                      className={cn(
                        "text-xs",
                        f.active
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                          : "border-amber-500/40 bg-amber-500/10 text-amber-300",
                      )}
                    >
                      {f.active ? "Active" : "Inactive"}
                    </Badge>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{f.description}</p>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Used on: <code className="rounded bg-muted px-1 py-0.5">{usedOn}</code>
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {s ? `${s.count} submission${s.count === 1 ? "" : "s"}` : "0 submissions"}
                    {s?.test_count ? ` · ${s.test_count} test` : ""}
                    {s?.last_at ? ` · last ${new Date(s.last_at).toLocaleString()}` : " · no submissions yet"}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => {
                    navigator.clipboard.writeText(`${window.location.origin}${websiteFormUrl(f)}`)
                      .then(() => toast.success("Link copied"));
                  }}>
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                  <a href={websiteFormUrl(f, { test: true })} target="_blank" rel="noreferrer">
                    <Button size="sm" variant="outline">Test</Button>
                  </a>
                  <a href={websiteFormUrl(f)} target="_blank" rel="noreferrer">
                    <Button size="sm"><ExternalLink className="mr-1 h-3.5 w-3.5" />Open live page</Button>
                  </a>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
