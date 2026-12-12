import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/app-shell";
import { ChatMediaHeader } from "@/components/settings/chat-media-header";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Plus, Star, Pencil, Trash2, Archive, ArchiveRestore, Search, Check, ExternalLink, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { MediaView } from "@/components/media/media-view";
import { listAllGifsAdmin, createGif, updateGif, deleteGif, GIF_CATEGORIES, type ChatGif } from "@/lib/chat-gifs";
import { isKlipyRow, klipyPickRow, type MediaItem, type MediaKind } from "@/lib/media/media";
import { mediaKeys, useMediaConfig } from "@/lib/media/use-media";
import { klipyBrowse, type KlipyConfig } from "@/lib/media/klipy";

/** Settings → Chat media → GIFs. */
export function ChatGifsSettingsPage() {
  return (
    <>
      <ChatMediaHeader active="gifs" />
      <ChatGifsPage embedded />
    </>
  );
}

type FormState = {
  id?: string;
  title: string;
  category: string;
  tags: string;
  media_url: string;
  media_type: string;
  kind: "gif" | "sticker";
  is_featured: boolean;
  active: boolean;
};

const emptyForm = (kind: "gif" | "sticker" = "gif"): FormState => ({
  title: "", category: "Hype", tags: "",
  media_url: "", media_type: kind === "sticker" ? "image/webp" : "image/gif", kind,
  is_featured: false, active: true,
});

type View = "library" | "picks" | "klipy";
type KindFilter = "all" | MediaKind;
type StateFilter = "live" | "featured" | "off" | "archived";

const PARTNER_PANEL = "https://partner.klipy.com/api-keys";

export function ChatGifsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const qc = useQueryClient();
  const config = useMediaConfig(true);
  const connected = !!config.data?.klipyKey;
  const [view, setView] = useState<View>("library");
  const [kind, setKind] = useState<KindFilter>("all");
  const [state, setState] = useState<StateFilter>("live");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<FormState | null>(null);
  const { data: rows = [], isLoading } = useQuery({ queryKey: ["admin-chat-gifs"], queryFn: listAllGifsAdmin });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["admin-chat-gifs"] });
    qc.invalidateQueries({ queryKey: ["chat-gifs"] });
    qc.invalidateQueries({ queryKey: mediaKeys.library });
  };

  const library = useMemo(() => rows.filter((g) => !isKlipyRow(g)), [rows]);
  const picks = useMemo(() => rows.filter((g) => isKlipyRow(g)), [rows]);
  const counts = useMemo(() => ({
    gifs: library.filter((g) => g.kind !== "sticker" && !g.archived).length,
    stickers: library.filter((g) => g.kind === "sticker" && !g.archived).length,
    featured: rows.filter((g) => g.is_featured && g.active && !g.archived).length,
    picks: picks.filter((g) => !g.archived).length,
  }), [rows, library, picks]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (view === "picks" ? picks : library).filter((g) => {
      if (kind !== "all" && (g.kind === "sticker" ? "sticker" : "gif") !== kind) return false;
      if (state === "archived" ? !g.archived : g.archived) return false;
      if (state === "featured" && !(g.is_featured && g.active)) return false;
      if (state === "off" && g.active) return false;
      if (t && ![g.title, g.category, ...(g.tags ?? [])].some((s) => s?.toLowerCase().includes(t))) return false;
      return true;
    }).sort((a, b) => Number(b.is_featured) - Number(a.is_featured) || (a.sort_order ?? 0) - (b.sort_order ?? 0));
  }, [view, picks, library, kind, state, q]);

  const patch = async (g: ChatGif, p: Partial<ChatGif>, done?: string) => {
    // instant on screen, then saved
    qc.setQueryData<ChatGif[]>(["admin-chat-gifs"], (old) => (old ?? []).map((x) => (x.id === g.id ? { ...x, ...p } : x)));
    try {
      await updateGif(g.id, p);
      if (done) toast.success(done);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save");
    }
    refresh();
  };

  const save = async () => {
    if (!editing) return;
    if (!editing.title.trim() || !/^https:\/\//.test(editing.media_url.trim())) {
      toast.error("Add a title and an https:// media link");
      return;
    }
    // its shape, so bubbles and comments draw it without bars
    const size = await measure(editing.media_url.trim());
    const payload: Partial<ChatGif> = {
      ...(size ? { width: size.w, height: size.h } : {}),
      title: editing.title.trim(),
      category: editing.category,
      tags: editing.tags.split(",").map((t) => t.trim()).filter(Boolean),
      media_url: editing.media_url.trim(),
      media_type: editing.media_type,
      kind: editing.kind,
      is_featured: editing.is_featured,
      active: editing.active,
    };
    try {
      if (editing.id) await updateGif(editing.id, payload);
      else await createGif(payload);
      refresh();
      setEditing(null);
      toast.success("Saved");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save");
    }
  };

  const remove = async (g: ChatGif) => {
    if (!window.confirm(`Delete "${g.title}"? Messages that already used it keep it.`)) return;
    try {
      await deleteGif(g.id);
      refresh();
      toast.success("Deleted");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't delete");
    }
  };

  const addButton = view === "library" && (
    <Button onClick={() => setEditing(emptyForm(kind === "sticker" ? "sticker" : "gif"))}>
      <Plus className="mr-2 h-4 w-4" /> Add {kind === "sticker" ? "sticker" : "GIF"}
    </Button>
  );

  return (
    <div className="space-y-4 p-4 sm:p-6">
      {!embedded && (
        <PageHeader title="GIF Library" subtitle="The GIFs and stickers people can send" actions={addButton || undefined} />
      )}

      <ProviderCard config={config.data ?? null} loading={config.isLoading} />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Library GIFs" value={counts.gifs} />
        <Stat label="Library stickers" value={counts.stickers} />
        <Stat label="Featured" value={counts.featured} />
        <Stat label="KLIPY picks" value={counts.picks} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 rounded-full bg-secondary/60 p-1" role="tablist">
          <Seg on={view === "library"} onClick={() => setView("library")}>JF Effect library</Seg>
          <Seg on={view === "picks"} onClick={() => setView("picks")}>KLIPY picks</Seg>
          <Seg on={view === "klipy"} onClick={() => setView("klipy")} disabled={!connected} title={connected ? undefined : "Connect KLIPY first"}>Browse KLIPY</Seg>
        </div>
        {embedded && <div className="ml-auto">{addButton}</div>}
      </div>

      {view === "klipy" ? (
        <KlipyBrowser config={config.data ?? null} picks={picks} onPicked={refresh} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, category, tag" className="h-9 pl-9" />
            </div>
            <Select value={kind} onValueChange={(v) => setKind(v as KindFilter)}>
              <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">GIFs & stickers</SelectItem>
                <SelectItem value="gif">GIFs</SelectItem>
                <SelectItem value="sticker">Stickers</SelectItem>
              </SelectContent>
            </Select>
            <Select value={state} onValueChange={(v) => setState(v as StateFilter)}>
              <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="live">In the picker</SelectItem>
                <SelectItem value="featured">Featured</SelectItem>
                <SelectItem value="off">Turned off</SelectItem>
                <SelectItem value="archived">Archived</SelectItem>
              </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">{shown.length} shown</span>
          </div>

          {view === "picks" && (
            <p className="text-xs text-muted-foreground">
              Picks are links to KLIPY, never copies. They show as "Coach picks" on the picker's GIF and Sticker tabs, kept apart from KLIPY's own results as KLIPY requires.
            </p>
          )}

          {isLoading ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {Array.from({ length: 10 }).map((_, i) => <div key={i} className="aspect-square jf-skeleton rounded-xl bg-muted" />)}
            </div>
          ) : shown.length === 0 ? (
            <Card className="p-8 text-center text-sm text-muted-foreground">
              {view === "picks" ? (connected ? "No picks yet. Open Browse KLIPY and tap Pick on anything." : "Connect KLIPY to pick from its catalogue.") : "Nothing matches."}
            </Card>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {shown.map((g) => (
                <Card key={g.id} className={cn("overflow-hidden", (!g.active || g.archived) && "opacity-60")}>
                  <div className={cn("relative aspect-square", g.kind === "sticker" ? "bg-[repeating-conic-gradient(hsl(var(--muted))_0_25%,transparent_0_50%)] bg-[length:16px_16px]" : "bg-muted")}>
                    <MediaView
                      kind={g.kind === "sticker" ? "sticker" : "gif"}
                      src={g.media_url}
                      preview={g.thumb_url}
                      title={g.title}
                      category={g.category}
                      fill
                      small
                      className={g.kind === "sticker" ? "p-2" : undefined}
                    />
                    <button
                      type="button"
                      onClick={() => patch(g, { is_featured: !g.is_featured })}
                      className="absolute right-1.5 top-1.5 grid h-8 w-8 place-items-center rounded-full bg-background/85 shadow-sm"
                      aria-label={g.is_featured ? "Unfeature" : "Feature"}
                      aria-pressed={g.is_featured}
                      title={g.is_featured ? "Featured: shows first" : "Feature it"}
                    >
                      <Star className={cn("h-4 w-4", g.is_featured ? "fill-warning text-warning" : "text-muted-foreground")} />
                    </button>
                    {g.kind === "sticker" && (
                      <span className="absolute bottom-1.5 left-1.5 rounded bg-background/85 px-1.5 py-0.5 text-[10px] font-semibold">Sticker</span>
                    )}
                  </div>
                  <div className="space-y-1.5 p-2">
                    <div className="truncate text-sm font-medium" title={g.title}>{g.title}</div>
                    <div className="truncate text-[11px] text-muted-foreground">{g.category}{g.archived ? " · Archived" : !g.active ? " · Off" : ""}</div>
                    <div className="flex items-center gap-0.5">
                      {!g.archived && (
                        <Switch
                          checked={g.active}
                          onCheckedChange={(v) => patch(g, { active: v })}
                          aria-label={g.active ? "Turn off" : "Turn on"}
                          className="mr-1 scale-90"
                        />
                      )}
                      {view === "library" && (
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Edit"
                          onClick={() => setEditing({
                            id: g.id, title: g.title, category: g.category, tags: (g.tags ?? []).join(", "),
                            media_url: g.media_url, media_type: g.media_type, kind: g.kind === "sticker" ? "sticker" : "gif",
                            is_featured: g.is_featured, active: g.active,
                          })}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={g.archived ? "Restore" : "Archive"}
                        onClick={() => patch(g, { archived: !g.archived }, g.archived ? "Restored" : "Archived")}
                      >
                        {g.archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                      </Button>
                      <Button size="icon" variant="ghost" className="ml-auto h-8 w-8 text-destructive" aria-label="Delete" onClick={() => remove(g)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editing?.id ? "Edit" : "Add to the library"}</DialogTitle></DialogHeader>
          {editing && (
            <div className="space-y-3">
              {/^https:\/\//.test(editing.media_url) && (
                <div className={cn("mx-auto grid h-32 w-32 place-items-center overflow-hidden rounded-xl", editing.kind === "sticker" ? "bg-[repeating-conic-gradient(hsl(var(--muted))_0_25%,transparent_0_50%)] bg-[length:16px_16px]" : "bg-muted")}>
                  <MediaView kind={editing.kind} src={editing.media_url} fill title={editing.title} />
                </div>
              )}
              <div className="grid gap-1.5">
                <Label>Title</Label>
                <Input value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1.5">
                  <Label>Shows as</Label>
                  <Select value={editing.kind} onValueChange={(v) => setEditing({ ...editing, kind: v === "sticker" ? "sticker" : "gif" })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="gif">GIF</SelectItem>
                      <SelectItem value="sticker">Sticker</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label>Category</Label>
                  <Select value={editing.category} onValueChange={(v) => setEditing({ ...editing, category: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {GIF_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label>Media link</Label>
                <Input value={editing.media_url} onChange={(e) => setEditing({ ...editing, media_url: e.target.value })} placeholder="https://… .gif / .webp / .png" />
                <p className="text-[11px] text-muted-foreground">Stickers need a transparent .webp, .png or .gif. To add from KLIPY, use Browse KLIPY instead.</p>
              </div>
              <div className="grid gap-1.5">
                <Label>Format</Label>
                <Select value={editing.media_type} onValueChange={(v) => setEditing({ ...editing, media_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="image/gif">GIF</SelectItem>
                    <SelectItem value="image/webp">WebP</SelectItem>
                    <SelectItem value="image/png">PNG</SelectItem>
                    <SelectItem value="video/mp4">MP4</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label>Search words (comma-separated)</Label>
                <Input value={editing.tags} onChange={(e) => setEditing({ ...editing, tags: e.target.value })} placeholder="hype, pr, deadlift" />
              </div>
              <div className="flex items-center justify-between">
                <Label>Featured (shows first)</Label>
                <Switch checked={editing.is_featured} onCheckedChange={(v) => setEditing({ ...editing, is_featured: v })} />
              </div>
              <div className="flex items-center justify-between">
                <Label>In the picker</Label>
                <Switch checked={editing.active} onCheckedChange={(v) => setEditing({ ...editing, active: v })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={save}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** A picture's own size (null for a video or a link that won't load). */
function measure(url: string): Promise<{ w: number; h: number } | null> {
  return new Promise((res) => {
    if (typeof Image === "undefined") return res(null);
    const im = new Image();
    const t = setTimeout(() => res(null), 8000);
    im.onload = () => { clearTimeout(t); res(im.naturalWidth && im.naturalHeight ? { w: im.naturalWidth, h: im.naturalHeight } : null); };
    im.onerror = () => { clearTimeout(t); res(null); };
    im.referrerPolicy = "no-referrer";
    im.src = url;
  });
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <Card className="p-3">
      <div className="text-xl font-bold tabular-nums">{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </Card>
  );
}

function Seg({ on, onClick, children, disabled, title }: { on: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean; title?: string }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cn(
        "rounded-full px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40",
        on ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** Is KLIPY connected, and does it answer? One live request, on demand. */
function ProviderCard({ config, loading }: { config: KlipyConfig | null; loading: boolean }) {
  const { user } = useAuth();
  const [check, setCheck] = useState<{ state: "idle" | "checking" | "ok" | "rate_limited" | "error"; detail?: string }>({ state: "idle" });
  const connected = !!config?.klipyKey;
  const run = async () => {
    if (!config || !user) return;
    setCheck({ state: "checking" });
    try {
      const p = await klipyBrowse(config, { kind: "gif", q: "", page: 1, userId: user.id });
      setCheck({ state: "ok", detail: `${p.items.length} trending GIFs returned` });
    } catch (e: any) {
      const m = e?.message ?? "";
      setCheck(m === "rate_limited"
        ? { state: "rate_limited", detail: "Hit KLIPY's limit. A testing key allows 100 requests an hour; request Production in the Partner Panel." }
        : { state: "error", detail: m.startsWith("klipy_4") ? "KLIPY refused the key. Check it in the Partner Panel." : "Couldn't reach KLIPY." });
    }
  };
  useEffect(() => { if (connected && check.state === "idle") void run(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [connected]);

  const badge = loading ? "Checking…" : !connected ? "Not connected" : check.state === "ok" ? "Working" : check.state === "rate_limited" ? "Rate limited" : check.state === "error" ? "Error" : "Connected";
  const tone = !connected || check.state === "error" ? "bg-destructive/10 text-destructive" : check.state === "rate_limited" ? "bg-warning/15 text-warning" : check.state === "ok" ? "bg-success/15 text-success" : "bg-secondary text-muted-foreground";

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">KLIPY: live GIF & sticker search</h2>
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", tone)} data-klipy-status>{badge}</span>
          </div>
          {connected ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {check.detail ?? "Free. People search KLIPY's catalogue right from their device; nothing is copied into your storage."}
              {" "}Safety filter: {config?.contentFilter ?? "medium"}. Block words or searches in the Partner Panel.
            </p>
          ) : (
            <div className="mt-1 space-y-1 text-xs text-muted-foreground">
              <p>Until it's connected, the picker shows your JF Effect library only. To connect (free, about 5 minutes):</p>
              <ol className="list-decimal space-y-0.5 pl-4">
                <li>Sign up at partner.klipy.com and open API Keys.</li>
                <li>Create a platform (Web) and copy its key.</li>
                <li>In Cloudflare → Workers & Pages → jfeffect → Settings → Variables and Secrets, add <code className="rounded bg-muted px-1">KLIPY_API_KEY</code> as a Secret with that key.</li>
                <li>Back here, it shows Working. Then request Production in the Partner Panel (testing keys allow 100 requests an hour).</li>
              </ol>
            </div>
          )}
        </div>
        <div className="flex gap-2">
          {connected && (
            <Button size="sm" variant="outline" onClick={run} disabled={check.state === "checking"}>
              {check.state === "checking" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Test"}
            </Button>
          )}
          <Button size="sm" variant="outline" asChild>
            <a href={PARTNER_PANEL} target="_blank" rel="noopener noreferrer">Partner Panel <ExternalLink className="ml-1 h-3 w-3" /></a>
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** Search KLIPY's catalogue (exactly as KLIPY returns it) and pick items as links. */
function KlipyBrowser({ config, picks, onPicked }: { config: KlipyConfig | null; picks: ChatGif[]; onPicked: () => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [kind, setKind] = useState<MediaKind>("gif");
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [category, setCategory] = useState<string>("Hype");
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const picked = useMemo(() => new Map(picks.map((p) => [p.media_url, p])), [picks]);
  const live = useInfiniteQuery({
    queryKey: [...mediaKeys.browse(kind, q.toLowerCase()), "admin"],
    enabled: !!config?.klipyKey && !!user,
    initialPageParam: 1,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: ({ pageParam }) => klipyBrowse(config!, { kind, q, page: pageParam, userId: user!.id }),
    getNextPageParam: (last, all) => (last.hasNext && all.length < 20 ? all.length + 1 : undefined),
  });
  const items = (live.data?.pages ?? []).flatMap((p) => p.items);

  const togglePick = async (m: MediaItem) => {
    const existing = picked.get(m.url);
    setBusy(m.ref);
    try {
      if (existing) {
        await deleteGif(existing.id);
        toast.success("Removed from picks");
      } else {
        await createGif(klipyPickRow(m, category) as Partial<ChatGif>);
        toast.success("Added to Coach picks");
      }
      onPicked();
      await qc.invalidateQueries({ queryKey: ["admin-chat-gifs"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 rounded-full bg-secondary/60 p-1">
          <Seg on={kind === "gif"} onClick={() => setKind("gif")}>GIFs</Seg>
          <Seg on={kind === "sticker"} onClick={() => setKind("sticker")}>Stickers</Seg>
        </div>
        <div className="relative min-w-[12rem] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={text} onChange={(e) => setText(e.target.value.slice(0, 80))} placeholder="Search KLIPY" className="h-9 pl-9 pr-8" aria-label="Search KLIPY" />
          {text && (
            <button type="button" onClick={() => setText("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground" aria-label="Clear search"><X className="h-4 w-4" /></button>
          )}
        </div>
        <Label className="text-xs text-muted-foreground">Pick into</Label>
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
          <SelectContent>{GIF_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground">{q ? `KLIPY search: "${q}"` : "KLIPY Trending"} · tap Pick to add a link to Coach picks (nothing is downloaded).</p>

      {live.isLoading ? (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 12 }).map((_, i) => <div key={i} className="aspect-square jf-skeleton rounded-lg bg-muted" />)}
        </div>
      ) : live.isError ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          {(live.error as Error)?.message === "rate_limited" ? "KLIPY's hourly limit was hit (testing key). Try again in a minute." : "Couldn't reach KLIPY."}
        </Card>
      ) : items.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">Nothing for "{q}".</Card>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
          {items.map((m, i) => {
            const on = picked.has(m.url);
            return (
              <div key={`${m.ref}-${i}`} className={cn("group relative aspect-square overflow-hidden rounded-lg", kind === "gif" ? "bg-muted" : "bg-secondary/30")} style={{ contentVisibility: "auto", containIntrinsicSize: "auto 140px" } as React.CSSProperties}>
                <MediaView kind={m.kind} src={m.url} preview={m.preview} still={m.still} blur={m.blur} title={m.title} fill small className={kind === "sticker" ? "p-1.5" : undefined} />
                <button
                  type="button"
                  onClick={() => togglePick(m)}
                  disabled={busy === m.ref}
                  className={cn(
                    "absolute bottom-1 right-1 flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-semibold shadow-sm",
                    on ? "bg-foreground text-background" : "bg-background/90 text-foreground",
                  )}
                  aria-pressed={on}
                >
                  {busy === m.ref ? <Loader2 className="h-3 w-3 animate-spin" /> : on ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                  {on ? "Picked" : "Pick"}
                </button>
              </div>
            );
          })}
        </div>
      )}
      {live.hasNextPage && (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" onClick={() => live.fetchNextPage()} disabled={live.isFetchingNextPage}>
            {live.isFetchingNextPage ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Load more"}
          </Button>
        </div>
      )}
      <div className="text-right text-[10px] font-semibold tracking-wide text-muted-foreground">Powered by KLIPY</div>
    </div>
  );
}
