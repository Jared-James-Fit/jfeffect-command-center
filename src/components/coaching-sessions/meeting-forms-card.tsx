/**
 * A meeting's forms (coach only; docs/COACHING_SESSIONS.md "Calls & Meetings"):
 * each linked form with where it stands (Not started · In progress ·
 * Submitted · Reviewed, read from that send, never the shared assignment), a
 * "New answers" mark until the coach opens them, the answers folded inline,
 * and Send / Link answers on file / Remind / Remove. Forms suggested for what
 * the meeting is for sit under them. Forms are always optional: nothing here
 * blocks booking or the meeting, and no answer is ever shared from here.
 */
import { Suspense, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Bell, ChevronDown, ExternalLink, FileText, Link2, MoreHorizontal, Plus, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CardSkeleton, ErrorState } from "@/components/loading";
import { useKeyedSingleFlight, useSingleFlight } from "@/hooks/use-load-phase";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { cn } from "@/lib/utils";
import { LINK_STATUS_WORDS, MEETING_PURPOSES, purposeOf, type LinkStatus } from "@/lib/coaching-sessions/meeting-forms";
import {
  getMeetingFormsFn,
  getPriorAnswersFn,
  linkMeetingFormFn,
  linkPriorAnswerFn,
  markMeetingFormsSeenFn,
  remindMeetingFormFn,
  restoreMeetingFormFn,
  setMeetingFormOptionsFn,
  unlinkMeetingFormFn,
} from "@/lib/coaching-sessions/forms.functions";
import type { MeetingFormLink, MeetingFormSuggestion } from "@/lib/coaching-sessions/forms.ops.server";
import { meetingsKey, sessionKey } from "./keys";
import { MeetingFormPicker, meetingFormSuggestionsKey, useMeetingFormSuggestions } from "./meeting-form-picker";

const FormResponsesSheet = lazyWithRetry(() => import("@/components/forms/form-responses").then((m) => ({ default: m.FormResponsesSheet })));

export const meetingFormsKey = (sessionId: string) => ["meeting-forms", sessionId] as const;

const day = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : null;

const TONE: Record<LinkStatus, string> = {
  not_started: "bg-secondary text-foreground",
  partial: "bg-warning/15 text-warning",
  submitted: "bg-success/10 text-success",
  reviewed: "bg-success/10 text-success",
  cancelled: "bg-secondary text-muted-foreground",
};

function StatusChip({ status }: { status: LinkStatus }) {
  return (
    <span className={cn("shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium", TONE[status])} data-form-status={status}>
      {LINK_STATUS_WORDS[status]}
    </span>
  );
}

type FormsData = Awaited<ReturnType<typeof getMeetingFormsFn>>;

export function MeetingFormsCard({ sessionId, clientId, purpose }: { sessionId: string; clientId: string; purpose?: string | null }) {
  const qc = useQueryClient();
  const get = useServerFn(getMeetingFormsFn);
  const q = useQuery({
    queryKey: meetingFormsKey(sessionId),
    queryFn: () => get({ data: { sessionId } }),
    staleTime: 20_000,
    refetchOnWindowFocus: true,
  });
  const data = q.data as FormsData | undefined;
  const open = data?.open ?? false;
  const suggestions = useMeetingFormSuggestions(clientId, purpose ?? data?.purpose ?? null, sessionId, open);
  const [adding, setAdding] = useState<null | "send" | "link">(null);

  const refresh = () => {
    // this meeting's own reads (its forms, the meeting, its deck: any key naming it), the client's meetings, the workspace
    void qc.invalidateQueries({ predicate: (query) => query.queryKey.includes(sessionId) });
    void qc.invalidateQueries({ queryKey: sessionKey(sessionId) });
    void qc.invalidateQueries({ queryKey: meetingsKey(clientId) });
    void qc.invalidateQueries({ queryKey: ["meetings-workspace"] });
    void qc.invalidateQueries({ queryKey: ["meeting-form-suggestions", clientId] });
  };

  const links = data?.links ?? [];
  const newCount = data?.updatesAvailable ?? 0;
  const summary = links.length
    ? `${links.length} linked${links.filter((l) => l.status === "submitted" || l.status === "reviewed").length ? ` · ${links.filter((l) => l.status === "submitted" || l.status === "reviewed").length} answered` : ""}`
    : "Optional";
  const offered = (suggestions.data?.suggestions ?? []).filter((s) => !s.linked);

  return (
    <section className="rounded-xl border border-border" data-meeting-forms>
      <div className="flex items-center gap-2 px-3 py-2.5">
        <span className="text-[14px] font-medium">Forms</span>
        <span className="truncate text-[13px] text-muted-foreground">{summary}</span>
        {newCount ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-warning" data-new-answers>
            <span className="h-2 w-2 rounded-full bg-warning" aria-hidden />
            New answers
          </span>
        ) : null}
        {open ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" className="ml-auto h-10" data-add-meeting-form>
                <Plus className="mr-1 h-4 w-4" /> Add
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setAdding("send")} disabled={data ? !data.hasApp : false}>
                <Send className="mr-2 h-4 w-4" /> Send a form
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAdding("link")}>
                <Link2 className="mr-2 h-4 w-4" /> Link answers on file
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <div className="border-t border-border px-3 py-2.5">
        {q.isLoading ? (
          <CardSkeleton lines={2} />
        ) : q.isError && !data ? (
          <ErrorState error={q.error} what="this meeting's forms" onRetry={() => q.refetch()} retrying={q.isFetching} size="inline" />
        ) : (
          <div className="space-y-2">
            {open && data && !data.hasApp ? (
              <p className="text-[12.5px] text-muted-foreground">
                They don't have the app yet, so a form can't be sent. You can still link answers on file.
              </p>
            ) : null}
            {links.length ? (
              <ul className="divide-y divide-border">
                {links.map((l) => (
                  <FormLinkRow key={l.id} link={l} sessionId={sessionId} clientId={clientId} hasApp={!!data?.hasApp} open={open} onChange={refresh} />
                ))}
              </ul>
            ) : (
              <p className="text-[13.5px] text-muted-foreground">
                No forms linked. Forms are optional: send one when their answers would help the call.
              </p>
            )}
            {open && offered.length ? (
              <SuggestedForms
                sessionId={sessionId}
                purpose={purpose ?? data?.purpose ?? null}
                items={offered}
                hasApp={!!data?.hasApp}
                onChange={refresh}
              />
            ) : null}
          </div>
        )}
      </div>
      <AddFormSheet
        mode={adding}
        onClose={() => setAdding(null)}
        sessionId={sessionId}
        clientId={clientId}
        purpose={purpose ?? data?.purpose ?? null}
        firstName={data?.firstName ?? null}
        onChange={refresh}
      />
    </section>
  );
}

function FormLinkRow({
  link,
  sessionId,
  clientId,
  hasApp,
  open,
  onChange,
}: {
  link: MeetingFormLink;
  sessionId: string;
  clientId: string;
  hasApp: boolean;
  open: boolean;
  onChange: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [responses, setResponses] = useState(false);
  const seen = useServerFn(markMeetingFormsSeenFn);
  const remind = useServerFn(remindMeetingFormFn);
  const unlink = useServerFn(unlinkMeetingFormFn);
  const restore = useServerFn(restoreMeetingFormFn);
  const setOptions = useServerFn(setMeetingFormOptionsFn);
  const busy = useKeyedSingleFlight();
  const answered = link.status === "submitted" || link.status === "reviewed";
  const canRemind = open && hasApp && link.kind === "sent" && link.source === "native" && (link.status === "not_started" || link.status === "partial");

  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && link.updatesAvailable)
      void seen({ data: { sessionId, linkId: link.id } }).then(onChange, () => {});
  };

  const run = (key: string, fn: () => Promise<unknown>) =>
    busy.run(key, async () => {
      try {
        await fn();
      } catch (e: any) {
        toast.error(e?.message ?? "That didn't work");
      }
    });

  const when =
    link.kind === "prior"
      ? `Answered ${day(link.submittedAt) ?? "earlier"}`
      : answered
        ? `Answered ${day(link.submittedAt) ?? ""}`.trim()
        : link.sentAt
          ? `Sent ${day(link.sentAt)}${link.lastRemindedAt ? ` · reminded ${day(link.lastRemindedAt)}` : ""}`
          : null;

  return (
    <li className="py-2" data-meeting-form-link={link.id}>
      <div className="flex items-center gap-2">
        <button type="button" onClick={toggle} className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={expanded}>
          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-[14px] font-medium">{link.title}</span>
              {link.updatesAvailable ? <span className="h-2 w-2 shrink-0 rounded-full bg-warning" aria-label="New answers" /> : null}
              {link.required ? <span className="shrink-0 text-[12px] text-muted-foreground">Required</span> : null}
            </span>
            {when ? <span className="block truncate text-[12.5px] text-muted-foreground">{when}</span> : null}
          </span>
          <StatusChip status={link.status} />
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", !expanded && "-rotate-90")} />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label={`More for ${link.title}`}>
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canRemind ? (
              <DropdownMenuItem
                disabled={busy.isBusy("remind")}
                onSelect={() =>
                  void run("remind", async () => {
                    const r = await remind({ data: { linkId: link.id } });
                    if (r.sent) toast.success("Reminder sent");
                    else if (r.reason === "today") toast.message("Already reminded today");
                    else if (r.reason === "answered") toast.message("They've answered it");
                    else toast.message("Reminder held until their quiet hours end");
                    onChange();
                  })
                }
              >
                <Bell className="mr-2 h-4 w-4" /> Remind them
              </DropdownMenuItem>
            ) : null}
            {link.formId && link.source === "native" ? (
              <DropdownMenuItem onSelect={() => setResponses(true)}>
                <ExternalLink className="mr-2 h-4 w-4" /> All responses
              </DropdownMenuItem>
            ) : null}
            {open && link.kind === "sent" ? (
              <>
                <DropdownMenuItem
                  onSelect={() =>
                    void run("required", async () => {
                      await setOptions({ data: { linkId: link.id, required: !link.required } });
                      onChange();
                    })
                  }
                >
                  {link.required ? "Make it optional" : "Mark as required"}
                </DropdownMenuItem>
                {link.source === "native" ? (
                  <DropdownMenuItem
                    onSelect={() =>
                      void run("reminders", async () => {
                        await setOptions({ data: { linkId: link.id, reminders: !link.remindersEnabled } });
                        onChange();
                      })
                    }
                  >
                    {link.remindersEnabled ? "Turn off its reminder" : "Turn on its reminder"}
                  </DropdownMenuItem>
                ) : null}
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() =>
                void run("remove", async () => {
                  await unlink({ data: { linkId: link.id } });
                  onChange();
                  toast.success("Removed from this meeting", {
                    action: {
                      label: "Undo",
                      onClick: () => void restore({ data: { linkId: link.id } }).then(onChange, (e: any) => toast.error(e?.message ?? "Couldn't undo")),
                    },
                  });
                })
              }
            >
              <X className="mr-2 h-4 w-4" /> Remove from meeting
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {expanded ? (
        <div className="mt-1.5 space-y-2 pl-6" data-meeting-form-answers>
          {link.answers.length ? (
            <dl className="space-y-1.5">
              {link.answers.map((a) => (
                <div key={a.id}>
                  <dt className="text-[12px] text-muted-foreground">{a.label}</dt>
                  <dd className="whitespace-pre-wrap break-words text-[14px] leading-snug">{a.value}</dd>
                </div>
              ))}
            </dl>
          ) : answered ? (
            <p className="text-[13px] text-muted-foreground">They sent it with nothing filled in.</p>
          ) : link.status === "partial" ? (
            <p className="text-[13px] text-muted-foreground">They've started it. Their answers show here once they send it.</p>
          ) : (
            <p className="text-[13px] text-muted-foreground">Not started yet. The meeting doesn't depend on it.</p>
          )}
          {link.unanswered.length ? (
            <div>
              <p className="text-[12px] text-muted-foreground">{answered ? "Left blank" : "Still to answer"}</p>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-[13.5px]">
                {link.unanswered.map((u) => (
                  <li key={u}>{u}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {link.note ? <p className="text-[12.5px] text-muted-foreground">Your note: {link.note}</p> : null}
          <p className="text-[12px] text-muted-foreground">Only you see these answers. Nothing here goes on the shared screen unless you add it.</p>
        </div>
      ) : null}
      {responses && link.formId ? (
        <Suspense fallback={null}>
          <FormResponsesSheet
            open={responses}
            onOpenChange={setResponses}
            formId={link.formId}
            title={link.title}
            submissionId={link.submissionId}
            clientId={clientId}
            initialView="individual"
          />
        </Suspense>
      ) : null}
    </li>
  );
}

function SuggestedForms({
  sessionId,
  purpose,
  items,
  hasApp,
  onChange,
}: {
  sessionId: string;
  purpose: string | null;
  items: MeetingFormSuggestion[];
  hasApp: boolean;
  onChange: () => void;
}) {
  const linkForm = useServerFn(linkMeetingFormFn);
  const linkPrior = useServerFn(linkPriorAnswerFn);
  const busy = useKeyedSingleFlight();
  const label = MEETING_PURPOSES.find((p) => p.key === purposeOf(purpose))?.label ?? "this meeting";
  const go = (s: MeetingFormSuggestion) =>
    busy.run(s.formId ?? s.checkinId ?? "x", async () => {
      try {
        if (s.action === "link") {
          await linkPrior({ data: { sessionId, submissionId: s.submissionId ?? null, checkinId: s.checkinId ?? null } });
          toast.success("Linked to this meeting");
        } else {
          const r = await linkForm({ data: { sessionId, formId: s.formId!, send: true } });
          toast.success(r.already ? "Already linked" : "Sent in their chat");
        }
        onChange();
      } catch (e: any) {
        toast.error(e?.message ?? "That didn't work");
      }
    });
  return (
    <div className="rounded-lg bg-muted/50 p-2.5" data-meeting-form-suggestions>
      <p className="text-[12px] text-muted-foreground">Suggested for {label.toLowerCase() === "general" ? "this meeting" : `a ${label.toLowerCase()}`}</p>
      <ul className="mt-1 space-y-1">
        {items.map((s) => {
          const key = s.formId ?? s.checkinId ?? "x";
          const cantSend = s.action === "send" && !hasApp;
          return (
            <li key={key} className="flex items-center gap-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{s.title}</span>
                <span className="block truncate text-[12px] text-muted-foreground">{s.reason}</span>
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-10 shrink-0"
                disabled={cantSend || (s.action === "link" && !s.submissionId && !s.checkinId)}
                loading={busy.isBusy(key)}
                onClick={() => void go(s)}
                data-suggestion-action={s.action}
              >
                {s.action === "link" ? "Link answers" : "Send"}
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function AddFormSheet({
  mode,
  onClose,
  sessionId,
  clientId,
  purpose,
  firstName,
  onChange,
}: {
  mode: null | "send" | "link";
  onClose: () => void;
  sessionId: string;
  clientId: string;
  purpose: string | null;
  firstName: string | null;
  onChange: () => void;
}) {
  const qc = useQueryClient();
  const linkForm = useServerFn(linkMeetingFormFn);
  const [formId, setFormId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [required, setRequired] = useState(false);
  const send = useSingleFlight(async () => {
    if (!formId) return;
    try {
      const r = await linkForm({ data: { sessionId, formId, send: true, note: note.trim() || null, required } });
      toast.success(r.already ? "Already linked to this meeting" : "Sent in their chat");
      onChange();
      void qc.invalidateQueries({ queryKey: meetingFormSuggestionsKey(clientId, purpose, sessionId) });
      setFormId(null);
      setNote("");
      setRequired(false);
      onClose();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't send it");
    }
  });
  return (
    <Sheet open={!!mode} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="bottom" swipeToClose className="max-h-[88dvh] overflow-y-auto sm:mx-auto sm:max-w-[560px] sm:rounded-t-2xl">
        <SheetHeader className="text-left">
          <SheetTitle>{mode === "link" ? "Link answers on file" : "Send a form"}</SheetTitle>
          <SheetDescription>
            {mode === "link"
              ? "Their earlier answers or a weekly check-in, read with this meeting. Nothing is sent to them."
              : `It goes to ${firstName ?? "them"} as a card in their chat. Their answers show here when they send it.`}
          </SheetDescription>
        </SheetHeader>
        {mode === "send" ? (
          <div className="mt-4 space-y-4">
            <MeetingFormPicker clientId={clientId} purpose={purpose} value={formId} onChange={setFormId} />
            <div className="space-y-1.5">
              <label htmlFor="meeting-form-note" className="text-[13px] font-medium">
                Message with it (optional)
              </label>
              <Textarea
                id="meeting-form-note"
                value={note}
                onChange={(e) => setNote(e.target.value.slice(0, 600))}
                rows={2}
                placeholder="A line about why you're asking"
              />
            </div>
            <label className="flex min-h-10 items-center justify-between gap-3">
              <span>
                <span className="block text-[14px]">Required</span>
                <span className="block text-[12.5px] text-muted-foreground">Forms are optional unless you tick this. Nothing waits on it.</span>
              </span>
              <Switch checked={required} onCheckedChange={setRequired} aria-label="Required" />
            </label>
            <Button className="h-11 w-full" disabled={!formId} loading={send.pending} onClick={() => void send.run()} data-send-meeting-form>
              <Send className="mr-1.5 h-4 w-4" /> Send
            </Button>
          </div>
        ) : mode === "link" ? (
          <PriorAnswers sessionId={sessionId} onLinked={() => (onChange(), onClose())} />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function PriorAnswers({ sessionId, onLinked }: { sessionId: string; onLinked: () => void }) {
  const get = useServerFn(getPriorAnswersFn);
  const linkPrior = useServerFn(linkPriorAnswerFn);
  const busy = useKeyedSingleFlight();
  const q = useQuery({ queryKey: ["meeting-prior-answers", sessionId], queryFn: () => get({ data: { sessionId } }), staleTime: 30_000 });
  if (q.isLoading) return <CardSkeleton lines={3} className="mt-4" />;
  if (q.isError) return <ErrorState error={q.error} what="their answers" onRetry={() => q.refetch()} retrying={q.isFetching} size="inline" className="mt-4" />;
  const items = q.data?.items ?? [];
  if (!items.length) return <p className="mt-4 text-[13.5px] text-muted-foreground">Nothing on file from the last year yet.</p>;
  return (
    <ul className="mt-4 divide-y divide-border" data-prior-answers>
      {items.map((it) => (
        <li key={`${it.source}:${it.id}`} className="flex items-center gap-2 py-2">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-medium">{it.title}</span>
            <span className="block text-[12.5px] text-muted-foreground">Sent {day(it.submittedAt)}</span>
          </span>
          {it.linked ? (
            <span className="text-[12.5px] text-muted-foreground">Linked</span>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="h-10"
              loading={busy.isBusy(it.id)}
              onClick={() =>
                void busy.run(it.id, async () => {
                  try {
                    await linkPrior({ data: it.source === "checkin" ? { sessionId, checkinId: it.id } : { sessionId, submissionId: it.id } });
                    toast.success("Linked to this meeting");
                    onLinked();
                  } catch (e: any) {
                    toast.error(e?.message ?? "Couldn't link it");
                  }
                })
              }
            >
              Link
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
