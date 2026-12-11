import { RotateCw, X } from "lucide-react";

export function FailedMessageActions({ error, onRetry, onDiscard }: {
  error?: string;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  return (
    <div role="status" className="mt-1 flex max-w-72 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-destructive">
      <span>{error ?? "The message wasn’t delivered."}</span>
      <button type="button" onClick={onRetry} className="inline-flex min-h-7 items-center gap-1 font-semibold underline">
        <RotateCw className="h-3 w-3" /> Retry
      </button>
      <button type="button" onClick={onDiscard} aria-label="Discard failed message" className="inline-flex h-7 w-7 items-center justify-center">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
