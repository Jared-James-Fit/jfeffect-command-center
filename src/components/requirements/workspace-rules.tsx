/**
 * Forms → Agreements → Requirements: the catalogue of what people are asked
 * for, grouped for clients and (the admin's) for the team, each with who it's
 * for, how it's asked and where it stands across the people on the list.
 * Only the owner opens one to change it (RuleSheet); a coach and the
 * view-only login read it.
 */
import { useMemo, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/loading";
import { ENFORCEMENT_LABEL, MANAGED_LABEL } from "@/lib/requirements/model";
import { isDone } from "@/lib/requirements/engine";
import type { PersonRow, RuleRow } from "@/lib/requirements/views";
import type { RequirementPeopleData } from "@/components/requirements/workspace-people";
import { RuleSheet } from "@/components/requirements/workspace-rule-sheet";

export type RuleCounts = {
  /** People it applies to (on the caller's list). */
  applies: number;
  done: number;
  needed: number;
  review: number;
  /** Every item for it is waiting on the document or form going live. */
  notLive: boolean;
  /** Why it isn't live, from the engine ("No version is published yet."). */
  notLiveReason: string | null;
};

/** Where each requirement stands across the people on the list. */
export function ruleCounts(
  rules: readonly Pick<RuleRow, "id">[],
  people: readonly Pick<PersonRow, "items">[],
): Map<string, RuleCounts> {
  const out = new Map<string, RuleCounts>();
  for (const r of rules)
    out.set(r.id, {
      applies: 0,
      done: 0,
      needed: 0,
      review: 0,
      notLive: false,
      notLiveReason: null,
    });
  const live = new Map<string, number>();
  for (const p of people) {
    for (const item of p.items) {
      const c = out.get(item.ruleId);
      if (!c) continue;
      c.applies++;
      if (!item.live) {
        c.notLiveReason ??= item.reason || null;
        continue;
      }
      live.set(item.ruleId, (live.get(item.ruleId) ?? 0) + 1);
      if (item.status === "outstanding") c.needed++;
      else if (item.status === "awaiting_review") c.review++;
      else if (isDone(item)) c.done++;
    }
  }
  for (const [id, c] of out) c.notLive = c.applies > 0 && !live.get(id);
  return out;
}

/** How a requirement is asked, in words. */
export function askedLine(r: Pick<RuleRow, "managedBy" | "enforcement" | "graceDays">): string {
  if (r.managedBy) return MANAGED_LABEL[r.managedBy];
  if (r.enforcement === "gate") {
    return r.graceDays > 0
      ? `${ENFORCEMENT_LABEL.gate} · ${r.graceDays} ${r.graceDays === 1 ? "day's" : "days'"} grace`
      : ENFORCEMENT_LABEL.gate;
  }
  return ENFORCEMENT_LABEL[r.enforcement];
}

const bySort = (a: RuleRow, b: RuleRow) => a.sort - b.sort || a.title.localeCompare(b.title);

export function RequirementRulesView({
  data,
  isAdmin,
  onChanged,
}: {
  data: RequirementPeopleData;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  // One sheet: the rule it's on (null: a new one) stays while it slides away.
  const [sheet, setSheet] = useState<{ open: boolean; rule: RuleRow | null; n: number }>({
    open: false,
    rule: null,
    n: 0,
  });
  const openSheet = (rule: RuleRow | null) => setSheet((s) => ({ open: true, rule, n: s.n + 1 }));
  const canManage = data.canManage;
  const counts = useMemo(() => ruleCounts(data.rules, data.people), [data.rules, data.people]);
  const client = useMemo(
    () => data.rules.filter((r) => r.kind === "client").sort(bySort),
    [data.rules],
  );
  const team = useMemo(
    () => data.rules.filter((r) => r.kind === "team").sort(bySort),
    [data.rules],
  );

  return (
    <div className="space-y-5" data-requirement-rules>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          What people are asked to accept or complete, and who each is for.
          {!canManage && " Only the owner can change them."}
        </p>
        {canManage && (
          <Button className="h-10" onClick={() => openSheet(null)}>
            <Plus className="h-4 w-4" /> New requirement
          </Button>
        )}
      </div>

      <RuleGroup
        title="For clients"
        rules={client}
        counts={counts}
        canManage={canManage}
        onOpen={openSheet}
      />
      {isAdmin && (
        <RuleGroup
          title="For the team"
          rules={team}
          counts={counts}
          canManage={canManage}
          onOpen={openSheet}
        />
      )}

      {canManage && (
        <RuleSheet
          open={sheet.open}
          rule={sheet.rule}
          formKey={sheet.n}
          rules={data.rules}
          onOpenChange={(o) => {
            if (!o) setSheet((s) => ({ ...s, open: false }));
          }}
          onSaved={onChanged}
        />
      )}
    </div>
  );
}

function RuleGroup({
  title,
  rules,
  counts,
  canManage,
  onOpen,
}: {
  title: string;
  rules: RuleRow[];
  counts: Map<string, RuleCounts>;
  canManage: boolean;
  onOpen: (r: RuleRow) => void;
}) {
  return (
    <section className="space-y-2" aria-label={title}>
      <h3 className="px-0.5 text-sm font-semibold">{title}</h3>
      {rules.length === 0 ? (
        <EmptyState size="inline" title="Nothing asked for yet." />
      ) : (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
          {rules.map((r) => (
            <li key={r.id} data-requirement-rule={r.key}>
              <RuleLine r={r} c={counts.get(r.id)} canManage={canManage} onOpen={() => onOpen(r)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RuleLine({
  r,
  c,
  canManage,
  onOpen,
}: {
  r: RuleRow;
  c: RuleCounts | undefined;
  canManage: boolean;
  onOpen: () => void;
}) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium leading-snug">{r.title}</span>
          {!r.active && <span className="text-xs text-muted-foreground">Off</span>}
        </span>
        {!canManage && r.description && (
          <span className="mt-0.5 block text-xs text-muted-foreground">{r.description}</span>
        )}
        <span className="mt-0.5 block text-xs text-muted-foreground">{r.audienceText}</span>
        <span className="block text-xs text-muted-foreground">{askedLine(r)}</span>
        {r.active && <CountsLine c={c} />}
      </span>
      {canManage && (
        <ChevronRight className="h-4 w-4 shrink-0 self-center text-muted-foreground" aria-hidden />
      )}
    </>
  );
  if (!canManage) return <div className="flex gap-3 px-3 py-3">{body}</div>;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-14 w-full gap-3 px-3 py-3 text-left hover:bg-muted/40"
      aria-label={`Change ${r.title}`}
    >
      {body}
    </button>
  );
}

function CountsLine({ c }: { c: RuleCounts | undefined }) {
  if (!c || c.applies === 0)
    return (
      <span className="mt-1 block text-xs text-muted-foreground">Not asked of anyone yet</span>
    );
  if (c.notLive) {
    return (
      <span
        className="mt-1 block text-xs text-muted-foreground"
        title={c.notLiveReason ?? undefined}
      >
        Not live yet{c.notLiveReason ? ` · ${c.notLiveReason.replace(/\.$/, "")}` : ""}
      </span>
    );
  }
  return (
    <span className="mt-1 flex flex-wrap gap-x-2 text-xs font-medium">
      <span className="text-success">{c.done} done</span>
      {c.needed > 0 && <span className="text-warning">{c.needed} needed</span>}
      {c.review > 0 && <span className="text-warning">{c.review} to review</span>}
    </span>
  );
}
