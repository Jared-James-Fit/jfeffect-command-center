/**
 * Settings → Feature access (platform admin): the one switchboard for what
 * each coach, business or future plan may use beyond its role
 * (docs/COACHING_PLATFORM_BUILD.md). Every grant goes through
 * `admin_feature_grant` / `admin_feature_revoke` with the admin's own login,
 * so the database checks and records who granted it.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { grantLive, grantScope, grantStateWords, type FeatureGrant } from "@/lib/features/gating";

export const Route = createFileRoute("/_authenticated/admin/settings_/features")({ component: FeatureAccessPage });

type Feature = { key: string; label: string; description: string; area: string; default_roles: string[]; sort_order: number };
type Person = { user_id: string; full_name: string | null; email: string | null; org_id: string | null };
type Business = { id: string; name: string; kind: string; plan_key: string | null; is_test: boolean };

const db = supabase as any;

function FeatureAccessPage() {
  const { accountRole, loading } = useAuth();
  if (loading) return <Loader2 className="m-4 h-5 w-5 animate-spin" />;
  if (accountRole !== "admin") {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-4">
        <PageHeader title="Feature access" />
        <Card className="p-4 text-[13px] text-muted-foreground">Only the platform admin can see this page.</Card>
      </div>
    );
  }
  return <FeatureAccessBody />;
}

function FeatureAccessBody() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["feature-access"],
    queryFn: async () => {
      const [f, g, c, o] = await Promise.all([
        db.from("platform_features").select("key, label, description, area, default_roles, sort_order").order("sort_order"),
        db.from("platform_feature_grants").select("*").is("revoked_at", null).order("created_at", { ascending: false }),
        db.from("coaches").select("user_id, full_name, email, org_id").not("user_id", "is", null).eq("archived", false),
        db.from("organizations").select("id, name, kind, plan_key, is_test").order("name"),
      ]);
      for (const r of [f, g, c, o]) if (r.error) throw new Error(r.error.message);
      return { features: f.data as Feature[], grants: g.data as FeatureGrant[], people: c.data as Person[], businesses: o.data as Business[] };
    },
  });
  const revoke = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.rpc("admin_feature_revoke", { _grant: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Taken back");
      void qc.invalidateQueries({ queryKey: ["feature-access"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't take it back"),
  });

  if (q.isLoading) return <Loader2 className="m-4 h-5 w-5 animate-spin" />;
  if (q.error) return <Card className="m-4 p-4 text-[13px] text-destructive">{(q.error as Error).message}</Card>;
  const { features, grants, people, businesses } = q.data!;
  const who = (g: FeatureGrant) => {
    const scope = grantScope(g);
    if (scope === "user") {
      const p = people.find((x) => x.user_id === g.user_id);
      return p?.full_name || p?.email || "A person";
    }
    if (scope === "organization") return businesses.find((b) => b.id === g.org_id)?.name ?? "A business";
    return `Plan: ${g.plan_key}`;
  };
  const areas = [...new Set(features.map((f) => f.area))];
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4" data-feature-access>
      <PageHeader title="Feature access" />
      <p className="text-[13px] text-muted-foreground">
        What each coach, business or plan can use. You always have everything. A person's own setting wins over their
        business's, and their business's over its plan's; with none, the default applies.
      </p>
      <GrantForm features={features} people={people} businesses={businesses} onDone={() => qc.invalidateQueries({ queryKey: ["feature-access"] })} />
      {areas.map((area) => (
        <Card key={area} className="divide-y divide-border p-0">
          <p className="px-4 py-3 text-[16px] font-semibold">{area === "cleo" ? "Cleo" : area === "coaching" ? "Coaching tools" : area}</p>
          {features
            .filter((f) => f.area === area)
            .map((f) => {
              const live = grants.filter((g) => g.feature_key === f.key && grantLive(g));
              return (
                <div key={f.key} className="px-4 py-3" data-feature={f.key}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[14px] font-medium">{f.label}</p>
                      <p className="text-[12px] text-muted-foreground">{f.description}</p>
                    </div>
                    <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      {f.default_roles.includes("coach") ? "Coaches by default" : "Admin only by default"}
                    </span>
                  </div>
                  {live.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {live.map((g) => (
                        <li key={g.id} className="flex items-center gap-2 text-[13px]">
                          <span className={g.enabled ? "text-foreground" : "text-muted-foreground line-through"}>{who(g)}</span>
                          <span className="text-[12px] text-muted-foreground">
                            · {grantStateWords(g)}
                            {g.ends_at ? ` until ${new Date(g.ends_at).toLocaleDateString()}` : ""}
                          </span>
                          <button type="button" className="ml-auto h-9 px-2 text-[12px] font-medium text-muted-foreground hover:text-foreground" disabled={revoke.isPending} onClick={() => revoke.mutate(g.id)}>
                            Take back
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
        </Card>
      ))}
    </div>
  );
}

function GrantForm({ features, people, businesses, onDone }: { features: Feature[]; people: Person[]; businesses: Business[]; onDone: () => void }) {
  const [feature, setFeature] = useState(features[0]?.key ?? "");
  const [scope, setScope] = useState<"user" | "organization" | "plan">("user");
  const [target, setTarget] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [ends, setEnds] = useState("");
  const options = useMemo(
    () =>
      scope === "user"
        ? people.map((p) => ({ id: p.user_id, label: p.full_name || p.email || p.user_id }))
        : businesses.filter((b) => b.kind !== "jf_effect").map((b) => ({ id: b.id, label: `${b.name}${b.is_test ? " (test)" : ""}` })),
    [scope, people, businesses],
  );
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await db.rpc("admin_feature_grant", {
        _key: feature,
        _user: scope === "user" ? target : null,
        _org: scope === "organization" ? target : null,
        _plan: scope === "plan" ? target.trim() : null,
        _enabled: enabled,
        _ends_at: ends ? new Date(`${ends}T23:59:59`).toISOString() : null,
        _note: null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Saved");
      setTarget("");
      onDone();
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save that"),
  });
  const select = "h-10 w-full rounded-lg border border-border bg-background px-2.5 text-[14px]";
  return (
    <Card className="space-y-3 p-4" data-feature-grant-form>
      <p className="text-[16px] font-semibold">Give or take away access</p>
      <select className={select} value={feature} onChange={(e) => setFeature(e.target.value)} aria-label="Feature">
        {features.map((f) => (
          <option key={f.key} value={f.key}>{f.label}</option>
        ))}
      </select>
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1" role="radiogroup" aria-label="For">
        {(["user", "organization", "plan"] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={scope === s}
            onClick={() => {
              setScope(s);
              setTarget("");
            }}
            className={`h-9 rounded-md text-[13px] font-medium ${scope === s ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}
          >
            {s === "user" ? "A person" : s === "organization" ? "A business" : "A plan"}
          </button>
        ))}
      </div>
      {scope === "plan" ? (
        <Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="Plan key, e.g. coach_pro" className="h-10" />
      ) : (
        <select className={select} value={target} onChange={(e) => setTarget(e.target.value)} aria-label={scope === "user" ? "Person" : "Business"}>
          <option value="">{scope === "user" ? "Pick a coach" : options.length ? "Pick a business" : "No other businesses yet"}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-[13px]">
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="On" /> {enabled ? "On" : "Off"}
        </label>
        <label className="flex items-center gap-2 text-[13px] text-muted-foreground">
          Until <Input type="date" value={ends} onChange={(e) => setEnds(e.target.value)} className="h-9 w-40" />
        </label>
        <Button className="ml-auto h-10" disabled={!feature || !target.trim() || save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save
        </Button>
      </div>
    </Card>
  );
}
