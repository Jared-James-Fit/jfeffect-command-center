import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createBusinessFn, listBusinessesFn } from "@/lib/coach-shell/businesses-admin.functions";

/** Team → Businesses (platform admin): coaching businesses and their owners. */
export function BusinessesAdminPage() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["admin-businesses"], queryFn: () => listBusinessesFn() });
  const [name, setName] = useState(""); const [owner, setOwner] = useState(""); const [email, setEmail] = useState(""); const [link, setLink] = useState("");
  const create = useMutation({
    mutationFn: () => createBusinessFn({ data: { name, ownerName: owner, ownerEmail: email, redirectTo: `${window.location.origin}/setup` } }),
    onSuccess: (r) => { setLink(r.url); setName(""); setOwner(""); setEmail(""); qc.invalidateQueries({ queryKey: ["admin-businesses"] }); toast.success("Business created"); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className="space-y-4 p-4">
      <Card className="space-y-2 p-4">
        <h3 className="text-[16px] font-semibold">New business</h3>
        <Input placeholder="Business name" value={name} onChange={(e) => setName(e.target.value)} />
        <Input placeholder="Owner's full name" value={owner} onChange={(e) => setOwner(e.target.value)} />
        <Input placeholder="Owner's email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Button loading={create.isPending} disabled={name.trim().length < 2 || owner.trim().length < 2 || !email.includes("@")} onClick={() => create.mutate()}>Create business</Button>
        {link && <div className="space-y-1"><p className="text-[12px] text-muted-foreground">Send the owner this one-time setup link:</p><Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} /></div>}
      </Card>
      <Card className="space-y-2 p-4">
        <h3 className="text-[16px] font-semibold">Businesses</h3>
        {(list.data ?? []).length === 0 && <p className="text-[13px] text-muted-foreground">None yet.</p>}
        {(list.data ?? []).map((o: any) => (
          <div key={o.id} className="flex items-center justify-between border-t pt-2 first:border-0 first:pt-0">
            <div><p className="text-[14px] font-medium">{o.name}{o.is_test ? " · test" : ""}</p><p className="text-[12px] text-muted-foreground">{o.coaches} coaches · {o.clients} clients</p></div>
            <span className="text-[12px] text-muted-foreground">{o.status}</span>
          </div>
        ))}
      </Card>
    </div>
  );
}
