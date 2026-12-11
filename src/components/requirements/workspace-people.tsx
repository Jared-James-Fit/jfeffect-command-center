/**
 * Forms → Agreements → People: everyone the caller may see, with what they
 * still have to accept or complete. One row a person that opens in place to
 * their list (PersonRequirements), where the owner reminds, asks with a due
 * date, exempts or opens the record. The server decides who's on it: the
 * admin everyone, a coach their own clients, the view-only login clients only.
 */
import { useMemo, useState } from "react";
import { ChevronDown, Search, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/loading";
import { ClientNameLink } from "@/components/clients/client-name-link";
import { PersonRequirements, statusWord } from "@/components/requirements/requirement-ui";
import { Chip } from "@/components/requirements/workspace-chips";
import { useOpenClientProfile } from "@/lib/open-client-profile";
import { cn } from "@/lib/utils";
import type { listRequirementPeople } from "@/lib/requirements.functions";
import type { PersonRow } from "@/lib/requirements/views";

export type RequirementPeopleData = Awaited<ReturnType<typeof listRequirementPeople>>;

/** How many things a person still has, split the way the row says them. */
export function personCounts(p: Pick<PersonRow, "items">): {
  needed: number;
  late: number;
  review: number;
} {
  let needed = 0;
  let late = 0;
  let review = 0;
  for (const r of p.items) {
    if (!r.live) continue;
    if (r.status === "outstanding") {
      needed++;
      if (statusWord(r).tone === "late") late++;
    } else if (r.status === "awaiting_review") review++;
  }
  return { needed, late, review };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "4 people need something · 6 needed · 1 to review", or that everyone's up to date. */
export function peopleSummaryLine(s: RequirementPeopleData["summary"]): string {
  if (!s.people) return "Everyone's up to date";
  const parts = [`${plural(s.people, "person needs", "people need")} something`];
  if (s.open) parts.push(`${s.open} needed`);
  if (s.review) parts.push(`${s.review} to review`);
  return parts.join(" · ");
}

const ROLE_WORD: Record<string, string> = {
  admin: "Admin",
  coach: "Coach",
  finance: "Finance",
  media_manager: "Media",
  specialist: "Specialist",
};

function kindLine(p: PersonRow): string {
  if (p.kind === "client") return "Client";
  const roles = p.roles.map((r) => ROLE_WORD[r]).filter(Boolean);
  return roles.length ? `Team · ${roles.join(", ")}` : "Team";
}

const PAGE = 50;

export function RequirementPeopleView({
  data,
  isAdmin,
  onChanged,
}: {
  data: RequirementPeopleData;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const [filter, setFilter] = useState<"needs" | "all">("needs");
  const [kind, setKind] = useState<"all" | "client" | "team">("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [shown, setShown] = useState(PAGE);
  const openProfile = useOpenClientProfile();
  const hasTeam = isAdmin && data.people.some((p) => p.kind === "team");

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return data.people.filter((p) => {
      if (filter === "needs" && p.open === 0) return false;
      if (kind !== "all" && p.kind !== kind) return false;
      if (term && !p.name.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [data.people, filter, kind, q]);

  const toggle = (userId: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });

  const narrowed = !!q.trim() || kind !== "all";

  return (
    <div className="space-y-3" data-requirement-people>
      <p className="text-sm text-muted-foreground" data-requirement-summary>
        {peopleSummaryLine(data.summary)}
      </p>

      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setShown(PAGE);
          }}
          placeholder="Search by name"
          aria-label="Search people by name"
          className="h-10 pl-9"
        />
      </div>

      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-0.5">
        <Chip
          on={filter === "needs"}
          onClick={() => {
            setFilter("needs");
            setShown(PAGE);
          }}
        >
          Needs action
        </Chip>
        <Chip
          on={filter === "all"}
          onClick={() => {
            setFilter("all");
            setShown(PAGE);
          }}
        >
          All
        </Chip>
        {hasTeam && (
          <>
            <span className="mx-1 w-px shrink-0 self-stretch bg-border" aria-hidden />
            <Chip
              on={kind === "client"}
              onClick={() => {
                setKind((k) => (k === "client" ? "all" : "client"));
                setShown(PAGE);
              }}
            >
              Clients
            </Chip>
            <Chip
              on={kind === "team"}
              onClick={() => {
                setKind((k) => (k === "team" ? "all" : "team"));
                setShown(PAGE);
              }}
            >
              Team
            </Chip>
          </>
        )}
      </div>

      {rows.length === 0 ? (
        data.people.length === 0 ? (
          <EmptyState
            title="Nobody has anything to accept yet"
            detail="Once a requirement applies to someone, they show up here."
          />
        ) : filter === "needs" && !narrowed ? (
          <EmptyState
            title="Nobody needs anything right now"
            detail="Everyone has what they need on file."
            action={
              <Button variant="outline" size="sm" className="h-10" onClick={() => setFilter("all")}>
                Show everyone
              </Button>
            }
          />
        ) : (
          <EmptyState
            title="No one matches"
            action={
              <Button
                variant="outline"
                size="sm"
                className="h-10"
                onClick={() => {
                  setQ("");
                  setKind("all");
                }}
              >
                Clear search
              </Button>
            }
          />
        )
      ) : (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
          {rows.slice(0, shown).map((p) => {
            const expanded = open.has(p.userId);
            const c = personCounts(p);
            const firstName = p.name.split(" ")[0] || p.name;
            return (
              <li key={p.userId} data-requirement-person={p.userId}>
                <div className="flex items-center gap-1 pl-3 pr-1.5">
                  <button
                    type="button"
                    onClick={() => toggle(p.userId)}
                    aria-expanded={expanded}
                    className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 text-left"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{p.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {kindLine(p)}
                      </span>
                    </span>
                    <OpenCount {...c} />
                    <ChevronDown
                      className={cn(
                        "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                        expanded && "rotate-180",
                      )}
                      aria-hidden
                    />
                  </button>
                  {p.clientId && (
                    <ClientNameLink
                      clientId={p.clientId}
                      tab="agreements"
                      ariaLabel={`Open ${p.name}'s profile`}
                      title="Open profile"
                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <UserRound className="h-4 w-4" />
                    </ClientNameLink>
                  )}
                </div>
                {expanded && (
                  <div className="px-3 pb-3">
                    <PersonRequirements
                      person={{ userId: p.userId, clientId: p.clientId, name: p.name }}
                      items={p.items}
                      canManage={data.canManage}
                      onChanged={onChanged}
                      onOpenItem={
                        p.clientId
                          ? () => openProfile(p.clientId!, { tab: "agreements" })
                          : undefined
                      }
                      empty={
                        <p className="text-sm text-muted-foreground">
                          Nothing applies to {firstName} right now.
                        </p>
                      }
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {rows.length > shown && (
        <Button variant="outline" className="h-10 w-full" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, rows.length - shown)} more
        </Button>
      )}
    </div>
  );
}

/** How much one person still has, in a few words, with a colour only when it means something. */
function OpenCount({ needed, late, review }: { needed: number; late: number; review: number }) {
  if (!needed && !review)
    return <span className="shrink-0 text-xs font-medium text-success">Up to date</span>;
  return (
    <span className="flex shrink-0 flex-col items-end text-xs font-medium leading-tight sm:flex-row sm:gap-2">
      {late > 0 && <span className="text-destructive">{late} overdue</span>}
      {needed - late > 0 && <span className="text-warning">{needed - late} needed</span>}
      {review > 0 && <span className="text-warning">{review} to review</span>}
    </span>
  );
}
