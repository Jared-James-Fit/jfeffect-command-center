/**
 * One slide, drawn the same way everywhere (Dec 2 2026): the shared screen,
 * the deck editor's canvas, its thumbnails and the script window's previews.
 * A slide is laid out on a 1280 × 720 stage and scaled to fit, so what the
 * coach edits is exactly what the client sees, at any size; text that would
 * overflow the stage steps down until it fits. Neutral and large: the theme's
 * own tokens, one picture or block per slot, every number the client's own.
 *
 * In "edit" mode the coach's private points and blocks show dimmed with an
 * eye mark (they never reach the shared screen: that reads athleteDeck), and
 * the title, subtitle and points are edited by clicking them.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check, ExternalLink, EyeOff, Play, Plus, Quote } from "lucide-react";
import { cn } from "@/lib/utils";
import { demoEmbedUrl } from "@/lib/demo-video";
import type { BulletKind, DeckSlide, MeetingFormSummary, SlideLayout } from "@/lib/coaching-sessions/deck";
import type { PresentationVisuals, VisualKind } from "@/lib/coaching-sessions/visuals";
import { SlideVisual } from "./slide-visuals";

export const SLIDE_W = 1280;
export const SLIDE_H = 720;

export type CanvasBullet = { id: string; text: string; kind: BulletKind; private?: boolean };
export type CanvasBlock = (
  | { id: string; kind: "visual"; visual: VisualKind }
  | { id: string; kind: "form_answer"; label: string; value: string | null }
  | { id: string; kind: "stat"; label: string; value: string; note: string | null }
  | { id: string; kind: "image"; url: string; caption: string | null }
  | { id: string; kind: "video"; url: string; caption: string | null }
  | { id: string; kind: "decisions"; items: string[] | null }
  | { id: string; kind: "commitments"; owner: "coach" | "athlete"; items: string[] | null }
) & { private?: boolean };
export type CanvasSlide = {
  id: string;
  layout: SlideLayout;
  stage: string | null;
  title: string;
  subtitle: string | null;
  bullets: CanvasBullet[];
  blocks: CanvasBlock[];
  minutes: number | null;
};

export type CanvasMode = "present" | "edit" | "thumb";

export type TextTarget = { kind: "title" } | { kind: "subtitle" } | { kind: "bullet"; id: string } | { kind: "add" };

export type CanvasEdit = {
  onTitle: (text: string) => void;
  onSubtitle: (text: string | null) => void;
  onBullet: (id: string, text: string) => void;
  onAddBullet: (text: string) => void;
  onSelectBlock?: (id: string) => void;
  /** phones: a tap on text opens the editor sheet instead of editing in place */
  onRequestText?: (t: TextTarget) => void;
};

const fs = (px: number): CSSProperties => ({ fontSize: `calc(var(--fs, 1) * ${px}px)` });

/* ------------------------------------------------------------------ */
/* The 16:9 stage, scaled to fit                                       */

/**
 * The stage at its design size, scaled into its box. "width": as wide as the
 * box, 16:9 tall (the editor, thumbnails). "contain": as large as fits the box
 * both ways, centred (the shared screen).
 */
export function SlideFrame({
  children,
  fit = "width",
  className,
  stageClassName,
}: {
  children: ReactNode;
  fit?: "width" | "contain";
  className?: string;
  stageClassName?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scale = fit === "contain" ? Math.min(box.w / SLIDE_W, box.h / SLIDE_H) : box.w / SLIDE_W;
  const ready = box.w > 0 && scale > 0;
  const stage = (
    <div
      className={cn("absolute left-0 top-0 origin-top-left overflow-hidden", stageClassName)}
      style={{ width: SLIDE_W, height: SLIDE_H, transform: `scale(${ready ? scale : 0})`, visibility: ready ? "visible" : "hidden" }}
    >
      {children}
    </div>
  );
  if (fit === "contain")
    return (
      <div ref={ref} className={cn("relative flex h-full w-full items-center justify-center", className)}>
        <div className="relative" style={{ width: ready ? SLIDE_W * scale : 0, height: ready ? SLIDE_H * scale : 0 }}>
          {stage}
        </div>
      </div>
    );
  return (
    <div ref={ref} className={cn("relative aspect-video w-full", className)}>
      {stage}
    </div>
  );
}

/** Text that doesn't fit steps down a little at a time (never below 55%), measured on the stage itself. */
function useFit(ref: React.RefObject<HTMLDivElement | null>, key: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let f = 1;
    el.style.setProperty("--fs", "1");
    for (let n = 0; n < 9 && el.scrollHeight > el.clientHeight + 2 && f > 0.56; n++) {
      f = Math.round((f - 0.06) * 100) / 100;
      el.style.setProperty("--fs", String(f));
    }
  }, [ref, key]);
}

/* ------------------------------------------------------------------ */
/* Click to edit                                                       */

function InlineText({
  value,
  placeholder,
  editable,
  onCommit,
  onActivate,
  className,
  style,
  allowEmpty,
}: {
  value: string;
  placeholder?: string;
  editable: boolean;
  onCommit: (text: string) => void;
  onActivate?: () => void;
  className?: string;
  style?: CSSProperties;
  allowEmpty?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  const grow = () => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(() => {
    if (editing) {
      grow();
      const el = area.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }
  }, [editing]);
  const commit = () => {
    setEditing(false);
    const t = draft.replace(/\s+/g, " ").trim();
    if ((t || allowEmpty) && t !== value.trim()) onCommit(t);
  };
  if (editing)
    return (
      <textarea
        ref={area}
        rows={1}
        value={draft}
        aria-label={placeholder ?? "Edit text"}
        onChange={(e) => {
          setDraft(e.target.value);
          grow();
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            commit();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            setDraft(value);
            setEditing(false);
          }
        }}
        className={cn(className, "block w-full resize-none overflow-hidden rounded-lg bg-background/60 outline-none ring-2 ring-ring/50")}
        style={style}
      />
    );
  const empty = !value.trim();
  if (!editable)
    return empty ? null : (
      <div className={className} style={style}>
        {value}
      </div>
    );
  return (
    <div
      role="button"
      tabIndex={0}
      data-slide-editable
      onClick={(e) => {
        e.stopPropagation();
        if (onActivate) onActivate();
        else {
          setDraft(value);
          setEditing(true);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (onActivate) onActivate();
          else {
            setDraft(value);
            setEditing(true);
          }
        }
      }}
      className={cn(
        className,
        "-mx-2 cursor-text rounded-lg px-2 outline-none transition-colors hover:bg-foreground/[0.04] hover:ring-1 hover:ring-border focus-visible:ring-2 focus-visible:ring-ring/50",
        empty && "text-muted-foreground/60",
      )}
      style={style}
    >
      {empty ? placeholder : value}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Bullets                                                             */

function BulletMark({ kind, size }: { kind: BulletKind; size: number }) {
  if (kind === "question")
    return (
      <span
        aria-hidden
        className="mt-[0.18em] flex shrink-0 items-center justify-center rounded-full border-2 border-foreground/40 font-semibold text-foreground/70"
        style={{ width: `calc(var(--fs, 1) * ${size}px)`, height: `calc(var(--fs, 1) * ${size}px)`, fontSize: `calc(var(--fs, 1) * ${size * 0.62}px)` }}
      >
        ?
      </span>
    );
  if (kind === "action")
    return (
      <span
        aria-hidden
        className="mt-[0.2em] flex shrink-0 items-center justify-center rounded-[0.3em] border-2 border-foreground/40 text-foreground/60"
        style={{ width: `calc(var(--fs, 1) * ${size}px)`, height: `calc(var(--fs, 1) * ${size}px)` }}
      >
        <Check style={{ width: `calc(var(--fs, 1) * ${size * 0.6}px)`, height: `calc(var(--fs, 1) * ${size * 0.6}px)` }} />
      </span>
    );
  return <span aria-hidden className="mt-[0.55em] h-[0.3em] w-[0.3em] shrink-0 rounded-full bg-foreground/45" />;
}

function Bullets({
  bullets,
  size = 34,
  mode,
  edit,
  numbered,
  center,
}: {
  bullets: CanvasBullet[];
  size?: number;
  mode: CanvasMode;
  edit?: CanvasEdit;
  numbered?: boolean;
  center?: boolean;
}) {
  const editable = mode === "edit" && !!edit;
  if (!bullets.length && !editable) return null;
  return (
    <ul className={cn("space-y-[0.55em]", center && "mx-auto max-w-[920px]")} style={fs(size)} data-slide-bullets>
      {bullets.map((b, n) => (
        <li
          key={b.id}
          className={cn("flex items-start gap-[0.6em] leading-[1.28]", center && "justify-center text-center", b.private && "opacity-55")}
          data-slide-bullet={b.private ? "private" : "shown"}
        >
          {numbered ? (
            <span className="mt-[0.06em] shrink-0 font-semibold tabular-nums text-muted-foreground">{n + 1}</span>
          ) : center ? null : (
            <BulletMark kind={b.kind} size={size * 0.82} />
          )}
          <InlineText
            value={b.text}
            editable={editable}
            onCommit={(t) => edit?.onBullet(b.id, t)}
            onActivate={edit?.onRequestText ? () => edit.onRequestText!({ kind: "bullet", id: b.id }) : undefined}
            className={cn("min-w-0 flex-1", b.private && "decoration-dashed decoration-foreground/40 underline-offset-[0.25em] [text-decoration-line:underline]")}
          />
          {b.private && mode !== "present" ? (
            <EyeOff aria-label="Only you see this" className="mt-[0.3em] shrink-0 text-muted-foreground" style={{ width: `calc(var(--fs, 1) * ${size * 0.6}px)`, height: `calc(var(--fs, 1) * ${size * 0.6}px)` }} />
          ) : null}
        </li>
      ))}
      {editable ? (
        <li>
          <AddPoint size={size} edit={edit!} />
        </li>
      ) : null}
    </ul>
  );
}

function AddPoint({ size, edit }: { size: number; edit: CanvasEdit }) {
  const [adding, setAdding] = useState(false);
  if (edit.onRequestText)
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          edit.onRequestText!({ kind: "add" });
        }}
        className="flex items-center gap-[0.4em] rounded-lg px-1 text-muted-foreground/70 hover:text-foreground"
        style={fs(size * 0.7)}
      >
        <Plus style={{ width: "1em", height: "1em" }} /> Add a point
      </button>
    );
  if (!adding)
    return (
      <button
        type="button"
        data-slide-add-point
        onClick={(e) => {
          e.stopPropagation();
          setAdding(true);
        }}
        className="flex items-center gap-[0.4em] rounded-lg px-1 text-muted-foreground/60 opacity-70 transition-opacity hover:text-foreground hover:opacity-100"
        style={fs(size * 0.7)}
      >
        <Plus style={{ width: "1em", height: "1em" }} /> Add a point
      </button>
    );
  return (
    <NewPointInput
      size={size}
      onDone={(t) => {
        setAdding(false);
        if (t) edit.onAddBullet(t);
      }}
    />
  );
}

function NewPointInput({ size, onDone }: { size: number; onDone: (text: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [v, setV] = useState("");
  useEffect(() => ref.current?.focus(), []);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={v}
      placeholder="Type a point and press Enter"
      aria-label="New point"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onDone(v.trim())}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          onDone(v.trim());
        }
        if (e.key === "Escape") onDone("");
      }}
      className="block w-full resize-none rounded-lg bg-background/60 px-2 leading-[1.28] outline-none ring-2 ring-ring/50"
      style={fs(size)}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Blocks                                                              */

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

function Placeholder({ title, line }: { title: string; line: string }) {
  return (
    <div className="w-full rounded-3xl border-2 border-dashed border-border p-7">
      <p className="text-[22px] font-semibold">{title}</p>
      <p className="mt-1 text-[18px] text-muted-foreground">{line}</p>
    </div>
  );
}

const VISUAL_WORDS: Record<VisualKind, string> = {
  countdown: "Countdown to the event",
  records: "All-time PRs",
  training: "Training, week by week",
  bodyweight: "Bodyweight",
};

function hasVisual(kind: VisualKind, v: PresentationVisuals | null | undefined) {
  if (!v) return false;
  if (kind === "countdown") return !!v.countdown && v.countdown.daysOut >= 0;
  if (kind === "records") return v.records.length > 0;
  if (kind === "training") return !!v.training;
  return !!v.bodyweight && v.bodyweight.points.length >= 2;
}

function BlockView({ block, mode, visuals, edit }: { block: CanvasBlock; mode: CanvasMode; visuals?: PresentationVisuals | null; edit?: CanvasEdit }) {
  const show = mode !== "present";
  let body: ReactNode = null;
  switch (block.kind) {
    case "visual":
      body = hasVisual(block.visual, visuals) ? (
        <div className="text-[1.15em]">
          <SlideVisual kind={block.visual} v={visuals!} />
        </div>
      ) : show ? (
        <Placeholder title={VISUAL_WORDS[block.visual]} line={visuals ? "Nothing on file yet, so this doesn't show." : "Their numbers show here."} />
      ) : null;
      break;
    case "form_answer":
      body = block.value?.trim() ? (
        <figure className="w-full rounded-3xl border border-border bg-card p-7">
          <figcaption className="text-[20px] text-muted-foreground">{block.label}</figcaption>
          <blockquote className="mt-2 text-[30px] leading-snug">“{block.value}”</blockquote>
        </figure>
      ) : show ? (
        <Placeholder title={block.label} line="Not answered yet, so this doesn't show." />
      ) : null;
      break;
    case "stat":
      body = (
        <div className="w-full rounded-3xl border border-border bg-card p-7">
          <p className="text-[76px] font-semibold leading-none tracking-[-0.03em] tabular-nums">{block.value}</p>
          <p className="mt-3 text-[24px] font-medium">{block.label}</p>
          {block.note ? <p className="mt-1 text-[19px] text-muted-foreground">{block.note}</p> : null}
        </div>
      );
      break;
    case "image":
      body = (
        <figure className="w-full">
          <img src={block.url} alt={block.caption ?? ""} className="max-h-[440px] w-full rounded-3xl bg-muted object-contain" loading="lazy" referrerPolicy="no-referrer" />
          {block.caption ? <figcaption className="mt-3 text-[19px] text-muted-foreground">{block.caption}</figcaption> : null}
        </figure>
      );
      break;
    case "video": {
      const embed = demoEmbedUrl(block.url);
      const embeddable = embed !== block.url.trim() && /^https:\/\/(www\.youtube-nocookie\.com|player\.vimeo\.com)\//.test(embed);
      body =
        mode === "present" && embeddable ? (
          <figure className="w-full">
            <div className="aspect-video w-full overflow-hidden rounded-3xl bg-black">
              <iframe src={embed} title={block.caption ?? "Video"} className="h-full w-full" allow="autoplay; fullscreen; picture-in-picture" allowFullScreen />
            </div>
            {block.caption ? <figcaption className="mt-3 text-[19px] text-muted-foreground">{block.caption}</figcaption> : null}
          </figure>
        ) : (
          <a
            href={mode === "present" ? block.url : undefined}
            target="_blank"
            rel="noreferrer noopener"
            className="flex w-full items-center gap-5 rounded-3xl border border-border bg-card p-6"
            onClick={(e) => mode !== "present" && e.preventDefault()}
          >
            <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-muted">
              <Play className="h-7 w-7" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[24px] font-medium">{block.caption || "Video"}</span>
              <span className="flex items-center gap-1.5 text-[18px] text-muted-foreground">
                {hostOf(block.url)} <ExternalLink className="h-4 w-4" />
              </span>
            </span>
          </a>
        );
      break;
    }
    case "decisions":
      body = block.items?.length ? (
        <ListCard title="What we decided" items={block.items} />
      ) : show ? (
        <Placeholder title="What we decided" line="Decisions you note in the meeting show here." />
      ) : null;
      break;
    case "commitments": {
      const title = block.owner === "coach" ? "My part" : "Your part";
      body = block.items?.length ? (
        <ListCard title={title} items={block.items} check />
      ) : show ? (
        <Placeholder title={title} line="Open commitments show here." />
      ) : null;
      break;
    }
  }
  if (!body) return null;
  const clickable = mode === "edit" && edit?.onSelectBlock;
  return (
    <div
      className={cn("relative w-full", block.private && mode !== "present" && "opacity-55", clickable && "cursor-pointer")}
      data-slide-block={block.kind}
      onClick={
        clickable
          ? (e) => {
              e.stopPropagation();
              edit!.onSelectBlock!(block.id);
            }
          : undefined
      }
    >
      {body}
      {block.private && mode !== "present" ? (
        <span className="absolute right-4 top-4 flex items-center gap-1.5 rounded-full bg-background/90 px-3 py-1 text-[16px] text-muted-foreground">
          <EyeOff className="h-4 w-4" /> Only you
        </span>
      ) : null}
    </div>
  );
}

function ListCard({ title, items, check }: { title: string; items: string[]; check?: boolean }) {
  return (
    <div className="w-full rounded-3xl border border-border bg-card p-7">
      <p className="text-[20px] font-semibold text-muted-foreground">{title}</p>
      <ul className="mt-3 space-y-2.5">
        {items.map((t, i) => (
          <li key={`${i}-${t}`} className="flex items-start gap-3 text-[25px] leading-snug">
            {check ? <Check className="mt-1.5 h-6 w-6 shrink-0 text-success" /> : <span className="mt-3 h-2 w-2 shrink-0 rounded-full bg-foreground/40" />}
            <span>{t}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Layouts                                                             */

function Heading({ slide, mode, edit, size = 64, center, kicker }: { slide: CanvasSlide; mode: CanvasMode; edit?: CanvasEdit; size?: number; center?: boolean; kicker?: string | null }) {
  const editable = mode === "edit" && !!edit;
  return (
    <div className={cn(center && "text-center")}>
      {kicker ? (
        <p className="font-medium tabular-nums text-muted-foreground" style={fs(24)}>
          {kicker}
        </p>
      ) : null}
      <InlineText
        value={slide.title}
        placeholder="Title"
        editable={editable}
        onCommit={(t) => edit?.onTitle(t)}
        onActivate={edit?.onRequestText ? () => edit.onRequestText!({ kind: "title" }) : undefined}
        className={cn("text-balance font-semibold leading-[1.04] tracking-[-0.03em]", kicker && "mt-2")}
        style={fs(size)}
      />
      {slide.subtitle?.trim() || editable ? (
        <InlineText
          value={slide.subtitle ?? ""}
          placeholder="Add a line under the title"
          editable={editable}
          allowEmpty
          onCommit={(t) => edit?.onSubtitle(t || null)}
          onActivate={edit?.onRequestText ? () => edit.onRequestText!({ kind: "subtitle" }) : undefined}
          className="mt-[0.4em] text-pretty leading-snug text-muted-foreground"
          style={fs(Math.round(size * 0.44))}
        />
      ) : null}
    </div>
  );
}

function Blocks({ blocks, mode, visuals, edit, grid }: { blocks: CanvasBlock[]; mode: CanvasMode; visuals?: PresentationVisuals | null; edit?: CanvasEdit; grid?: boolean }) {
  const shown = blocks.filter((b) => mode !== "present" || blockShows(b, visuals));
  if (!shown.length) return null;
  return (
    <div className={cn(grid && shown.length > 1 ? "grid grid-cols-2 items-start gap-8" : "flex w-full flex-col gap-7")}>
      {shown.map((b) => (
        <BlockView key={b.id} block={b} mode={mode} visuals={visuals} edit={edit} />
      ))}
    </div>
  );
}

/** Whether a block draws anything on the shared screen. */
export function blockShows(b: CanvasBlock, visuals?: PresentationVisuals | null): boolean {
  if (b.kind === "visual") return hasVisual(b.visual, visuals);
  if (b.kind === "form_answer") return !!b.value?.trim();
  if (b.kind === "decisions" || b.kind === "commitments") return !!b.items?.length;
  return true;
}

export function SlideCanvas({
  slide,
  mode,
  visuals,
  event,
  edit,
  className,
}: {
  slide: CanvasSlide;
  mode: CanvasMode;
  visuals?: PresentationVisuals | null;
  event?: { daysOut?: number | null; phase?: string | null; title?: string | null } | null;
  edit?: CanvasEdit;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFit(ref, `${mode}:${JSON.stringify(slide)}:${visuals ? 1 : 0}`);
  const blocks = slide.blocks;
  const shownBlocks = blocks.filter((b) => mode !== "present" || blockShows(b, visuals));
  const side = shownBlocks.length > 0;
  const kicker =
    slide.layout === "title" && event?.daysOut != null && event.daysOut >= 0
      ? `${event.daysOut === 0 ? "Today" : `${event.daysOut} day${event.daysOut === 1 ? "" : "s"} to go`}${event.phase ? ` · ${event.phase}` : ""}`
      : null;

  let body: ReactNode;
  switch (slide.layout) {
    case "title":
      body = (
        <div className={cn("flex h-full items-center gap-16", !side && "pr-24")}>
          <div className="min-w-0 flex-1">
            <Heading slide={slide} mode={mode} edit={edit} size={88} kicker={kicker} />
            {slide.bullets.length || mode === "edit" ? (
              <div className="mt-10">
                <Bullets bullets={slide.bullets} size={30} mode={mode} edit={edit} />
              </div>
            ) : null}
          </div>
          {side ? (
            <div className="w-[500px] shrink-0">
              <Blocks blocks={blocks} mode={mode} visuals={visuals} edit={edit} />
            </div>
          ) : null}
        </div>
      );
      break;
    case "section":
      body = (
        <div className="flex h-full flex-col items-center justify-center text-center">
          <Heading slide={slide} mode={mode} edit={edit} size={96} center />
          {slide.bullets.length || mode === "edit" ? (
            <div className="mt-10 w-full">
              <Bullets bullets={slide.bullets} size={28} mode={mode} edit={edit} center />
            </div>
          ) : null}
        </div>
      );
      break;
    case "closing":
      body = (
        <div className="flex h-full flex-col items-center justify-center text-center">
          <Heading slide={slide} mode={mode} edit={edit} size={76} center />
          {slide.bullets.length || mode === "edit" ? (
            <div className="mt-10 w-full">
              <Bullets bullets={slide.bullets} size={32} mode={mode} edit={edit} center />
            </div>
          ) : null}
          {side ? (
            <div className="mt-10 w-full max-w-[760px]">
              <Blocks blocks={blocks} mode={mode} visuals={visuals} edit={edit} />
            </div>
          ) : null}
        </div>
      );
      break;
    case "quote": {
      const [first, ...rest] = slide.bullets;
      body = (
        <div className="flex h-full flex-col justify-center">
          <p className="font-medium text-muted-foreground" style={fs(26)}>
            {slide.title}
          </p>
          <Quote aria-hidden className="mt-6 text-foreground/25" style={{ width: "calc(var(--fs, 1) * 64px)", height: "calc(var(--fs, 1) * 64px)" }} />
          {first ? (
            <InlineText
              value={first.text}
              editable={mode === "edit" && !!edit}
              onCommit={(t) => edit?.onBullet(first.id, t)}
              onActivate={edit?.onRequestText ? () => edit.onRequestText!({ kind: "bullet", id: first.id }) : undefined}
              className={cn("mt-4 text-balance font-semibold leading-[1.15] tracking-[-0.02em]", first.private && "opacity-55")}
              style={fs(60)}
            />
          ) : (
            <div className="mt-4">
              <Heading slide={slide} mode={mode} edit={edit} size={60} />
            </div>
          )}
          {first && slide.subtitle ? (
            <p className="mt-6 text-muted-foreground" style={fs(26)}>
              {slide.subtitle}
            </p>
          ) : null}
          {mode === "edit" && (rest.length || !first) ? (
            <div className="mt-8">
              <Bullets bullets={rest} size={24} mode={mode} edit={edit} />
            </div>
          ) : null}
        </div>
      );
      break;
    }
    case "data":
      body = (
        <div className="flex h-full flex-col justify-center gap-10">
          <Heading slide={slide} mode={mode} edit={edit} size={56} />
          {side ? <Blocks blocks={blocks} mode={mode} visuals={visuals} edit={edit} grid /> : null}
          {slide.bullets.length || mode === "edit" ? <Bullets bullets={slide.bullets} size={side ? 28 : 34} mode={mode} edit={edit} /> : null}
        </div>
      );
      break;
    case "questions":
      body = (
        <div className="flex h-full items-center gap-16">
          <div className="min-w-0 flex-1">
            <Heading slide={slide} mode={mode} edit={edit} size={60} />
            <div className="mt-10">
              <Bullets bullets={slide.bullets} size={34} mode={mode} edit={edit} numbered />
            </div>
          </div>
          {side ? (
            <div className="w-[480px] shrink-0">
              <Blocks blocks={blocks} mode={mode} visuals={visuals} edit={edit} />
            </div>
          ) : null}
        </div>
      );
      break;
    default:
      // points, split and actions: the words on the left, what's on the slide beside them
      body = (
        <div className="flex h-full items-center gap-16">
          <div className="min-w-0 flex-1">
            <Heading slide={slide} mode={mode} edit={edit} size={slide.layout === "split" ? 56 : 62} />
            {slide.bullets.length || mode === "edit" ? (
              <div className="mt-10">
                <Bullets bullets={slide.bullets} size={slide.layout === "split" ? 30 : 34} mode={mode} edit={edit} />
              </div>
            ) : null}
          </div>
          {side ? (
            <div className={cn("shrink-0", slide.layout === "split" ? "w-[560px]" : "w-[480px]")}>
              <Blocks blocks={blocks} mode={mode} visuals={visuals} edit={edit} />
            </div>
          ) : null}
        </div>
      );
  }

  return (
    <div
      ref={ref}
      className={cn("h-full w-full overflow-hidden bg-background px-[88px] py-[68px] text-foreground [--fs:1]", mode === "thumb" && "pointer-events-none select-none", className)}
      data-slide-canvas={slide.layout}
      data-slide-id={slide.id}
    >
      {body}
    </div>
  );
}

/** A slide as a small picture (the rail, the script window's next slide). */
export function SlideThumb({ slide, visuals, event, className }: { slide: CanvasSlide; visuals?: PresentationVisuals | null; event?: { daysOut?: number | null; phase?: string | null } | null; className?: string }) {
  return (
    <SlideFrame className={cn("overflow-hidden rounded-md border border-border bg-background", className)}>
      <SlideCanvas slide={slide} mode="thumb" visuals={visuals} event={event} />
    </SlideFrame>
  );
}

/** The coach's slide as the canvas draws it: private things dimmed, form answers and what was decided filled in. */
export function canvasOf(s: DeckSlide, ctx: { forms: MeetingFormSummary[]; decisions: string[]; commitments: Array<{ owner: "coach" | "athlete"; text: string }> }): CanvasSlide {
  return {
    id: s.id,
    layout: s.layout,
    stage: s.stage ?? null,
    title: s.title,
    subtitle: s.subtitle ?? null,
    bullets: s.bullets.map((b) => ({ id: b.id, text: b.text, kind: b.kind, private: !b.share })),
    blocks: s.blocks.map((b) => {
      const p = !b.share;
      switch (b.kind) {
        case "visual":
          return { id: b.id, kind: "visual", visual: b.visual, private: p };
        case "form_answer": {
          const f = ctx.forms.find((x) => x.formId === b.formId);
          const value = f?.answers.find((a) => a.id === b.questionId)?.value ?? null;
          return { id: b.id, kind: "form_answer", label: b.label, value, private: p };
        }
        case "stat":
          return { id: b.id, kind: "stat", label: b.label, value: b.value, note: b.note ?? null, private: p };
        case "image":
        case "video":
          return { id: b.id, kind: b.kind, url: b.url, caption: b.caption ?? null, private: p };
        case "decisions":
          return { id: b.id, kind: "decisions", items: ctx.decisions.length ? ctx.decisions : null, private: p };
        case "commitments": {
          const items = ctx.commitments.filter((c) => c.owner === b.owner).map((c) => c.text);
          return { id: b.id, kind: "commitments", owner: b.owner, items: items.length ? items : null, private: p };
        }
      }
    }),
    minutes: s.minutes ?? null,
  };
}

