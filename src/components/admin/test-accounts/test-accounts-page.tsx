/**
 * Team → Test accounts (platform admin): fully set-up accounts to test
 * anything with, operated through Operate as, kept apart from real members,
 * live billing and analytics. The "AI-created" mark lives only here.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { operateAsWithStepUp } from "@/components/pov/operate-as";
import {
  archiveTestAccountFn,
  convertVirtualAccountsFn,
  createTestAccountFn,
  createTestTeamFn,
  listTestAccountsFn,
} from "@/lib/test-accounts/test-accounts.functions";
import { KIND_LABEL, type TestKind } from "@/lib/test-accounts/test-accounts";

const KINDS: TestKind[] = ["client", "member", "coach", "team_owner"];
const select = "h-10 w-full rounded-lg border border-border bg-background px-2.5 text-[14px]";

export function TestAccountsPage() {
  const qc = useQueryClient();
  const list = useServerFn(listTestAccountsFn);
  const q = useQuery({ queryKey: ["test-accounts"], queryFn: () => list() });
  const refresh = () => qc.invalidateQueries({ queryKey: ["test-accounts"] });
  const convert = useServerFn(convertVirtualAccountsFn);
  const archive = useServerFn(archiveTestAccountFn);
  const convertM = useMutation({
    mutationFn: () => convert(),
    onSuccess: (r) => {
      toast.success(`${r.converted} accounts converted · their coach: ${r.coach}`);
      void refresh();
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't convert them"),
  });
  const archiveM = useMutation({
    mutationFn: (v: { userId: string; archive: boolean }) => archive({ data: v }),
    onSuccess: () => void refresh(),
    onError: (e: any) => toast.error(e?.message ?? "Couldn't change that"),
  });

  if (q.isLoading) return <Loader2 className="m-4 h-5 w-5 animate-spin" />;
  if (q.error) return <Card className="m-4 p-4 text-[13px] text-destructive">{(q.error as Error).message}</Card>;
  const data = q.data!;
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4" data-test-accounts>
      <p className="text-[13px] text-muted-foreground">
        Set-up accounts for testing every part of JF Effect. Use one with Operate as. They're hidden from real members, can't
        reach them, never use live billing and never count in analytics.
      </p>
      {data.unconvertedVirtual > 0 && (
        <Card className="space-y-2 p-4" data-convert-virtual>
          <p className="text-[16px] font-semibold">Convert the {data.unconvertedVirtual} AI-created accounts</p>
          <p className="text-[13px] text-muted-foreground">
            They become test accounts with their setup finished: half free members, half clients of a new test coach. Their
            automatic likes stay off for good.
          </p>
          <Button className="h-10" disabled={convertM.isPending} onClick={() => convertM.mutate()}>
            {convertM.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Convert them
          </Button>
        </Card>
      )}
      <CreateCard coaches={data.testCoaches} businesses={data.testBusinesses} onDone={refresh} />
      {KINDS.map((k) => {
        const rows = data.accounts.filter((a) => a.kind === k);
        if (!rows.length) return null;
        return (
          <Card key={k} className="divide-y divide-border p-0">
            <p className="px-4 py-3 text-[16px] font-semibold">{KIND_LABEL[k]}s</p>
            {rows.map((a) => (
              <div key={a.user_id} className="flex flex-wrap items-center gap-2 px-4 py-3" data-test-account={a.kind}>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-[14px] font-medium">
                    <span className={a.archived_at ? "text-muted-foreground line-through" : ""}>{a.name}</span>
                    {a.origin === "ai" && <span className="rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground">AI-created</span>}
                  </p>
                  <p className="truncate text-[12px] text-muted-foreground">
                    {[a.business, a.coach ? `Coach: ${a.coach}` : null, a.seeded_at ? "Set up" : "Not set up yet"].filter(Boolean).join(" · ")}
                  </p>
                </div>
                {!a.archived_at && (
                  <Button size="sm" variant="outline" className="h-9" onClick={() => void operateAsWithStepUp({ userId: a.user_id, name: a.name, kind: a.kind }, { returnTo: "/admin/test-accounts" })}>
                    Operate as
                  </Button>
                )}
                <Button size="sm" variant="ghost" className="h-9" disabled={archiveM.isPending} onClick={() => archiveM.mutate({ userId: a.user_id, archive: !a.archived_at })}>
                  {a.archived_at ? "Restore" : "Archive"}
                </Button>
              </div>
            ))}
          </Card>
        );
      })}
    </div>
  );
}

function CreateCard({ coaches, businesses, onDone }: { coaches: { id: string; name: string; orgId: string }[]; businesses: { id: string; name: string }[]; onDone: () => void }) {
  const create = useServerFn(createTestAccountFn);
  const team = useServerFn(createTestTeamFn);
  const [kind, setKind] = useState<TestKind | "team">("client");
  const [name, setName] = useState("");
  const [coachId, setCoachId] = useState("");
  const [businessId, setBusinessId] = useState("");
  const [teamCoaches, setTeamCoaches] = useState(2);
  const [teamClients, setTeamClients] = useState(4);
  const m = useMutation({
    mutationFn: async () => {
      if (kind === "team") return team({ data: { name: name.trim() || "Test team", coaches: teamCoaches, clients: teamClients } });
      return create({ data: { kind, name: name.trim() || undefined, coachId: coachId || undefined, businessId: businessId || undefined } });
    },
    onSuccess: () => {
      toast.success(kind === "team" ? "Test team created" : "Test account created");
      setName("");
      onDone();
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't create it"),
  });
  const needs = (kind === "client" && !coachId) || (kind === "coach" && !businessId);
  return (
    <Card className="space-y-3 p-4" data-test-account-create>
      <p className="text-[16px] font-semibold">Create</p>
      <select className={select} value={kind} onChange={(e) => setKind(e.target.value as any)} aria-label="Kind">
        {KINDS.map((k) => (
          <option key={k} value={k}>{KIND_LABEL[k]}</option>
        ))}
        <option value="team">A whole team (owner, coaches, clients)</option>
      </select>
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "team" ? "Business name" : "Name (optional: one is made up)"} className="h-10" />
      {kind === "client" && (
        <select className={select} value={coachId} onChange={(e) => setCoachId(e.target.value)} aria-label="Coach">
          <option value="">{coaches.length ? "Their test coach" : "Create a test coach or team first"}</option>
          {coaches.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      )}
      {kind === "coach" && (
        <select className={select} value={businessId} onChange={(e) => setBusinessId(e.target.value)} aria-label="Business">
          <option value="">{businesses.length ? "Their test business" : "Create a team owner first"}</option>
          {businesses.map((b) => (
            <option key={b.id} value={b.id}>{b.name}</option>
          ))}
        </select>
      )}
      {kind === "team" && (
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[13px] text-muted-foreground">
            Coaches besides the owner
            <Input type="number" min={0} max={5} value={teamCoaches} onChange={(e) => setTeamCoaches(Math.max(0, Math.min(5, Number(e.target.value) || 0)))} className="mt-1 h-10" />
          </label>
          <label className="text-[13px] text-muted-foreground">
            Clients
            <Input type="number" min={0} max={20} value={teamClients} onChange={(e) => setTeamClients(Math.max(0, Math.min(20, Number(e.target.value) || 0)))} className="mt-1 h-10" />
          </label>
        </div>
      )}
      <Button className="h-10" disabled={needs || m.isPending} onClick={() => m.mutate()}>
        {m.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Create
      </Button>
    </Card>
  );
}
