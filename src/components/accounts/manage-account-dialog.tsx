/**
 * Manage account (Dec 11 2026): the one place an admin changes what someone is
 * (member or coaching client), their coach, their coaching package, how their
 * access is covered and their service labels. Edit → review exactly what
 * changes → confirm; saved in one transaction and read back before it says done.
 * Billing is never changed here (it has its own screen).
 */
import { useId, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowRight, Check, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ClientNameLink } from "@/components/clients/client-name-link";
import { cn } from "@/lib/utils";
import { SERVICE_NAMES } from "@/lib/client-service-organization";
import { applyManageAccountFn, getManageAccountFn } from "@/lib/accounts/manage-account.functions";
import {
  ACCESS_LABELS,
  LABEL_KEYS,
  accountLabel,
  directoryPlacement,
  expectedOf,
  initialTarget,
  labelIncluded,
  normalizeTarget,
  summarizeChange,
  toggleLabel,
  type AccessChoice,
  type ManageAccountState,
  type ManageAccountTarget,
} from "@/lib/accounts/manage-account";

const NONE = "__none";
export const manageAccountKey = (clientId: string) => ["manage-account", clientId] as const;

export function ManageAccountDialog({
  clientId,
  name,
  onClose,
}: {
  clientId: string;
  name?: string | null;
  onClose: () => void;
}) {
  const read = useServerFn(getManageAccountFn);
  const q = useQuery({
    queryKey: manageAccountKey(clientId),
    queryFn: () => read({ data: { clientId } }),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-md gap-3 overflow-y-auto rounded-lg">
        <DialogHeader>
          <DialogTitle>Manage account</DialogTitle>
          <DialogDescription>{q.data?.name ?? name ?? "Account"}</DialogDescription>
        </DialogHeader>
        {q.isError ? (
          <p className="text-sm" role="alert">
            {q.error instanceof Error ? q.error.message : "Couldn't load the account."}{" "}
            <Button variant="link" className="px-1" onClick={() => q.refetch()}>Try again</Button>
          </p>
        ) : !q.data || (q.isFetching && !q.isFetchedAfterMount) ? (
          <p className="py-4 text-sm text-muted-foreground" role="status">Loading account…</p>
        ) : (
          <ManageAccountForm key={JSON.stringify(expectedOf(q.data)) + (q.data.labels.revision ?? "")} state={q.data} onClose={onClose} onReload={() => void q.refetch()} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ManageAccountForm({ state: s, onClose, onReload }: { state: ManageAccountState; onClose: () => void; onReload: () => void }) {
  const apply = useServerFn(applyManageAccountFn);
  const qc = useQueryClient();
  const prefix = useId();
  const [draft, setDraft] = useState<ManageAccountTarget>(() => initialTarget(s));
  const [reviewing, setReviewing] = useState(false);
  const target = useMemo(() => normalizeTarget(draft), [draft]);
  const summary = useMemo(() => summarizeChange(s, target), [s, target]);

  const mutation = useMutation({
    mutationFn: () => apply({ data: { clientId: s.clientId, expected: expectedOf(s), target } }),
    onSuccess: async (result) => {
      qc.setQueryData(manageAccountKey(s.clientId), result.state);
      // every list, roster, count and profile reads the account again
      await qc.invalidateQueries();
      toast.success(
        result.changed
          ? `Saved and checked: ${s.name} is ${accountLabel(result.state.tier, result.state.memberType).toLowerCase()} · ${directoryPlacement(result.state, result.state.tier, result.state.coachId)}`
          : "Nothing changed",
      );
      onClose();
    },
  });

  if (s.inactive)
    return (
      <p className="text-sm">
        This account is archived, deactivated or being deleted. Reactivate it from their profile first.
      </p>
    );

  if (reviewing)
    return (
      <div className="grid gap-3">
        <div className="rounded-lg border bg-muted/25 px-3 py-2">
          <p className="mb-1 text-sm font-semibold">{summary.name}</p>
          <dl className="grid gap-1 text-sm">
            {summary.rows.map((r) => (
              <div key={r.label} className="grid grid-cols-[5.5rem_1fr] gap-2">
                <dt className="text-muted-foreground">{r.label}</dt>
                <dd>
                  <span className="text-muted-foreground">{r.from}</span>
                  <ArrowRight className="mx-1 inline h-3.5 w-3.5 align-[-2px]" aria-label="to" />
                  <span className="font-medium">{r.to}</span>
                </dd>
              </div>
            ))}
            <div className="grid grid-cols-[5.5rem_1fr] gap-2">
              <dt className="text-muted-foreground">Billing</dt>
              <dd className="font-medium">Unchanged · no payment collected</dd>
            </div>
          </dl>
        </div>
        {summary.gained.length > 0 && <FeatureLine label="Gains" items={summary.gained} />}
        {summary.lost.length > 0 && <FeatureLine label="Loses" items={summary.lost} />}
        {summary.notes.map((n) => (
          <p key={n} className="text-xs text-muted-foreground">{n}</p>
        ))}
        {summary.warnings.map((w) => (
          <p key={w} role="note" className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs">
            <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden />
            {w}
          </p>
        ))}
        {mutation.isError && (
          <p role="alert" className="text-sm text-destructive">
            {mutation.error instanceof Error ? mutation.error.message : "Couldn't save."}{" "}
            <button type="button" className="underline" onClick={() => { mutation.reset(); onReload(); }}>Reload</button>
          </p>
        )}
        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <Button type="button" variant="ghost" size="sm" disabled={mutation.isPending} onClick={() => setReviewing(false)}>Back</Button>
          <Button type="button" size="sm" disabled={mutation.isPending} onClick={() => mutation.mutate()}>
            {mutation.isPending ? "Saving…" : "Confirm change"}
          </Button>
        </div>
      </div>
    );

  const coaching = target.tier === "coaching";
  return (
    <div className="grid gap-4">
      <p className="text-xs text-muted-foreground">
        Now: {accountLabel(s.tier, s.memberType)} · {directoryPlacement(s, s.tier, s.tier === "coaching" ? s.coachId : null)}
      </p>

      <fieldset className="grid gap-1.5">
        <legend className="mb-1 text-sm font-medium">Account</legend>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1" role="radiogroup" aria-label="Account">
          {(["self_serve", "coaching"] as const).map((tier) => (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={target.tier === tier}
              onClick={() => setDraft((d) => ({ ...d, tier, coachId: tier === "coaching" ? (d.coachId ?? (s.coachId || null)) : null }))}
              className={cn(
                "min-h-9 rounded-md px-2 text-sm font-medium transition-colors",
                target.tier === tier ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tier === "coaching" ? "Coaching client" : "Member"}
            </button>
          ))}
        </div>
      </fieldset>

      {coaching && (
        <>
          <Row label="Coach" htmlFor={`${prefix}-coach`}>
            <Select value={target.coachId ?? NONE} onValueChange={(v) => setDraft((d) => ({ ...d, coachId: v === NONE ? null : v }))}>
              <SelectTrigger id={`${prefix}-coach`} className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                {s.coaches.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                <SelectItem value={NONE}>No coach (unassigned)</SelectItem>
              </SelectContent>
            </Select>
          </Row>
          <Row label="Package" htmlFor={`${prefix}-package`}>
            <Select value={target.packageId ?? NONE} onValueChange={(v) => setDraft((d) => ({ ...d, packageId: v === NONE ? null : v }))}>
              <SelectTrigger id={`${prefix}-package`} className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                {s.packages.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                {s.packageId && !s.packages.some((p) => p.id === s.packageId) && <SelectItem value={s.packageId}>Current (retired) package</SelectItem>}
                <SelectItem value={NONE}>No package on file</SelectItem>
              </SelectContent>
            </Select>
          </Row>
          <Row label="Access" htmlFor={`${prefix}-access`}>
            <Select value={target.access} onValueChange={(v) => setDraft((d) => ({ ...d, access: v as AccessChoice }))}>
              <SelectTrigger id={`${prefix}-access`} className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(ACCESS_LABELS) as AccessChoice[]).map((k) => <SelectItem key={k} value={k}>{ACCESS_LABELS[k]}</SelectItem>)}
              </SelectContent>
            </Select>
          </Row>
          {s.accessNote && target.access === s.access && <p className="-mt-2 text-xs text-muted-foreground">{s.accessNote}</p>}
        </>
      )}

      <fieldset className="grid gap-0.5">
        <legend className="mb-1 text-sm font-medium">Also provides</legend>
        {LABEL_KEYS.map((key) => {
          const id = `${prefix}-${key}`;
          const on = labelIncluded(s, target.labels, key);
          return (
            <label key={key} htmlFor={id} className="flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-1 text-sm hover:bg-muted/50">
              <Checkbox id={id} checked={on} onCheckedChange={(c) => setDraft((d) => ({ ...d, labels: toggleLabel(s, d.labels, key, c === true) }))} />
              <span className="flex-1">{SERVICE_NAMES[key]}</span>
              <span className="text-xs text-muted-foreground">
                {target.labels[key] !== undefined ? "Set by hand" : s.labels.detected.includes(key) ? "From their records" : ""}
              </span>
            </label>
          );
        })}
        <p className="px-1 text-xs text-muted-foreground">Online coaching follows the account above.</p>
      </fieldset>

      <div className="grid gap-1 rounded-lg border bg-muted/25 px-3 py-2 text-sm">
        <div className="flex justify-between gap-3">
          <span className="text-muted-foreground">Billing</span>
          <span className="text-right font-medium">{s.billing.label}</span>
        </div>
        {s.billing.liveCharges.length > 0 && (
          <p className="text-xs text-muted-foreground">Live: {s.billing.liveCharges.map((c) => c.name).join(", ")}</p>
        )}
        <p className="text-xs text-muted-foreground">Changes here never charge, subscribe or cancel anything.</p>
        <Button asChild variant="link" size="sm" className="h-7 w-fit p-0">
          <ClientNameLink clientId={s.clientId} tab="billing" onClick={onClose}>Open Billing <ArrowRight aria-hidden /></ClientNameLink>
        </Button>
      </div>

      <div className="flex items-center justify-between gap-2 border-t pt-3">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button type="button" size="sm" disabled={!summary.changed} onClick={() => setReviewing(true)}>
          {summary.changed ? "Review change" : <><Check className="mr-1 h-3.5 w-3.5" aria-hidden />No changes</>}
        </Button>
      </div>
    </div>
  );
}

function Row({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_1fr] items-center gap-2">
      <label htmlFor={htmlFor} className="text-sm text-muted-foreground">{label}</label>
      {children}
    </div>
  );
}

function FeatureLine({ label, items }: { label: string; items: string[] }) {
  return (
    <p className="text-sm">
      <span className="text-muted-foreground">{label}: </span>
      {items.join(" · ")}
    </p>
  );
}
