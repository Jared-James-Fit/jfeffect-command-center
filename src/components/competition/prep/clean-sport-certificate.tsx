import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useDocuments, useDocumentDownload } from "@/lib/documents/documents-queries";
import { confirmCleanSportFn } from "@/lib/competition/handling.functions";
import { CLEAN_SPORT_URL, isCleanSportProof } from "@/lib/competition/clean-sport";
import type { PrepRead } from "@/lib/competition/prep.server";

export function CleanSportCertificate({ competitionId, clientId, certificate, onClose, onSaved }: {
  competitionId: string;
  clientId: string;
  certificate: NonNullable<PrepRead["cleanSport"]>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [fileId, setFileId] = useState(certificate.fileId ?? "");
  const [completedOn, setCompletedOn] = useState(certificate.completedOn ?? "");
  const [validThrough, setValidThrough] = useState(certificate.validThrough ?? "");
  const documents = useDocuments({ scope: "client", clientId });
  const download = useDocumentDownload();
  const confirm = useServerFn(confirmCleanSportFn);
  const files = (documents.data ?? []).filter(file => file.linked_kind !== "competition_gameplan")
    .sort((left, right) => Number(isCleanSportProof(right.title)) - Number(isCleanSportProof(left.title)));
  const save = useMutation({
    mutationFn: () => confirm({ data: { competitionId, fileId, completedOn, validThrough } }),
    onSuccess: () => { onSaved(); onClose(); toast.success("Certificate confirmed"); },
    onError: error => toast.error(error.message),
  });
  return (
    <Sheet open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Clean Sport certificate</SheetTitle>
          <SheetDescription>{certificate.help}</SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-3 text-sm">
          <a href={CLEAN_SPORT_URL} target="_blank" rel="noreferrer" className="text-primary underline">CanPL course and requirements</a>
          <label className="block space-y-1">Certificate from athlete Files
            <select className="w-full rounded-md border border-input bg-background p-2" value={fileId} onChange={event => setFileId(event.target.value)}>
              <option value="">Choose a file</option>
              {files.map(file => <option value={file.id} key={file.id}>{file.title}</option>)}
            </select>
          </label>
          {fileId ? <Button type="button" variant="outline" size="sm" onClick={() => void download({ id: fileId })}>Open certificate</Button> : null}
          {documents.isLoading ? <p>Loading Files…</p> : null}
          {!files.length && !documents.isLoading ? <p>Add the certificate through Client Files, then choose it here.</p> : null}
          <label className="block space-y-1">Completed on
            <Input type="date" value={completedOn} onChange={event => setCompletedOn(event.target.value)} />
          </label>
          <label className="block space-y-1">Valid through under the event rules
            <Input type="date" min={completedOn || undefined} value={validThrough} onChange={event => setValidThrough(event.target.value)} />
          </label>
          <Button size="sm" loading={save.isPending} disabled={!fileId || !completedOn || !validThrough || validThrough < completedOn} onClick={() => save.mutate()}>
            Confirm certificate
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
