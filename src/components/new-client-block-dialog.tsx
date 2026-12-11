import { useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { createBlock } from "@/lib/pl-programs";
import { BLOCK_PHASE_OPTIONS } from "@/lib/pl-template-blocks";

export function NewBlockDialog({ open, onOpenChange, clientId, preps, onCreated }: any) {
  const [form, setForm] = useState({ name: "", weeks: 4, training_focus: "Accumulation", prep_id: "none" });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>New Block</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Name</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Volume / Positioning" /></div>
          <div className="grid grid-cols-2 gap-2">
            <div><Label>Weeks</Label><Input type="number" value={form.weeks} onChange={(e) => setForm({ ...form, weeks: parseInt(e.target.value) || 1 })} /></div>
            <div><Label>Focus</Label>
              <Select value={form.training_focus} onValueChange={(v) => setForm({ ...form, training_focus: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{BLOCK_PHASE_OPTIONS.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div><Label>Link to Prep (optional)</Label>
            <Select value={form.prep_id} onValueChange={(v) => setForm({ ...form, prep_id: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">— Standalone block —</SelectItem>
                {preps.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.title}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={async () => {
            if (!form.name) return toast.error("Name required");
            try {
              const created = await createBlock({
                client_id: clientId, name: form.name, weeks: form.weeks,
                training_focus: form.training_focus, prep_id: form.prep_id === "none" ? null : form.prep_id,
              });
              toast.success("Block created with seeded weeks");
              onOpenChange(false); onCreated(created.id);
            } catch (e: any) { toast.error(e.message); }
          }}>Create</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
