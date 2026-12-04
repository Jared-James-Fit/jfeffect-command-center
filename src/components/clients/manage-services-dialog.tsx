import { Suspense, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ClientNameLink } from "./client-name-link";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import {
  getServiceOrganizationFn,
  saveServiceOrganizationFn,
} from "@/lib/client-service-organization.functions";
import {
  applyServiceOverrides,
  changeServiceSelection,
  SERVICE_KEYS,
  SERVICE_NAMES,
  type OrganizationSettings,
  type ServiceKey,
} from "@/lib/client-service-organization";

const ChangeServiceSheet = lazyWithRetry(() =>
  import("./change-service-sheet").then((module) => ({ default: module.ChangeServiceSheet })),
);
const organizationKey = (clientId: string) => ["service-organization", clientId] as const;
const automatic: OrganizationSettings = { overrides: {}, primary: null };

type OrganizationView = Awaited<ReturnType<typeof getServiceOrganizationFn>>;

export function ManageServicesDialog({
  clientId,
  name,
  onClose,
}: {
  clientId: string;
  name: string | null;
  onClose: () => void;
}) {
  const [membershipOpen, setMembershipOpen] = useState(false);
  const read = useServerFn(getServiceOrganizationFn);
  const q = useQuery({
    queryKey: organizationKey(clientId),
    queryFn: () => read({ data: { clientId } }),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  if (membershipOpen) {
    return (
      <Suspense fallback={null}>
        <ChangeServiceSheet
          clientId={clientId}
          clientName={name}
          open
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
        />
      </Suspense>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-md gap-3 rounded-lg">
        <DialogHeader>
          <DialogTitle>Manage Services</DialogTitle>
          <DialogDescription>
            {name ?? "Client"} · Client directory classifications
          </DialogDescription>
        </DialogHeader>
        {q.isError ? (
          <p className="text-sm">
            Couldn’t load services.{" "}
            <Button variant="link" className="px-1" onClick={() => q.refetch()}>
              Try again
            </Button>
          </p>
        ) : !q.data || (q.isFetching && !q.isFetchedAfterMount) ? (
          <p className="py-4 text-sm text-muted-foreground" role="status">
            Loading services…
          </p>
        ) : (
          <OrganizationFields
            key={q.data.revision ?? "initial"}
            clientId={clientId}
            value={q.data}
            onClose={onClose}
            onReload={() => void q.refetch()}
            onManageMembership={() => setMembershipOpen(true)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function OrganizationFields({
  clientId,
  value,
  onClose,
  onReload,
  onManageMembership,
}: {
  clientId: string;
  value: OrganizationView;
  onClose: () => void;
  onReload: () => void;
  onManageMembership: () => void;
}) {
  const save = useServerFn(saveServiceOrganizationFn);
  const qc = useQueryClient();
  const prefix = useId();
  const [draft, setDraft] = useState<OrganizationSettings>(value.preferences);
  const selected = applyServiceOverrides(value.detected, draft);
  const changed =
    draft.primary !== value.preferences.primary ||
    SERVICE_KEYS.some((key) => draft.overrides[key] !== value.preferences.overrides[key]);
  const hasSavedOverrides =
    !!value.preferences.primary || Object.keys(value.preferences.overrides).length > 0;

  const mutation = useMutation({
    mutationFn: (settings: OrganizationSettings) =>
      save({ data: { clientId, settings, revision: value.revision } }),
    onSuccess: async (saved) => {
      // Refetch the roster so filtering, grouping and counts use the saved preferences together.
      await qc.invalidateQueries({ queryKey: ["clients-directory"] });
      qc.setQueryData(organizationKey(clientId), {
        ...value,
        ...saved,
        ...applyServiceOverrides(value.detected, saved.preferences),
      });
      toast.success("Service classifications saved");
      onClose();
    },
  });

  function reset() {
    if (hasSavedOverrides) mutation.mutate(automatic);
    else setDraft(automatic);
  }

  function saveDraft() {
    const removedPrimary =
      draft.primary &&
      value.services.includes(draft.primary) &&
      !selected.services.includes(draft.primary);
    mutation.mutate(removedPrimary ? { ...draft, primary: null } : draft);
  }

  return (
    <>
      <div className="grid gap-1 rounded-lg border bg-muted/25 px-3 py-2 text-sm">
        <dl className="grid gap-1">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Membership</dt>
            <dd className="text-right font-medium">{value.membership}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Billing</dt>
            <dd className="text-right font-medium">{value.billing.label}</dd>
          </div>
        </dl>
        {value.canManageMembership ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-8 w-fit p-0"
            disabled={mutation.isPending}
            onClick={onManageMembership}
          >
            Manage membership &amp; services <ArrowRight aria-hidden />
          </Button>
        ) : (
          <Button asChild variant="link" size="sm" className="h-8 w-fit p-0">
            <ClientNameLink clientId={clientId} onClick={onClose}>
              View client profile <ArrowRight aria-hidden />
            </ClientNameLink>
          </Button>
        )}
      </div>

      <fieldset disabled={!value.editable || mutation.isPending} className="min-w-0 space-y-1">
        <legend className="mb-1 text-sm font-medium">Directory services</legend>
        {SERVICE_KEYS.map((key) => {
          const id = `${prefix}-${key}`;
          const override = draft.overrides[key];
          return (
            <label
              htmlFor={id}
              key={key}
              className="flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm hover:bg-muted/50"
            >
              <Checkbox
                id={id}
                checked={selected.services.includes(key)}
                disabled={!value.editable || mutation.isPending}
                onCheckedChange={(checked) =>
                  setDraft((current) =>
                    changeServiceSelection(
                      value.detected,
                      value.preferences,
                      current,
                      key,
                      checked === true,
                    ),
                  )
                }
              />
              <span className="flex-1">{SERVICE_NAMES[key]}</span>
              {override !== undefined ? (
                <span className="text-xs text-muted-foreground">Manual</span>
              ) : value.detected.includes(key) ? (
                <span className="text-xs text-muted-foreground">Detected</span>
              ) : null}
            </label>
          );
        })}
      </fieldset>

      <details className="rounded-md border px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium">Advanced Options</summary>
        <div className="mt-2 flex items-center justify-between gap-3">
          <span>Primary service</span>
          <Select
            disabled={!value.editable || mutation.isPending}
            value={
              draft.primary && selected.services.includes(draft.primary)
                ? draft.primary
                : "automatic"
            }
            onValueChange={(next) =>
              setDraft((current) => ({
                ...current,
                primary: next === "automatic" ? null : (next as ServiceKey),
              }))
            }
          >
            <SelectTrigger aria-label="Primary service" className="h-9 max-w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="automatic">
                Automatic
                {selected.primary && !draft.primary ? ` · ${SERVICE_NAMES[selected.primary]}` : ""}
              </SelectItem>
              {selected.services.map((key) => (
                <SelectItem key={key} value={key}>
                  {SERVICE_NAMES[key]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </details>

      <p className="text-xs text-muted-foreground">
        {value.editable
          ? "Selections affect the client directory only."
          : "The assigned coach and admins can edit these classifications."}
      </p>
      {mutation.isError && (
        <p role="alert" className="text-sm text-destructive">
          {mutation.error.message}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              mutation.reset();
              onReload();
            }}
          >
            Reload
          </button>
        </p>
      )}
      {value.editable && (
        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={mutation.isPending || (!hasSavedOverrides && !changed)}
            onClick={reset}
          >
            Reset to Automatic
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!changed || mutation.isPending}
            onClick={saveDraft}
          >
            {mutation.isPending ? "Saving…" : "Save Changes"}
          </Button>
        </div>
      )}
    </>
  );
}
