import { Link2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formConnectionLabel, type FormConnections } from "@/lib/form-connections";

export function FormConnectionIndicator({ info, location }: { info: FormConnections; location?: string }) {
  const lead = info.connections[0];
  const additional = info.connections.length - 1;
  const description = lead?.purpose ?? (info.status === "standalone"
    ? "Responses are stored in Coaching Forms. This form has no dedicated downstream integration."
    : "A dedicated integration could not be verified from the records available.");
  return <Popover>
    <PopoverTrigger asChild>
      <button type="button" className="inline-flex max-w-full items-center gap-1 py-1 text-left text-xs text-muted-foreground hover:text-foreground"
        aria-label="Form connection details" data-form-connection={info.status}>
        <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden /><span className="truncate">{formConnectionLabel(info)}</span>
        {additional > 0 ? <span className="shrink-0">+{additional}</span> : null}
      </button>
    </PopoverTrigger>
    <PopoverContent align="start" className="max-h-[min(70dvh,26rem)] w-[min(20rem,calc(100vw-2rem))] space-y-2 overflow-auto p-3 text-sm">
      <div>
        <p className="font-semibold">{formConnectionLabel(info)}</p>
        <p className="text-muted-foreground">{description}</p>
      </div>
      <details className="border-t pt-2 text-xs">
        <summary className="cursor-pointer font-medium">Connection details</summary>
        <dl className="mt-2 grid gap-2">
          {info.connections.length ? <div><dt className="font-semibold">Connected to</dt><dd>{info.connections.map(c => c.label).join(" · ")}</dd></div> : null}
          {info.provider ? <div><dt className="font-semibold">Provider</dt><dd>{info.provider}</dd></div> : null}
          {info.reads.length ? <div><dt className="font-semibold">Reads from</dt><dd>{info.reads.join(" · ")}</dd></div> : null}
          {info.connections.some(c => c.updates) ? <div><dt className="font-semibold">Updates</dt><dd>{info.connections.flatMap(c => c.updates ?? []).join(" ")}</dd></div> : null}
          {info.connections.some(c => c.triggers) ? <div><dt className="font-semibold">Triggers</dt><dd>{info.connections.flatMap(c => c.triggers ?? []).join(" ")}</dd></div> : null}
          <div><dt className="font-semibold">Delivery</dt><dd>{info.delivery}</dd></div>
          <div><dt className="font-semibold">Review</dt><dd>{info.review}</dd></div>
          {info.protect ? <div><dt className="font-semibold">Editing</dt><dd>Preserve the question mappings and form identity used by the linked workflow.</dd></div> : null}
          {[...new Set([location, ...info.connections.map(c => c.location)].filter(Boolean))].map(path =>
            <div key={path}><a className="font-medium underline underline-offset-2" href={path}>Open {path === "/admin/meetings" ? "Meetings" : path?.includes("agreements") ? "Agreements" : "workspace"}</a></div>)}
        </dl>
      </details>
    </PopoverContent>
  </Popover>;
}
