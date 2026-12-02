/**
 * The deck editor's inspector (Dec 2 2026): what's on the selected slide and
 * how it shows. Its layout, whether it's on the shared screen, its points
 * (each shown or only for the coach, its kind, its order), what's on it beside
 * the words (the client's own numbers, a form answer, a number, an image or a
 * video link, what was decided, open commitments), an update from the plan to
 * review, and Cleo's rewrite. Every change is one DeckOp through the editor.
 */
import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Check,
  ClipboardList,
  Copy,
  Eye,
  EyeOff,
  Film,
  Hash,
  Image as ImageIcon,
  ListChecks,
  MoveDown,
  MoveUp,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { CleoMark } from "@/components/summer/cleo-mark";
import {
  LAYOUT_WORDS,
  SLIDE_LAYOUTS,
  safeUrl,
  type BulletKind,
  type DeckBlock,
  type DeckOp,
  type DeckSlide,
  type DeckUpdate,
  type MeetingFormSummary,
  type SlideLayout,
} from "@/lib/coaching-sessions/deck";
import type { PresentationVisuals, VisualKind } from "@/lib/coaching-sessions/visuals";

export const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;

const SOURCE_WORDS: Record<string, string> = {
  record: "On file",
  athlete: "Their words",
  coach: "Yours",
  cleo: "Cleo",
  form: "Their answer",
  read: "Your read",
};
const KIND_WORDS: Record<BulletKind, string> = { statement: "Point", question: "Question", action: "Action" };
const NEXT_KIND: Record<BulletKind, BulletKind> = { statement: "question", question: "action", action: "statement" };

const VISUAL_WORDS: Record<VisualKind, string> = {
  countdown: "Countdown to the event",
  records: "All-time PRs",
  training: "Training, week by week",
  bodyweight: "Bodyweight",
};

export function visualAvailable(kind: VisualKind, v: PresentationVisuals | null | undefined): boolean | null {
  if (!v) return null;
  if (kind === "countdown") return !!v.countdown && v.countdown.daysOut >= 0;
  if (kind === "records") return v.records.length > 0;
  if (kind === "training") return !!v.training;
  return !!v.bodyweight && v.bodyweight.points.length >= 2;
}

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="space-y-2.5 border-b border-border px-4 py-4 last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-muted-foreground">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function DeckInspector({
  slide,
  index,
  total,
  update,
  forms,
  visuals,
  cleo,
  cleoBusy,
  onOps,
  onAskCleo,
  onSelect,
  onMove,
}: {
  slide: DeckSlide;
  index: number;
  total: number;
  update: DeckUpdate | null;
  forms: MeetingFormSummary[];
  visuals: PresentationVisuals | null;
  /** Cleo is on for this coach */
  cleo: boolean;
  cleoBusy: boolean;
  onOps: (ops: DeckOp[], tag?: string) => void;
  onAskCleo: (instruction: string | null) => void;
  onSelect: (id: string | null) => void;
  /** one place earlier or later in the deck */
  onMove: (dir: -1 | 1) => void;
}) {
  const generated = slide.source === "generated" || slide.source === "template";
  return (
    <div className="text-[14px]" data-deck-inspector>
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-[15px] font-semibold">{slide.title || "Untitled slide"}</p>
          <p className="text-[12px] text-muted-foreground">
            Slide {index + 1} of {total} · {slide.source === "coach" ? "Yours" : slide.source === "cleo" ? "Rewritten by Cleo" : slide.edited.length ? "From your plan, edited" : "From your plan"}
          </p>
        </div>
      </div>

      <Section title="On the shared screen">
        <label className="flex min-h-10 cursor-pointer items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            {slide.hidden ? <EyeOff className="h-4 w-4 text-muted-foreground" /> : <Eye className="h-4 w-4" />}
            <span>{slide.hidden ? "Hidden: only you see this slide" : "Shown to them"}</span>
          </span>
          <Switch checked={!slide.hidden} onCheckedChange={(on) => onOps([{ op: "hide", id: slide.id, hidden: !on }])} aria-label="Show this slide on the shared screen" />
        </label>
      </Section>

      {update ? <UpdateReview slide={slide} update={update} onOps={onOps} /> : null}
      {slide.cleo ? <CleoDraftReview slide={slide} onOps={onOps} /> : null}

      <Section title="Layout">
        <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Slide layout">
          {SLIDE_LAYOUTS.map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={slide.layout === l}
              title={LAYOUT_WORDS[l].hint}
              onClick={() => onOps([{ op: "layout", id: slide.id, layout: l }])}
              className={cn(
                "flex h-14 flex-col items-center justify-center gap-1 rounded-lg border text-[12px] transition-colors",
                slide.layout === l ? "border-foreground bg-secondary font-semibold" : "border-border hover:bg-secondary/60",
              )}
            >
              <LayoutGlyph layout={l} />
              {LAYOUT_WORDS[l].label}
            </button>
          ))}
        </div>
      </Section>

      <BulletsSection slide={slide} onOps={onOps} />
      <BlocksSection slide={slide} forms={forms} visuals={visuals} onOps={onOps} />

      {cleo ? <CleoSection slide={slide} busy={cleoBusy} onAsk={onAskCleo} /> : null}

      <Section title="Slide">
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" className="h-10" onClick={() => onMove(-1)} disabled={index === 0}>
            <MoveUp /> Earlier
          </Button>
          <Button variant="outline" className="h-10" onClick={() => onMove(1)} disabled={index >= total - 1}>
            <MoveDown /> Later
          </Button>
          <Button
            variant="outline"
            className="h-10"
            onClick={() => {
              const id = newId("c");
              onOps([{ op: "duplicate", id: slide.id, newId: id }]);
              onSelect(id);
            }}
          >
            <Copy /> Duplicate
          </Button>
          <Button
            variant="outline"
            className="h-10"
            onClick={() => onOps([{ op: "remove", id: slide.id }])}
            title={generated ? "Made from your plan, so it's hidden rather than deleted" : "Delete this slide"}
          >
            {generated ? <EyeOff /> : <Trash2 />} {generated ? "Hide" : "Delete"}
          </Button>
        </div>
      </Section>
    </div>
  );
}

/** A tiny picture of each layout, in the editor's own neutral marks. */
function LayoutGlyph({ layout }: { layout: SlideLayout }) {
  const bar = "rounded-[1px] bg-current";
  return (
    <span className="relative block h-[18px] w-[30px] rounded-[3px] border border-current/40 p-[3px] text-muted-foreground" aria-hidden>
      {layout === "title" ? (
        <span className="flex h-full flex-col justify-center gap-[2px]">
          <span className={cn(bar, "h-[3px] w-[70%]")} />
          <span className={cn(bar, "h-[2px] w-[45%] opacity-60")} />
        </span>
      ) : layout === "section" || layout === "closing" ? (
        <span className="flex h-full flex-col items-center justify-center gap-[2px]">
          <span className={cn(bar, "h-[3px] w-[60%]")} />
          {layout === "closing" ? <span className={cn(bar, "h-[2px] w-[40%] opacity-60")} /> : null}
        </span>
      ) : layout === "split" || layout === "data" ? (
        <span className={cn("flex h-full gap-[2px]", layout === "data" && "flex-col")}>
          <span className={cn(bar, layout === "data" ? "h-[2px] w-[50%]" : "h-full w-[45%] opacity-60")} />
          <span className="h-full flex-1 rounded-[1px] border border-current/60" />
        </span>
      ) : layout === "quote" ? (
        <span className="flex h-full items-center justify-center text-[11px] font-bold leading-none">“</span>
      ) : (
        <span className="flex h-full flex-col justify-center gap-[2px]">
          <span className={cn(bar, "h-[2px] w-[50%]")} />
          <span className={cn(bar, "h-[1.5px] w-[80%] opacity-60")} />
          <span className={cn(bar, "h-[1.5px] w-[70%] opacity-60")} />
        </span>
      )}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Points                                                              */

function BulletsSection({ slide, onOps }: { slide: DeckSlide; onOps: (ops: DeckOp[], tag?: string) => void }) {
  const [adding, setAdding] = useState("");
  const add = () => {
    const t = adding.trim();
    if (!t) return;
    onOps([{ op: "bullet_add", slideId: slide.id, id: newId("b"), text: t }]);
    setAdding("");
  };
  const ids = slide.bullets.map((b) => b.id);
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    const next = [...ids];
    [next[i], next[j]] = [next[j]!, next[i]!];
    onOps([{ op: "bullet_order", slideId: slide.id, ids: next }]);
  };
  const hidden = slide.bullets.filter((b) => !b.share).length;
  return (
    <Section title="Points" aside={hidden ? <span className="text-[12px] text-muted-foreground">{hidden} only you see</span> : null}>
      {slide.bullets.length ? (
        <ul className="space-y-1">
          {slide.bullets.map((b, i) => (
            <li key={b.id} className={cn("group flex items-start gap-1.5 rounded-lg px-1 py-1 hover:bg-secondary/50", !b.share && "text-muted-foreground")}>
              <button
                type="button"
                onClick={() => onOps([{ op: "bullet_share", slideId: slide.id, id: b.id, share: !b.share }])}
                aria-label={b.share ? "Shown to them. Hide it" : "Only you see this. Show it"}
                title={b.share ? "Shown on the shared screen" : "Only you see this"}
                className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-secondary"
              >
                {b.share ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
              </button>
              <div className="min-w-0 flex-1 py-1">
                <p className="break-words leading-snug">{b.text}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                  <button
                    type="button"
                    className="rounded underline-offset-2 hover:underline"
                    onClick={() => onOps([{ op: "bullet_edit", slideId: slide.id, id: b.id, kind: NEXT_KIND[b.kind] }])}
                    title="Change what kind of point this is"
                  >
                    {KIND_WORDS[b.kind]}
                  </button>
                  {b.source ? <span>{SOURCE_WORDS[b.source] ?? ""}</span> : null}
                  {b.edited && b.source !== "coach" && b.source !== "cleo" ? <span>Edited</span> : null}
                </p>
              </div>
              <div className="flex shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="flex h-8 w-7 items-center justify-center rounded-md hover:bg-secondary disabled:opacity-30">
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label="Move down" disabled={i === slide.bullets.length - 1} onClick={() => move(i, 1)} className="flex h-8 w-7 items-center justify-center rounded-md hover:bg-secondary disabled:opacity-30">
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label="Remove this point" onClick={() => onOps([{ op: "bullet_remove", slideId: slide.id, id: b.id }])} className="flex h-8 w-7 items-center justify-center rounded-md hover:bg-secondary">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted-foreground">No points on this slide.</p>
      )}
      <div className="flex gap-2">
        <Input
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder="Add a point"
          className="h-10"
          maxLength={400}
        />
        <Button variant="outline" className="h-10 w-10 shrink-0 p-0" onClick={add} disabled={!adding.trim()} aria-label="Add the point">
          <Plus />
        </Button>
      </div>
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* What's on the slide beside the words                                */

const BLOCK_WORDS = (b: DeckBlock): string => {
  switch (b.kind) {
    case "visual":
      return VISUAL_WORDS[b.visual];
    case "form_answer":
      return b.label;
    case "stat":
      return `${b.value} · ${b.label}`;
    case "image":
      return b.caption || "Image";
    case "video":
      return b.caption || "Video";
    case "decisions":
      return "What we decided";
    case "commitments":
      return b.owner === "coach" ? "My part (open commitments)" : "Their part (open commitments)";
  }
};

function BlocksSection({ slide, forms, visuals, onOps }: { slide: DeckSlide; forms: MeetingFormSummary[]; visuals: PresentationVisuals | null; onOps: (ops: DeckOp[], tag?: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <Section title="On this slide" aside={<InsertMenu slide={slide} forms={forms} visuals={visuals} onOps={onOps} />}>
      {slide.blocks.length ? (
        <ul className="space-y-1">
          {slide.blocks.map((b) => (
            <li key={b.id} className={cn("rounded-lg px-1 py-1 hover:bg-secondary/50", !b.share && "text-muted-foreground")}>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onOps([{ op: "block_share", slideId: slide.id, id: b.id, share: !b.share }])}
                  aria-label={b.share ? "Shown to them. Hide it" : "Only you see this. Show it"}
                  title={b.share ? "Shown on the shared screen" : "Only you see this"}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-secondary"
                >
                  {b.share ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                </button>
                <p className="min-w-0 flex-1 truncate">{BLOCK_WORDS(b)}</p>
                {b.kind === "visual" && visualAvailable(b.visual, visuals) === false ? <span className="shrink-0 text-[11px] text-muted-foreground">No data yet</span> : null}
                {b.kind === "stat" || b.kind === "image" || b.kind === "video" ? (
                  <button type="button" className="h-8 shrink-0 rounded-md px-2 text-[12px] hover:bg-secondary" onClick={() => setEditing(editing === b.id ? null : b.id)}>
                    {editing === b.id ? "Done" : "Edit"}
                  </button>
                ) : null}
                <button type="button" aria-label="Take it off this slide" onClick={() => onOps([{ op: "block_remove", slideId: slide.id, id: b.id }])} className="flex h-8 w-7 shrink-0 items-center justify-center rounded-md hover:bg-secondary">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {editing === b.id && (b.kind === "stat" || b.kind === "image" || b.kind === "video") ? (
                <BlockFields block={b} onPatch={(patch) => onOps([{ op: "block_edit", slideId: slide.id, id: b.id, patch }], `block:${b.id}`)} />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted-foreground">Add their numbers, a form answer, a number, an image or a video.</p>
      )}
    </Section>
  );
}

function BlockFields({ block, onPatch }: { block: Extract<DeckBlock, { kind: "stat" | "image" | "video" }>; onPatch: (p: Record<string, string | null>) => void }) {
  if (block.kind === "stat")
    return (
      <div className="mt-2 grid gap-2 pl-9">
        <Input defaultValue={block.value} maxLength={40} placeholder="The number (180 kg)" className="h-10" onBlur={(e) => e.target.value.trim() && onPatch({ value: e.target.value })} />
        <Input defaultValue={block.label} maxLength={60} placeholder="What it is (Best squat)" className="h-10" onBlur={(e) => e.target.value.trim() && onPatch({ label: e.target.value })} />
        <Input defaultValue={block.note ?? ""} maxLength={140} placeholder="A short note (optional)" className="h-10" onBlur={(e) => onPatch({ note: e.target.value.trim() || null })} />
      </div>
    );
  return (
    <div className="mt-2 grid gap-2 pl-9">
      <Input defaultValue={block.url} maxLength={600} placeholder="https://" className="h-10" onBlur={(e) => safeUrl(e.target.value) && onPatch({ url: e.target.value })} />
      <Input defaultValue={block.caption ?? ""} maxLength={200} placeholder="Caption (optional)" className="h-10" onBlur={(e) => onPatch({ caption: e.target.value.trim() || null })} />
    </div>
  );
}

type InsertStep = null | "stat" | "image" | "video" | "form";

function InsertMenu({ slide, forms, visuals, onOps }: { slide: DeckSlide; forms: MeetingFormSummary[]; visuals: PresentationVisuals | null; onOps: (ops: DeckOp[]) => void }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<InsertStep>(null);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [c, setC] = useState("");
  const reset = () => {
    setStep(null);
    setA("");
    setB("");
    setC("");
  };
  const add = (block: DeckBlock) => {
    onOps([{ op: "block_add", slideId: slide.id, block }]);
    setOpen(false);
    reset();
  };
  const has = (kind: DeckBlock["kind"], extra?: (x: DeckBlock) => boolean) => slide.blocks.some((x) => x.kind === kind && (!extra || extra(x)));
  const answered = forms.filter((f) => f.formId && f.answers.length);
  const full = slide.blocks.length >= 8;
  const url = safeUrl(a);
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 px-2" disabled={full} title={full ? "A slide holds up to 8 of these" : undefined}>
          <Plus /> Insert
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-1.5" data-deck-insert>
        {step === null ? (
          <div className="max-h-[60vh] overflow-y-auto">
            <p className="px-2 pb-1 pt-1.5 text-[12px] font-medium text-muted-foreground">Their numbers</p>
            {(["countdown", "records", "training", "bodyweight"] as VisualKind[]).map((v) => {
              const avail = visualAvailable(v, visuals);
              const on = has("visual", (x) => x.kind === "visual" && x.visual === v);
              return (
                <MenuRow key={v} icon={<BarChart3 />} disabled={on} onClick={() => add({ id: newId("k"), kind: "visual", visual: v, share: true })} hint={on ? "On this slide" : avail === false ? "Nothing on file yet" : null}>
                  {VISUAL_WORDS[v]}
                </MenuRow>
              );
            })}
            <p className="px-2 pb-1 pt-2.5 text-[12px] font-medium text-muted-foreground">From the meeting</p>
            <MenuRow icon={<ClipboardList />} disabled={!answered.length} hint={answered.length ? "Only you see it until you show it" : "No answers yet"} onClick={() => setStep("form")}>
              A form answer
            </MenuRow>
            <MenuRow icon={<ListChecks />} disabled={has("decisions")} onClick={() => add({ id: newId("k"), kind: "decisions", share: true })}>
              What we decided
            </MenuRow>
            <MenuRow icon={<Check />} disabled={has("commitments", (x) => x.kind === "commitments" && x.owner === "athlete")} onClick={() => add({ id: newId("k"), kind: "commitments", owner: "athlete", share: true })}>
              Their part (open commitments)
            </MenuRow>
            <MenuRow icon={<Check />} disabled={has("commitments", (x) => x.kind === "commitments" && x.owner === "coach")} onClick={() => add({ id: newId("k"), kind: "commitments", owner: "coach", share: true })}>
              My part (open commitments)
            </MenuRow>
            <p className="px-2 pb-1 pt-2.5 text-[12px] font-medium text-muted-foreground">Your own</p>
            <MenuRow icon={<Hash />} onClick={() => setStep("stat")}>
              A number
            </MenuRow>
            <MenuRow icon={<ImageIcon />} onClick={() => setStep("image")}>
              An image link
            </MenuRow>
            <MenuRow icon={<Film />} onClick={() => setStep("video")}>
              A video link
            </MenuRow>
          </div>
        ) : step === "form" ? (
          <div className="max-h-[60vh] overflow-y-auto p-1">
            <button type="button" className="mb-1 px-1 text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setStep(null)}>
              ‹ Back
            </button>
            {answered.map((f) => (
              <div key={f.linkId} className="mb-2">
                <p className="px-1 pb-1 text-[12px] font-semibold">{f.title}</p>
                {f.answers.map((ans) => (
                  <button
                    key={ans.id}
                    type="button"
                    disabled={has("form_answer", (x) => x.kind === "form_answer" && x.formId === f.formId && x.questionId === ans.id)}
                    onClick={() => add({ id: newId("k"), kind: "form_answer", formId: f.formId!, questionId: ans.id, label: ans.label.slice(0, 200), share: false })}
                    className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-secondary disabled:opacity-40"
                  >
                    <span className="block text-[12px] text-muted-foreground">{ans.label}</span>
                    <span className="line-clamp-2 text-[13px]">{ans.value}</span>
                  </button>
                ))}
              </div>
            ))}
            <p className="px-1 text-[12px] text-muted-foreground">An answer goes on the slide hidden. Show it when you're ready.</p>
          </div>
        ) : (
          <div className="space-y-2 p-2">
            <p className="text-[13px] font-semibold">{step === "stat" ? "A number" : step === "image" ? "An image link" : "A video link"}</p>
            {step === "stat" ? (
              <>
                <Input autoFocus value={a} onChange={(e) => setA(e.target.value)} maxLength={40} placeholder="The number (180 kg)" className="h-10" />
                <Input value={b} onChange={(e) => setB(e.target.value)} maxLength={60} placeholder="What it is (Best squat)" className="h-10" />
                <Input value={c} onChange={(e) => setC(e.target.value)} maxLength={140} placeholder="A short note (optional)" className="h-10" />
              </>
            ) : (
              <>
                <Input autoFocus value={a} onChange={(e) => setA(e.target.value)} maxLength={600} placeholder={step === "video" ? "https:// (YouTube, Vimeo or any link)" : "https://"} className="h-10" />
                {a.trim() && !url ? <p className="text-[12px] text-warning">Use a full link that starts with https://</p> : null}
                <Input value={b} onChange={(e) => setB(e.target.value)} maxLength={200} placeholder="Caption (optional)" className="h-10" />
              </>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" className="h-9" onClick={() => setStep(null)}>
                Back
              </Button>
              <Button
                className="h-9"
                disabled={step === "stat" ? !a.trim() || !b.trim() : !url}
                onClick={() =>
                  step === "stat"
                    ? add({ id: newId("k"), kind: "stat", value: a.trim(), label: b.trim(), note: c.trim() || null, share: true })
                    : add({ id: newId("k"), kind: step as "image" | "video", url: url!, caption: b.trim() || null, share: true })
                }
              >
                Add
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function MenuRow({ icon, children, hint, onClick, disabled }: { icon: React.ReactNode; children: React.ReactNode; hint?: string | null; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className="flex min-h-10 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[14px] hover:bg-secondary disabled:pointer-events-none disabled:opacity-45 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block">{children}</span>
        {hint ? <span className="block text-[12px] text-muted-foreground">{hint}</span> : null}
      </span>
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* An update from the plan, and Cleo's draft                           */

function UpdateReview({ slide, update, onOps }: { slide: DeckSlide; update: DeckUpdate; onOps: (ops: DeckOp[]) => void }) {
  const was = new Set(slide.bullets.map((b) => b.id));
  const added = update.next.bullets.filter((b) => !was.has(b.id));
  return (
    <Section title="Update from your plan">
      <div className="rounded-xl border border-warning/40 bg-warning/5 p-3">
        <p className="flex items-center gap-1.5 text-[13px] font-medium">
          <RefreshCw className="h-3.5 w-3.5 text-warning" /> {update.reason}
        </p>
        {added.length ? (
          <ul className="mt-2 space-y-1 text-[13px]">
            {added.slice(0, 4).map((b) => (
              <li key={b.id} className="flex gap-1.5">
                <Plus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span>{b.text}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="mt-2 text-[12px] text-muted-foreground">Your edits on this slide stay either way.</p>
        <div className="mt-2.5 flex gap-2">
          <Button size="sm" className="h-9" onClick={() => onOps([{ op: "apply_update", id: slide.id }])}>
            Apply
          </Button>
          <Button size="sm" variant="ghost" className="h-9" onClick={() => onOps([{ op: "dismiss_update", id: slide.id }])}>
            Keep mine
          </Button>
        </div>
      </div>
    </Section>
  );
}

function CleoDraftReview({ slide, onOps }: { slide: DeckSlide; onOps: (ops: DeckOp[]) => void }) {
  const d = slide.cleo!.draft;
  // what accepting leaves as it is (applyCleoDraft): the points kept off the screen, and notes the coach wrote
  const privatePoints = slide.bullets.filter((b) => !b.share).length;
  const notesReplaced = !!d.notes?.trim() && !slide.edited.includes("notes");
  const keeps = [
    privatePoints ? `Your ${privatePoints} private point${privatePoints === 1 ? "" : "s"} stay${privatePoints === 1 ? "s" : ""}, off the shared screen.` : null,
    notesReplaced ? "Its speaker notes take the place of the ones made from your plan." : slide.notes.trim() ? "Your speaker notes stay." : null,
  ].filter(Boolean);
  return (
    <Section title="Cleo's rewrite">
      <div className="rounded-xl border border-border bg-secondary/40 p-3" data-cleo-draft>
        <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <CleoMark className="h-3.5 w-3.5" /> Accepting puts this on the slide, shown to them
        </p>
        <p className="mt-1.5 text-[15px] font-semibold leading-snug">{d.title}</p>
        {d.subtitle ? <p className="text-[13px] text-muted-foreground">{d.subtitle}</p> : null}
        {d.bullets.length ? (
          <ul className="mt-2 space-y-1 text-[13px]">
            {d.bullets.map((b, i) => (
              <li key={i} className="flex gap-1.5">
                <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-foreground/50" />
                <span>{b.text}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {keeps.length ? (
          <p className="mt-2 text-[12px] text-muted-foreground" data-cleo-draft-keeps>
            {keeps.join(" ")}
          </p>
        ) : null}
        <div className="mt-2.5 flex gap-2">
          <Button size="sm" className="h-9" onClick={() => onOps([{ op: "accept_cleo", id: slide.id }])}>
            Accept
          </Button>
          <Button size="sm" variant="ghost" className="h-9" onClick={() => onOps([{ op: "dismiss_cleo", id: slide.id }])}>
            Dismiss
          </Button>
        </div>
      </div>
    </Section>
  );
}

function CleoSection({ slide, busy, onAsk }: { slide: DeckSlide; busy: boolean; onAsk: (instruction: string | null) => void }) {
  const [ask, setAsk] = useState("");
  return (
    <Section title="Cleo">
      <p className="text-[12px] text-muted-foreground">Cleo rewrites what this slide shows, sharper. Nothing private goes to Cleo, and no new facts come back.</p>
      <Textarea
        value={ask}
        onChange={(e) => setAsk(e.target.value)}
        rows={2}
        maxLength={400}
        placeholder="Anything to change? (optional, e.g. shorter, warmer)"
        className="text-[16px] sm:text-[14px]"
      />
      <Button variant="outline" className="h-10 w-full" loading={busy} loadingText="Cleo is rewriting…" onClick={() => onAsk(ask.trim() || null)} disabled={!!slide.cleo}>
        <CleoMark className="h-4 w-4" /> Ask Cleo to rewrite
      </Button>
      {slide.cleo ? <p className="text-[12px] text-muted-foreground">Accept or dismiss Cleo's rewrite above first.</p> : null}
    </Section>
  );
}

