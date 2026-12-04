import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { PageHeader } from "@/components/app-shell";
import { cn } from "@/lib/utils";
import { FilloutSubmissionsPage } from "@/route-pages/_authenticated/admin/fillout-submissions";
import { ReviewsTab } from "@/components/forms/reviews-tab";
import { RequestsTab } from "@/components/forms/requests-tab";
import { AiSettingsTab } from "@/components/forms/ai-settings-tab";
import { SchedulerTab } from "@/components/forms/scheduler-tab";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Plus, ExternalLink, Copy, Eye, MoreHorizontal, Pencil, Archive, Trash2, ArchiveRestore, FileEdit, Users, X } from "lucide-react";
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
import { TABS, WORKFLOW_SECTIONS, type FormsSearch } from "@/route-pages/_authenticated/admin/forms-tabs";
import { useAuth } from "@/lib/auth";
import { SubmissionsInbox } from "@/components/forms/submissions-inbox";
import { AdminCoachingSchedules } from "@/components/admin/coaching-schedules";
import { CardSkeleton } from "@/components/loading";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { getRouteApi as __getRouteApi } from "@tanstack/react-router";
const Route = __getRouteApi("/_authenticated/admin/forms");

const AdminNativeForms = lazyWithRetry(() =>
  import("./native-forms").then((m) => ({ default: m.AdminNativeForms })),
);
const RequirementsWorkspace = lazyWithRetry(() =>
  import("@/components/requirements/requirements-workspace").then((m) => ({ default: m.RequirementsWorkspace })),
);
const CoachingAgreementsPage = lazyWithRetry(() =>
  import("./coaching-agreements").then((m) => ({ default: m.CoachingAgreementsPage })),
);
const AgreementsAdminPage = lazyWithRetry(() =>
  import("./agreements.index").then((m) => ({ default: m.AgreementsAdminPage })),
);
const ApplicationsInbox = lazyWithRetry(() =>
  import("./sales.coaching-applications").then((m) => ({ default: m.ApplicationsInbox })),
);
const AutomationsHub = lazyWithRetry(() =>
  import("./automations").then((m) => ({ default: m.AutomationsHub })),
);
const AgreementRecords = lazyWithRetry(() =>
  import("@/components/forms/agreement-form-row").then((m) => ({ default: m.AgreementRecords })),
);
const ActivateAccountInvitation = lazyWithRetry(() =>
  import("@/components/account/activate-account-invitation").then((m) => ({ default: m.ActivateAccountInvitation })),
);

type ViewLink = { label: string; search: FormsSearch; adminOnly?: boolean };
const views: Record<(typeof WORKFLOW_SECTIONS)[number]["label"], ViewLink[]> = {
  Library: [
    { label: "App forms", search: { tab: "builder" } },
    { label: "Document links", search: { tab: "builder", sub: "document-forms" } },
    { label: "Website forms", search: { tab: "builder", sub: "website" } },
    { label: "Account sign-up", search: { tab: "builder", sub: "account-setup" } },
  ],
  Inbox: [
    { label: "Submissions", search: { tab: "submissions" } },
    { label: "Requests", search: { tab: "requests" } },
    { label: "Reply drafts", search: { tab: "reviews" } },
    { label: "Applications", search: { tab: "applications" } },
    { label: "Fillout inbox", search: { tab: "fillout" } },
  ],
  Automations: [
    { label: "Automated actions", search: { tab: "automations" } },
    { label: "Check-in schedules", search: { tab: "schedules" } },
    { label: "Scheduler", search: { tab: "scheduler" } },
    { label: "Reply settings", search: { tab: "ai-settings" }, adminOnly: true },
    { label: "Integrations", search: { tab: "integrations" } },
  ],
  Agreements: [
    { label: "People", search: { tab: "requirements" } },
    { label: "Requirements", search: { tab: "requirements", view: "rules" } },
    { label: "Documents", search: { tab: "requirements", view: "documents" }, adminOnly: true },
    { label: "Coaching signatures", search: { tab: "coaching-agreements" }, adminOnly: true },
    { label: "External agreements", search: { tab: "agreements" } },
    { label: "Records", search: { tab: "agreement-records" }, adminOnly: true },
  ],
};

export function FormsWorkspacePage() {
  const { tab, sub, kind, status, view, form, new: create } = Route.useSearch();
  const { accountRole } = useAuth();
  const isAdmin = accountRole === "admin";
  const section = TABS[tab];
  const activeView = isAdmin || view !== "documents" ? view : undefined;
  const librarySub = views.Library.some((item) => item.search.sub === sub) ? sub : undefined;
  const restricted = !isAdmin && (tab === "ai-settings" || tab === "coaching-agreements" || tab === "agreement-records");

  return (
    <>
      <PageHeader title="Forms & Workflows" />
          <nav aria-label="Forms & Workflows" className="border-b border-border bg-background/50 px-2 md:px-4">
            <div className="-mb-px flex gap-1">
              {WORKFLOW_SECTIONS.map((item) => {
                const active = item.label === section;
                return (
                  <Link
                    key={item.tab}
                    to="/admin/forms"
                    search={{ tab: item.tab }}
                    activeOptions={{ exact: true }}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "shrink-0 whitespace-nowrap border-b-2 px-2.5 py-3 text-sm font-semibold transition-colors sm:px-4",
                      active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>
          </nav>
          <nav aria-label={section} className="flex gap-1 overflow-x-auto border-b border-border bg-background/30 px-2 py-1.5 md:px-4">
            {views[section].filter((item) => !item.adminOnly || isAdmin).map((item) => {
              const active = item.search.tab === tab &&
                (tab !== "builder" || item.search.sub === librarySub) &&
                (tab !== "requirements" || (item.search.view ?? "people") === (activeView ?? "people"));
              return (
                <Link
                  key={item.label}
                  to="/admin/forms"
                  search={item.search}
                  activeOptions={{ exact: true }}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex min-h-9 shrink-0 items-center rounded-md px-3 text-sm font-medium",
                    active ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

      <Suspense fallback={<CardSkeleton className="m-4 md:m-6" lines={4} label={`Loading ${section.toLowerCase()}`} />}>
        {restricted ? <p className="p-6 text-sm text-muted-foreground">Only an admin can open this view.</p> : (
          <>
            {tab === "builder" && (
              librarySub === "document-forms" ? <DocumentFormsPanel /> :
              librarySub === "website" ? <WebsiteFormsPanel /> :
              librarySub === "account-setup" ? <AccountSetupPanel /> : <AdminNativeForms embedded initialFormId={form} createRequested={create === 1} />
            )}
            {tab === "submissions" && <SubmissionsInbox key={`${kind ?? "all"}:${status ?? "all"}`} initialKind={kind} initialStatus={status} />}
            {tab === "requests" && <RequestsTab key={kind ?? "all"} initialKind={kind === "progress" ? undefined : kind} />}
            {tab === "reviews" && <ReviewsTab />}
            {tab === "fillout" && <FilloutSubmissionsPage embedded />}
            {tab === "applications" && <ApplicationsInbox embedded />}
            {tab === "automations" && <AutomationsHub />}
            {tab === "schedules" && <AdminCoachingSchedules />}
            {tab === "scheduler" && <SchedulerTab />}
            {tab === "ai-settings" && <AiSettingsTab />}
            {tab === "integrations" && <IntegrationsPanel />}
            {tab === "requirements" && <RequirementsWorkspace initialView={activeView} />}
            {tab === "coaching-agreements" && <CoachingAgreementsPage />}
            {tab === "agreements" && <AgreementsAdminPage embedded />}
            {tab === "agreement-records" && <AgreementRecords />}
          </>
        )}
      </Suspense>
    </>
  );
}

function AccountSetupPanel() {
  const [preview, setPreview] = useState(false);
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 md:p-6">
      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Account invitation</h2>
        <p className="text-sm text-muted-foreground">Prepare an account from Clients. When you send the invitation, the client verifies their email and a new user chooses a password. The app then opens their portal or the competition they were invited to.</p>
        <p className="text-sm text-muted-foreground">The client’s services and account determine which forms and agreements they see. Review those rules or open an individual client to see what they still owe.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setPreview(true)}><Eye className="mr-1.5 h-4 w-4" />Preview invitation</Button>
          <Button asChild size="sm" variant="outline"><Link to="/admin/clients">Open Clients</Link></Button>
          <Button asChild size="sm" variant="outline"><Link to="/admin/forms" search={{ tab: "requirements", view: "rules" }}>Onboarding requirements</Link></Button>
        </div>
      </Card>
      <Dialog open={preview} onOpenChange={setPreview}>
        <DialogContent>
          <DialogHeader><DialogTitle>Account invitation preview</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Sample account. Codes and passwords are simulated.</p>
          <Suspense fallback={<CardSkeleton lines={3} label="Loading invitation" />}>
            {preview && <ActivateAccountInvitation preview />}
          </Suspense>
        </DialogContent>
      </Dialog>
    </div>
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
          Unmatched submissions appear in <strong>Inbox → Fillout inbox</strong>.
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
          External SignNow agreements send signature updates through the connected webhook. The webhook lives at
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

function DocumentFormsPanel() {
  const qc = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<FormLink | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<FormLink | null>(null);
  const [assignTarget, setAssignTarget] = useState<FormLink | null>(null);

  const { data: documentLinks = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["forms-list", showArchived],
    queryFn: () => listForms({ archived: showArchived }),
  });

  function refresh() { qc.invalidateQueries({ queryKey: ["forms-list"] }); }

  function copyUrl(url: string) {
    navigator.clipboard.writeText(url).then(() => toast.success("Link copied"));
  }

  return (
    <>
      <div className="p-4 md:p-8 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Button variant={showArchived ? "outline" : "default"} size="sm" onClick={() => setShowArchived(false)}>Active</Button>
            <Button variant={showArchived ? "default" : "outline"} size="sm" onClick={() => setShowArchived(true)}>Archive</Button>
          </div>
          {!showArchived && <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true); }}>
            <Plus className="mr-2 h-4 w-4" /> Add document link
          </Button>}
        </div>

        {isLoading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : isError ? (
          <button type="button" className="text-sm underline" onClick={() => void refetch()}>Could not load document links. Retry</button>
        ) : documentLinks.length === 0 ? (
          <Card className="border-border bg-card p-8 text-center">
            <FileEdit className="mx-auto h-8 w-8 text-muted-foreground" />
            <div className="mt-3 font-semibold">{showArchived ? "No archived document links" : "No active document links"}</div>
          </Card>
        ) : (
          <div className="grid gap-3">
            {documentLinks.map((f) => (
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
                        {!f.archived && <>
                          <DropdownMenuItem onClick={() => { setEditing(f); setDialogOpen(true); }}><Pencil className="mr-2 h-4 w-4" />Edit</DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setAssignTarget(f)}><Users className="mr-2 h-4 w-4" />Assign to clients</DropdownMenuItem>
                        </>}
                        <DropdownMenuItem onClick={async () => {
                          try {
                            await archiveForm(f.id, !f.archived);
                            refresh();
                            toast.success(f.archived ? "Restored" : "Archived");
                          } catch (error) {
                            toast.error(error instanceof Error ? error.message : "Could not update this link");
                          }
                        }}>
                          {f.archived ? <><ArchiveRestore className="mr-2 h-4 w-4" />Restore</> : <><Archive className="mr-2 h-4 w-4" />Archive</>}
                        </DropdownMenuItem>
                        {f.archived && <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem className="text-destructive" onClick={() => setDeleteTarget(f)}><Trash2 className="mr-2 h-4 w-4" />Delete permanently</DropdownMenuItem>
                        </>}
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
          try {
            await deleteForm(deleteTarget.id);
            setDeleteTarget(null);
            refresh();
            toast.success("Deleted");
          } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not delete this link");
          }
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
 * pipeline. Preview uses the public renderer with its write paths disabled.
 */
function WebsiteFormsPanel() {
  const statsFn = useServerFn(getWebsiteFormStats);
  const { data } = useQuery({ queryKey: ["website-form-stats"], queryFn: () => statsFn() });
  const stats = (data?.stats ?? {}) as Record<string, { count: number; test_count: number; last_at: string | null; paths: string[] }>;

  return (
    <div className="space-y-3 p-4 md:p-6">
      <p className="text-sm text-muted-foreground">
        Public applications feed the <Link to="/admin/forms" search={{ tab: "applications" }} className="font-medium text-primary hover:underline">Applications inbox</Link> and CRM.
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
                  {f.active && <Button asChild size="sm" variant="outline">
                    <a href={websiteFormUrl(f, { preview: true })} target="_blank" rel="noreferrer">Preview</a>
                  </Button>}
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
