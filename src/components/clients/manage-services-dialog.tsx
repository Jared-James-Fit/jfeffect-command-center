import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import {
  getServiceOrganizationFn,
  saveServiceOrganizationFn,
} from "@/lib/client-service-organization.functions";
import {
  applyServiceOverrides,
  SERVICE_KEYS,
  SERVICE_NAMES,
  type OrganizationSettings,
  type ServiceKey,
  type ServiceOrganization,
} from "@/lib/client-service-organization";

export function ManageServicesDialog({
  clientId,
  name,
  onClose,
}: {
  clientId: string;
  name: string | null;
  onClose: () => void;
}) {
  const read = useServerFn(getServiceOrganizationFn);
  const q = useQuery({
    queryKey: ["service-organization", clientId],
    queryFn: () => read({ data: { clientId } }),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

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
        ) : !q.data ? (
          <p className="py-4 text-sm text-muted-foreground" role="status">
            Loading services…
          </p>
        ) : (
          <OrganizationFields clientId={clientId} value={q.data} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function OrganizationFields({
  clientId,
  value,
  onClose,
}: {
  clientId: string;
  value: ServiceOrganization & { editable: boolean };
  onClose: () => void;
}) {
  const save = useServerFn(saveServiceOrganizationFn);
  const qc = useQueryClient();
  const [settings, setSettings] = useState<OrganizationSettings>(value.preferences);
  const selected = applyServiceOverrides(value.detected, settings);
  const changed =
    settings.primary !== value.preferences.primary ||
    SERVICE_KEYS.some((key) => settings.overrides[key] !== value.preferences.overrides[key]);
  const mutation = useMutation({
    mutationFn: () => save({ data: { clientId, settings, expected: value.preferences } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["service-organization", clientId] });
      void qc.invalidateQueries({ queryKey: ["clients-directory"] });
      toast.success("Service classifications saved");
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });

  function setOverride(key: ServiceKey, next: string) {
    setSettings((previous) => {
      const overrides = { ...previous.overrides };
      if (next === "automatic") delete overrides[key];
      else overrides[key] = next === "include";
      const keepsPrimary =
        previous.primary !== key || (overrides[key] ?? value.detected.includes(key));
      return { overrides, primary: keepsPrimary ? previous.primary : null };
    });
  }

  return (
    <>
      <div className="grid gap-1 text-sm">
        <div className="flex justify-between gap-3">
          <span className="text-muted-foreground">Membership</span>
          <span className="text-right font-medium">{value.membership}</span>
        </div>
        <div className="flex justify-between gap-3">
          <span className="text-muted-foreground">Detected</span>
          <span className="text-right">
            {value.detected.map((key) => SERVICE_NAMES[key]).join(", ") || "None"}
          </span>
        </div>
      </div>
      <fieldset
        disabled={!value.editable || mutation.isPending}
        className="grid gap-2 border-t pt-3"
      >
        <legend className="sr-only">Service classifications</legend>
        {SERVICE_KEYS.map((key) => {
          const detected = value.detected.includes(key);
          const override = settings.overrides[key];
          return (
            <div className="flex items-center justify-between gap-2 text-sm" key={key}>
              <span>{SERVICE_NAMES[key]}</span>
              <Select
                disabled={!value.editable || mutation.isPending}
                value={override == null ? "automatic" : override ? "include" : "exclude"}
                onValueChange={(next) => setOverride(key, next)}
              >
                <SelectTrigger aria-label={SERVICE_NAMES[key]} className="h-9 w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="automatic">Auto · {detected ? "Included" : "Off"}</SelectItem>
                  <SelectItem value="include">Include</SelectItem>
                  <SelectItem value="exclude">Exclude</SelectItem>
                </SelectContent>
              </Select>
            </div>
          );
        })}
        <div className="flex items-center justify-between gap-2 border-t pt-2 text-sm">
          <span>Primary service</span>
          <Select
            disabled={!value.editable || mutation.isPending}
            value={
              settings.primary && selected.services.includes(settings.primary)
                ? settings.primary
                : "automatic"
            }
            onValueChange={(next) =>
              setSettings((previous) => ({
                ...previous,
                primary: next === "automatic" ? null : (next as ServiceKey),
              }))
            }
          >
            <SelectTrigger aria-label="Primary service" className="h-9 max-w-52">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="automatic">Automatic</SelectItem>
              {selected.services.map((key) => (
                <SelectItem key={key} value={key}>
                  {SERVICE_NAMES[key]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </fieldset>
      <p className="text-xs text-muted-foreground">
        These changes affect the client directory only. Use the existing service or plan actions to
        change access or billing.
      </p>
      {value.editable && (
        <div className="flex items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={
              mutation.isPending || (!settings.primary && !Object.keys(settings.overrides).length)
            }
            onClick={() => setSettings({ overrides: {}, primary: null })}
          >
            Reset to automatic
          </Button>
          <Button
            size="sm"
            disabled={!changed || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? "Saving…" : "Save classifications"}
          </Button>
        </div>
      )}
    </>
  );
}
