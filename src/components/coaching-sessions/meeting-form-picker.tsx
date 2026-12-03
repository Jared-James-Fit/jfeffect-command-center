/**
 * A compact form chooser for a meeting (booking a call, a suggestion's review,
 * the meeting's own forms card): None, the forms suggested for what the
 * meeting is for, or any form in the coach's library, searched in place.
 * Choosing never sends anything: the caller sends when the coach books or
 * taps Send. Forms are always optional.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { pickerList, type LibraryForm } from "@/lib/form-library";
import { useLibraryForms } from "@/lib/form-library.queries";
import { purposeOf, sendableFromMeeting } from "@/lib/coaching-sessions/meeting-forms";
import { suggestMeetingFormsFn } from "@/lib/coaching-sessions/forms.functions";

export const meetingFormSuggestionsKey = (clientId: string, purpose: string | null | undefined, sessionId?: string | null) =>
  ["meeting-form-suggestions", clientId, purposeOf(purpose), sessionId ?? null] as const;

/** What the meeting's forms read for a client and purpose (shared with the forms card). */
export function useMeetingFormSuggestions(clientId: string | null | undefined, purpose: string | null | undefined, sessionId?: string | null, enabled = true) {
  const suggest = useServerFn(suggestMeetingFormsFn);
  return useQuery({
    queryKey: meetingFormSuggestionsKey(clientId ?? "", purpose, sessionId),
    enabled: !!clientId && enabled,
    staleTime: 60_000,
    queryFn: () => suggest({ data: { clientId: clientId!, purpose: purpose ?? null, sessionId: sessionId ?? null } }),
  });
}

const chip = (on: boolean) =>
  cn(
    "inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border px-3.5 text-[13.5px] transition-colors",
    on ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground hover:bg-muted",
  );

export function MeetingFormPicker({
  clientId,
  purpose,
  value,
  onChange,
  disabled = false,
  className,
}: {
  clientId: string | null | undefined;
  purpose?: string | null;
  value: string | null;
  onChange: (formId: string | null) => void;
  disabled?: boolean;
  className?: string;
}) {
  const suggestions = useMeetingFormSuggestions(clientId, purpose);
  const sendable = (suggestions.data?.suggestions ?? []).filter((s) => s.action === "send" && s.formId);
  const hasApp = suggestions.data?.hasApp ?? true;
  const [other, setOther] = useState(false);
  const [query, setQuery] = useState("");
  const library = useLibraryForms(other || (!!value && !sendable.some((s) => s.formId === value)));
  const forms = useMemo(
    () =>
      pickerList((library.data ?? []) as LibraryForm[], { tab: "all", query, favorites: new Set(), recent: [] }).filter((f) =>
        sendableFromMeeting(f as any),
      ),
    [library.data, query],
  );
  const chosen =
    sendable.find((s) => s.formId === value) ??
    (value ? { formId: value, title: library.data?.find((f) => f.id === value)?.title ?? "Form", reason: null as string | null } : null);
  const off = disabled || !hasApp;

  return (
    <div className={cn("space-y-2", className)} data-meeting-form-picker>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Form before the meeting">
        <button type="button" role="radio" aria-checked={!value} disabled={off} className={chip(!value)} onClick={() => onChange(null)}>
          None
        </button>
        {sendable.map((s) => (
          <button
            key={s.formId!}
            type="button"
            role="radio"
            aria-checked={value === s.formId}
            disabled={off}
            className={chip(value === s.formId)}
            onClick={() => {
              setOther(false);
              onChange(s.formId);
            }}
            data-suggested-form={s.formId}
          >
            {value === s.formId ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
            <span className="truncate">{s.title}</span>
          </button>
        ))}
        {chosen && !sendable.some((s) => s.formId === chosen.formId) ? (
          <button type="button" role="radio" aria-checked disabled={off} className={chip(true)} onClick={() => setOther(true)}>
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{chosen.title}</span>
          </button>
        ) : null}
        <button type="button" disabled={off} className={chip(false)} onClick={() => setOther((v) => !v)} aria-expanded={other}>
          Another form
        </button>
      </div>
      {!hasApp ? (
        <p className="text-[12.5px] text-muted-foreground">They don't have the app yet, so a form can't be sent.</p>
      ) : chosen?.reason ? (
        <p className="text-[12.5px] text-muted-foreground">{chosen.reason}.</p>
      ) : null}
      {other && !off ? (
        <div className="rounded-xl border border-border">
          <div className="relative border-b border-border p-2">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search your forms"
              className="h-10 pl-9"
              aria-label="Search your forms"
            />
          </div>
          <div className="max-h-60 overflow-y-auto overscroll-contain py-1">
            {library.isLoading ? (
              <p className="px-3 py-2 text-[13px] text-muted-foreground">Loading your forms…</p>
            ) : library.isError ? (
              <p className="px-3 py-2 text-[13px] text-muted-foreground">Couldn't load your forms. Try again in a moment.</p>
            ) : forms.length === 0 ? (
              <p className="px-3 py-2 text-[13px] text-muted-foreground">{query ? "No form matches that." : "No forms in your library yet."}</p>
            ) : (
              forms.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={cn(
                    "flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-muted",
                    value === f.id && "font-medium",
                  )}
                  onClick={() => {
                    onChange(f.id);
                    setOther(false);
                    setQuery("");
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{f.title}</span>
                  {f.category ? <span className="shrink-0 text-[12px] text-muted-foreground">{f.category}</span> : null}
                  {value === f.id ? <Check className="h-4 w-4 shrink-0" /> : null}
                </button>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
