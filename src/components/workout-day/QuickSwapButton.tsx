import { useEffect, useMemo, useRef, useState } from "react";
import { ExerciseDemoVideo } from "@/components/exercise-demo-video";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  Loader2,
  Play,
  X,
  RefreshCw,
  Search,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { applySwap, getSwapImpact, undoExerciseSwap } from "@/lib/quick-swap.functions";
import { typedExerciseTerms } from "@/lib/exercise-search";
import { useAuth } from "@/lib/auth";
import { exerciseScope, pickableExercises } from "@/lib/exercise-ownership";
import { resultsNote, useExerciseSearch } from "@/hooks/use-exercise-search";
import { DescribedMatches } from "@/components/exercise-search/described-matches";
import { HighlightedExerciseName } from "@/components/exercise-search-highlight";
import {
  classifyExercise,
  COMPATIBLE_PATTERNS,
  isDifferentTarget,
  NON_VOLUME_PATTERNS,
  swapScore,
  type MovementPattern,
  type SwapCandidateMeta,
} from "@/lib/exercise-classifier";
import {
  applyMemberSwap,
  getMemberSwapImpact,
} from "@/lib/member-swap.functions";

type ExerciseLite = {
  id: string;
  name: string;
  muscle_group: string | null;
  category: string | null;
  equipment: string | null;
  difficulty: string | null;
  vimeo_embed_url?: string | null;
  youtube_url?: string | null;
  thumbnail_url?: string | null;
  cues?: string | null;
  common_mistakes?: string | null;
  default_measurement_type?: string | null;
  primary_movement_pattern?: string | null;
  muscle_groups?: string[] | null;
  secondary_muscle_groups?: string[] | null;
  counts_toward_volume?: boolean | null;
  exercise_family?: string | null;
  /** Null: the app library's; else whose own it is (theirs, or their coach's). */
  owner_user_id?: string | null;
};

/** A swap's own tag for someone's own exercise, beside its muscles (the app library's has none). */
const SCOPE_TAG = { global: null, mine: "Mine", coach: "Coach" } as const;

const MUSCLE_LABEL: Record<string, string> = {
  chest: "Chest", lats: "Lats", upper_back: "Upper Back", traps: "Traps", front_delts: "Front Delts",
  side_delts: "Side Delts", rear_delts: "Rear Delts", biceps: "Biceps", triceps: "Triceps", forearms: "Forearms",
  quads: "Quads", hamstrings: "Hamstrings", glutes: "Glutes", adductors: "Adductors", calves: "Calves",
  core: "Core", lower_back: "Lower Back",
};

/**
 * Swap metadata: the library's tagged primary/secondary muscles and movement
 * pattern, falling back to the name classifier for anything untagged. This is
 * what decides "same target" — never the legacy free-text muscle_group.
 */
function metaOf(e: ExerciseLite): SwapCandidateMeta {
  const cls = classifyExercise(e.name ?? "", e.category);
  const primary = e.muscle_groups?.length ? e.muscle_groups : cls.primary;
  return {
    // The classifier's fine pattern (hip_abduction vs hip_adduction, chest_fly vs
    // press) beats the DB's coarse one; "other" is no pattern at all.
    pattern: cls.matched ? cls.pattern : (e.primary_movement_pattern && e.primary_movement_pattern !== "other" ? e.primary_movement_pattern : null),
    primary,
    secondary: e.secondary_muscle_groups?.length ? e.secondary_muscle_groups : cls.secondary,
    equipment: e.equipment,
  };
}

function muscleLabel(e: ExerciseLite): string | null {
  const keys = (e.muscle_groups?.length ? e.muscle_groups : metaOf(e).primary).filter((k) => k !== "other");
  const labels = keys.map((k) => MUSCLE_LABEL[k] ?? k).slice(0, 2);
  return labels.length ? labels.join(", ") : e.muscle_group;
}

type RankedSuggestion = { ex: ExerciseLite; reason: string };

function tokenize(s: string | null | undefined): string[] {
  if (!s) return [];
  return s
    .toLowerCase()
    .split(/[,/&·\-]+|\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3);
}

const KEYWORD_STOPWORDS = new Set([
  "the", "and", "with", "for", "bar", "barbell", "dumbbell", "machine",
  "cable", "band", "bodyweight", "single", "double", "left", "right",
  "front", "back", "side", "view", "competition", "high", "low", "wide",
  "narrow", "close", "grip", "stance", "alternating", "alternate",
]);

function distinctiveKeyword(name: string): string | null {
  const toks = tokenize(name).filter((t) => !KEYWORD_STOPWORDS.has(t));
  return toks[toks.length - 1] ?? null;
}

/**
 * Movement-pattern synonym groups. When the source exercise's name (or
 * primary_movement_pattern) matches one of `keywords`, we treat every
 * `synonyms` entry as an equally valid alternate — so Leg Press finds
 * Hack/Pendulum/Belt Squat even though the library has no shared
 * `category` or muscle metadata to tie them together.
 */
const MOVEMENT_GROUPS: { label: string; keywords: string[]; synonyms: string[] }[] = [
  { label: "Machine squat / leg press",
    keywords: ["leg press","hack squat","pendulum squat","belt squat","smith squat"],
    synonyms: ["leg press","hack squat","pendulum squat","belt squat","smith squat"] },
  { label: "Squat",
    keywords: ["back squat","front squat","goblet squat","safety bar squat","competition squat","paused squat","box squat","tempo squat"],
    synonyms: ["squat"] },
  { label: "Lunge / split squat",
    keywords: ["lunge","split squat","bulgarian","step-up","step up"],
    synonyms: ["lunge","split squat","bulgarian","step-up","step up"] },
  { label: "Hip hinge",
    keywords: ["deadlift","romanian deadlift","rdl","stiff leg","good morning","hip thrust","glute bridge","back extension","45 extension","hyperextension"],
    synonyms: ["deadlift","rdl","romanian","good morning","hip thrust","glute bridge","extension"] },
  { label: "Horizontal row",
    keywords: ["chest supported row","cable row","dumbbell row","barbell row","seal row","pendlay row","t-bar row","tbar row","machine row","seated row","bent over row","bent-over row","meadows row"],
    synonyms: ["row"] },
  { label: "Vertical pull",
    keywords: ["pull-up","pull up","pullup","chin-up","chin up","chinup","lat pulldown","pulldown"],
    synonyms: ["pull-up","pull up","pullup","chin","pulldown","lat pull"] },
  { label: "Horizontal push",
    keywords: ["bench press","push-up","push up","pushup","dumbbell press","db press","machine chest press","chest press","incline press","decline press","floor press","pec deck","cable fly","chest fly"],
    synonyms: ["bench","press","push-up","push up","pushup","chest press","fly","pec deck"] },
  { label: "Overhead press",
    keywords: ["overhead press","ohp","shoulder press","military press","seated press","arnold press","landmine press"],
    synonyms: ["overhead","shoulder press","military","ohp"] },
  { label: "Side delt",
    keywords: ["lateral raise","side raise","cable lateral","db lateral","y raise"],
    synonyms: ["lateral raise","side raise","y raise"] },
  { label: "Rear delt",
    keywords: ["rear delt","reverse fly","face pull","rear fly"],
    synonyms: ["rear delt","reverse fly","face pull","rear fly"] },
  { label: "Biceps",
    keywords: ["curl","hammer curl","preacher curl","incline curl","spider curl","ez curl","cable curl","drag curl","bayesian"],
    synonyms: ["curl","biceps"] },
  { label: "Triceps",
    keywords: ["pushdown","tricep extension","triceps extension","skull crusher","skullcrusher","jm press","close grip bench","dip","overhead extension","kickback"],
    synonyms: ["tricep","pushdown","skull crusher","jm press","dip","kickback","extension"] },
  { label: "Calf",
    keywords: ["calf raise","standing calf","seated calf","donkey calf"],
    synonyms: ["calf"] },
  { label: "Adductor / Copenhagen",
    keywords: ["copenhagen","adductor","adduction","groin"],
    synonyms: ["copenhagen","adductor","adduction","groin","side plank"] },
  { label: "Abductor",
    keywords: ["abductor","abduction","banded walk","monster walk","clamshell","fire hydrant"],
    synonyms: ["abductor","abduction","banded walk","monster walk","clam","fire hydrant"] },
  { label: "Side plank / oblique",
    keywords: ["side plank","oblique","copenhagen","windshield wiper","russian twist"],
    synonyms: ["side plank","oblique","copenhagen","windshield wiper","russian twist"] },
  { label: "Plank / anti-extension",
    keywords: ["plank","ab wheel","rollout","dead bug","hollow"],
    synonyms: ["plank","ab wheel","rollout","dead bug","hollow"] },
  { label: "Hamstring curl",
    keywords: ["leg curl","hamstring curl","nordic","slider curl"],
    synonyms: ["leg curl","hamstring curl","nordic"] },
  { label: "Quad isolation",
    keywords: ["leg extension","sissy squat","cyclist squat"],
    synonyms: ["leg extension","sissy","cyclist"] },
];

function matchMovementGroups(src: ExerciseLite): typeof MOVEMENT_GROUPS {
  const haystack = `${src.name ?? ""} ${src.primary_movement_pattern ?? ""}`.toLowerCase();
  return MOVEMENT_GROUPS.filter((g) => g.keywords.some((k) => haystack.includes(k)));
}

/** Coarse equipment family so "Machine" ≈ "Leg press" ≈ "Cable machine". */
function equipmentFamily(equipment: string | null | undefined): string {
  const eq = (equipment ?? "").toLowerCase();
  if (!eq) return "unknown";
  if (/bodyweight/.test(eq)) return "bodyweight";
  if (/barbell/.test(eq)) return "barbell";
  if (/dumbbell/.test(eq)) return "dumbbell";
  if (/kettlebell/.test(eq)) return "kettlebell";
  if (/band/.test(eq)) return "band";
  if (/cable/.test(eq)) return "cable";
  if (/smith|hack|pendulum|leg press|belt squat|machine|pec deck/.test(eq)) return "machine";
  return "other";
}

// eslint-disable-next-line react-refresh/only-export-components -- exported for tests
export function rankSuggestions(src: ExerciseLite, pool: ExerciseLite[]): RankedSuggestion[] {
  const cand = pool.filter((e) => e.id !== src.id);
  const byName = (a: ExerciseLite, b: ExerciseLite) =>
    (a.name ?? "").toLowerCase().localeCompare((b.name ?? "").toLowerCase());
  const srcMeta = metaOf(src);
  const srcGroups = matchMovementGroups(src);
  const srcGroupKey = new Set(srcGroups.map((g) => g.label));
  const inSameGroup = (e: ExerciseLite) => {
    if (srcGroupKey.size === 0) return false;
    const groups = matchMovementGroups(e);
    return groups.some((g) => srcGroupKey.has(g.label));
  };
  const srcFamily = equipmentFamily(src.equipment);
  const sameFamily = (e: ExerciseLite) => equipmentFamily(e.equipment) === srcFamily && srcFamily !== "unknown";
  const sameTracking = (e: ExerciseLite) =>
    !!src.default_measurement_type &&
    e.default_measurement_type === src.default_measurement_type;

  // Stretches / cardio are never a substitute for a training exercise.
  const isTraining = (e: ExerciseLite, m: SwapCandidateMeta) =>
    e.counts_toward_volume !== false && !NON_VOLUME_PATTERNS.includes(m.pattern as MovementPattern);
  const srcTraining = isTraining(src, srcMeta);
  const srcKeyword = distinctiveKeyword(src.name);
  const srcPrimary = srcMeta.primary.filter((m) => m !== "other");
  const compatiblePattern = (p: string | null) =>
    !!srcMeta.pattern &&
    !!p &&
    (p === srcMeta.pattern || !!COMPATIBLE_PATTERNS[srcMeta.pattern as MovementPattern]?.includes(p as MovementPattern));

  // Score every candidate on what actually makes a substitute: same movement
  // pattern + same primary muscles (swapScore), then curated synonyms, the
  // same equipment family and the same tracking type as tie-breakers.
  const scored = cand.flatMap((e) => {
    const m = metaOf(e);
    if (srcTraining && !isTraining(e, m)) return [];
    const base = swapScore(srcMeta, m);
    const samePattern = !!srcMeta.pattern && m.pattern === srcMeta.pattern;
    // Shares the source's key movement word ("plank", "pushdown"): breaks ties
    // so Side Plank variants beat oblique crunches for a Side Plank.
    const sameWord = !!srcKeyword && (e.name ?? "").toLowerCase().includes(srcKeyword);
    const score = base + (inSameGroup(e) ? 15 : 0) + (sameFamily(e) ? 8 : 0) + (sameTracking(e) ? 4 : 0) + (sameWord ? 5 : 0);
    const reason = samePattern && sameFamily(e)
      ? "Same pattern · same equipment"
      : samePattern
        ? "Same pattern"
        : inSameGroup(e)
          ? "Same movement"
          : base >= 40
            ? "Same muscles"
            : "Similar";
    // Its main muscle is one of the source's main muscles (Cossack squat for a
    // Copenhagen) — unlike a back squat, which only lists adductors third.
    const dominant = srcPrimary.includes(m.primary[0]);
    return [{ e, score, base, different: isDifferentTarget(srcMeta, m), reason, related: dominant || compatiblePattern(m.pattern) }];
  });
  scored.sort((a, b) => b.score - a.score || byName(a.e, b.e));
  // Real substitutes first, then close relatives. An untagged source has no
  // muscles to compare, so it falls back to curated / equipment matches.
  const known = srcPrimary.length > 0 || !!srcMeta.pattern;
  const good = scored.filter((x) => !x.different && x.base >= 25);
  const rest = scored.filter((x) => !good.includes(x) && (known ? x.related : x.score >= 20));
  return [...good, ...rest].slice(0, 16).map((x) => ({ ex: x.e, reason: x.reason }));
}

/** Map equipment chip → predicate over an exercise's free-text equipment field. */
const EQUIPMENT_CHIPS = [
  "Best Match",
  "Full Gym",
  "Home Gym",
  "Dumbbells",
  "Machines",
  "Bodyweight",
  "No Barbell",
] as const;
type EquipmentChip = (typeof EQUIPMENT_CHIPS)[number];

function matchesChip(chip: EquipmentChip, equipment: string | null): boolean {
  if (chip === "Best Match") return true;
  const eq = (equipment ?? "").toLowerCase();
  switch (chip) {
    case "Full Gym":
      return true; // anything's available in a full gym
    case "Home Gym":
      return /dumbbell|bodyweight|band|kettlebell/.test(eq);
    case "Dumbbells":
      return /dumbbell/.test(eq);
    case "Machines":
      return /machine|smith|pendulum|hack|leg press|cable/.test(eq);
    case "Bodyweight":
      return /bodyweight/.test(eq);
    case "No Barbell":
      return !/barbell/.test(eq);
  }
}

const SELECT_COLS = "id,name,muscle_group,category,equipment,difficulty,vimeo_embed_url,youtube_url,thumbnail_url,cues,common_mistakes,default_measurement_type,primary_movement_pattern,muscle_groups,secondary_muscle_groups,counts_toward_volume,exercise_family,owner_user_id";
const PAGE_SIZE = 20;
const LIBRARY_FETCH_PAGE_SIZE = 1000;

async function fetchEligibleExerciseLibrary(): Promise<ExerciseLite[]> {
  const rows: ExerciseLite[] = [];
  for (let from = 0; ; from += LIBRARY_FETCH_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("exercises")
      .select(SELECT_COLS)
      .eq("archived", false)
      .order("name")
      .order("id")
      .range(from, from + LIBRARY_FETCH_PAGE_SIZE - 1);
    if (error) throw error;
    const pageRows = (data ?? []) as ExerciseLite[];
    rows.push(...pageRows);
    if (pageRows.length < LIBRARY_FETCH_PAGE_SIZE) return rows;
  }
}

function ExerciseRowCard({
  ex,
  reason,
  onSelect,
  highlightTokens = [],
  typedTerms = [],
}: {
  ex: ExerciseLite;
  reason?: string;
  onSelect: () => void;
  highlightTokens?: readonly string[];
  typedTerms?: readonly string[];
}) {
  const [playing, setPlaying] = useState(false);
  const { user } = useAuth();
  const meta = [SCOPE_TAG[exerciseScope(ex, user?.id)], muscleLabel(ex), ex.equipment].filter(Boolean).join(" · ");
  // The demo plays on a tap of its own play button, with sound (an iOS
  // autoplay inside the preview is always muted).
  const demoUrl = [ex.vimeo_embed_url, ex.youtube_url].find((u) => typeof u === "string" && u.trim()) ?? null;
  const hasVideo = !!demoUrl;
  const cues = (ex.cues ?? "").trim();
  const mistakes = (ex.common_mistakes ?? "").trim();

  return (
    <div className="rounded-md border border-border bg-card">
      <div className="flex items-center justify-between gap-2 py-1 pl-1 pr-3">
        {/* The whole row picks it (a tap on the name is the natural one); Use
            stays for anyone looking for a button. */}
        <button
          type="button"
          onClick={onSelect}
          className="min-w-0 flex-1 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted/50 active:bg-muted"
          data-swap-pick={ex.id}
        >
          <div className={highlightTokens.length ? "line-clamp-2 text-sm font-medium" : "truncate text-sm font-medium"}>
            <HighlightedExerciseName text={ex.name} terms={highlightTokens} />
          </div>
          {reason && <div className="mt-0.5 text-[11px] font-medium text-muted-foreground"><HighlightedExerciseName text={reason} terms={typedTerms} /></div>}
          {meta && <div className="mt-0.5 truncate text-[11px] text-muted-foreground"><HighlightedExerciseName text={meta} terms={typedTerms} /></div>}
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          {hasVideo && (
            <Button
              size="sm"
              variant="outline"
              className="h-8 w-8 p-0"
              onClick={(e) => { e.stopPropagation(); setPlaying((p) => !p); }}
              aria-label={playing ? `Hide ${ex.name} video` : `Play ${ex.name} video`}
              aria-pressed={playing}
            >
              {playing ? <X className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            </Button>
          )}
          <Button size="sm" variant="secondary" className="h-8 px-2.5 text-xs" onClick={onSelect} tabIndex={-1} aria-hidden="true">
            Use
          </Button>
        </div>
      </div>
      {playing && hasVideo && (
        <div className="border-t border-border px-3 pb-3 pt-2">
          <ExerciseDemoVideo url={demoUrl as string} title={`${ex.name} demonstration`} className="rounded-md border-0" />
          {(cues || mistakes) && (
            <div className="mt-2 space-y-1.5 text-[12px] leading-snug">
              {cues && (
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">Cues</div>
                  <div className="whitespace-pre-line text-foreground/90">{cues}</div>
                </div>
              )}
              {mistakes && (
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400">Avoid</div>
                  <div className="whitespace-pre-line text-foreground/90">{mistakes}</div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type ViewMode = "suggestions" | "search" | "warning" | "scope";

/**
 * Shared Quick Swap entry point used by every exercise row in
 * WorkoutDayView (both coaching clients and membership users).
 */
export function QuickSwapButton({
  rowId,
  exerciseId,
  exerciseName,
  muscleGroup,
  category,
  equipment,
  difficulty,
  swapContext,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
  loggedSets = 0,
  onAddInstead,
}: {
  rowId: string;
  exerciseId: string | null;
  exerciseName: string;
  muscleGroup?: string | null;
  category?: string | null;
  equipment?: string | null;
  difficulty?: string | null;
  /**
   * Where to persist the swap. Defaults to the coaching-client path
   * (writes to `pl_exercise_rows`). When the calling row belongs to a
   * member workout, pass `{ kind: "member", enrollmentId, weekIndex,
   * dayIndex, exerciseIndex }` so the swap is stored in
   * `member_exercise_swaps` and survives refresh.
   */
  swapContext?:
    | { kind: "client" }
    | {
        kind: "member";
        enrollmentId: string;
        weekIndex: number;
        dayIndex: number;
        exerciseIndex: number;
      };
  /** Optional controlled mode used by the logger's lazy user-intent boundary. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Hide the built-in trigger when an outer lazy boundary owns the first tap. */
  hideTrigger?: boolean;
  /** Sets already saved on this exercise today: they keep it, so today's swap becomes an add. */
  loggedSets?: number;
  /** Add the pick to today's workout (after this exercise) instead of swapping it. */
  onAddInstead?: (exercise: { id: string; name: string; muscle_group: string | null; equipment: string | null; category: string | null }) => Promise<void>;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = onOpenChange ?? setUncontrolledOpen;
  const [mode, setMode] = useState<ViewMode>("suggestions");
  const [pending, setPending] = useState<ExerciseLite | null>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [chip, setChip] = useState<EquipmentChip>("Best Match");
  const query = search.trim();
  const qc = useQueryClient();
  const isMember = swapContext?.kind === "member";
  const getImpactFnClient = useServerFn(getSwapImpact);
  const applySwapFnClient = useServerFn(applySwap);
  const undoSwapFn = useServerFn(undoExerciseSwap);
  const getImpactFnMember = useServerFn(getMemberSwapImpact);
  const applySwapFnMember = useServerFn(applyMemberSwap);

  // Reset state every time the sheet opens.
  useEffect(() => {
    if (open) {
      setMode("suggestions");
      setPending(null);
      setSearch("");
      setPage(0);
      setChip("Best Match");
    }
  }, [open]);

  useEffect(() => {
    setPage(0);
  }, [query, chip]);

  // Focus once, on the frame after entering search mode. Radix's own
  // open-autofocus has already settled by then, so the keyboard opens a
  // single time and the input keeps focus between keystrokes.
  useEffect(() => {
    if (!open || mode !== "search") return;
    const raf = requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open, mode]);


  const srcMetaRef = useRef<SwapCandidateMeta | null>(null);
  const {
    data: suggestions = [],
    isLoading,
    isError,
    error: suggestionsError,
    refetch: refetchSuggestions,
  } = useQuery({
    queryKey: ["quick-swap-suggestions", exerciseId, muscleGroup, category, difficulty, equipment, exerciseName],
    enabled: open && !!exerciseId,
    staleTime: 5 * 60_000,
    retry: 1,
    queryFn: async () => {
      if (!exerciseId) return [] as RankedSuggestion[];
      let src: ExerciseLite = {
        id: exerciseId,
        name: exerciseName,
        muscle_group: muscleGroup ?? null,
        category: category ?? null,
        equipment: equipment ?? null,
        difficulty: difficulty ?? null,
      };

      // Pull authoritative source metadata so ranking has the full
      // picture (default_measurement_type, primary_movement_pattern,
      // canonical muscle_group string) even when the row only carried
      // an exerciseId.
      const { data: srcRow } = await supabase
        .from("exercises")
        .select(SELECT_COLS)
        .eq("id", exerciseId)
        .maybeSingle();
      if (srcRow) src = { ...src, ...(srcRow as ExerciseLite), id: exerciseId, name: srcRow.name ?? exerciseName };

      const pool = new Map<string, ExerciseLite>();
      const ingest = (rows: ExerciseLite[] | null | undefined) => {
        for (const r of rows ?? []) if (r.id !== exerciseId) pool.set(r.id, r);
      };

      // Tier 0: pull every exercise whose name matches a synonym of any
      // movement group the source belongs to. This is what makes
      // Leg Press → Hack/Pendulum/Belt Squat work even with no shared
      // category. PostgREST's .or() needs ilike.*pattern* and commas
      // would split values, so issue parallel queries instead.
      const srcGroups = matchMovementGroups(src);
      const synonyms = Array.from(
        new Set(srcGroups.flatMap((g) => g.synonyms.map((s) => s.toLowerCase()))),
      );
      if (synonyms.length > 0) {
        const results = await Promise.all(
          synonyms.map((syn) =>
            supabase
              .from("exercises")
              .select(SELECT_COLS)
              .eq("archived", false)
              .ilike("name", `%${syn}%`)
              .neq("id", exerciseId)
              .limit(40)
              .then((r) => (r.error ? [] : ((r.data ?? []) as ExerciseLite[]))),
          ),
        );
        for (const rows of results) ingest(rows);
      }

      // Tier 1: same category — still the strongest signal when the
      // movement-group net misses (e.g. "Abdominals" catches a lot).
      if (src.category) {
        const { data, error } = await supabase
          .from("exercises")
          .select(SELECT_COLS)
          .eq("archived", false)
          .eq("category", src.category)
          .neq("id", exerciseId)
          .limit(60);
        if (error) throw error;
        ingest(data as ExerciseLite[]);
      }

      // Tier 1b: same primary muscles (tagged library), so a good substitute is
      // found even when names and categories share nothing.
      const srcPrimary = metaOf(src).primary.filter((m) => m !== "other");
      if (srcPrimary.length) {
        const { data } = await supabase
          .from("exercises")
          .select(SELECT_COLS)
          .eq("archived", false)
          .overlaps("muscle_groups", srcPrimary)
          .neq("id", exerciseId)
          .limit(200);
        ingest((data ?? []) as ExerciseLite[]);
      }
      srcMetaRef.current = metaOf(src);

      // Tier 2: keyword fallback on the distinctive movement noun
      const kw = distinctiveKeyword(src.name);
      if (kw && pool.size < 24) {
        const { data, error } = await supabase
          .from("exercises")
          .select(SELECT_COLS)
          .eq("archived", false)
          .ilike("name", `%${kw}%`)
          .neq("id", exerciseId)
          .limit(60);
        if (error) throw error;
        ingest(data as ExerciseLite[]);
      }

      return rankSuggestions(src, Array.from(pool.values()));
    },
  });

  // Which equipment chips actually yield results — only those render.
  const availableChips = useMemo<EquipmentChip[]>(() => {
    if (suggestions.length === 0) return ["Best Match"];
    return EQUIPMENT_CHIPS.filter((c) =>
      c === "Best Match" || suggestions.some((s) => matchesChip(c, s.ex.equipment)),
    );
  }, [suggestions]);

  const filteredSuggestions = useMemo(
    () => suggestions.filter((s) => matchesChip(chip, s.ex.equipment)),
    [suggestions, chip],
  );

  // The searchable pool is fetched once per sheet session and cached, so
  // keystrokes never hit the network — ranking happens locally and feels
  // instant on mobile.
  const { data: readPool = [], isFetching: isPoolLoading, isError: poolFailed, refetch: refetchSearchPool } = useQuery({
    queryKey: ["exercise-search-pool"],
    enabled: open && mode === "search",
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    queryFn: fetchEligibleExerciseLibrary,
  });
  // the app library, their own and (for a client) their coach's: a coach or admin
  // reads other coaches' exercises to show programs, never to pick them
  const { user: me, role: myRole } = useAuth();
  const searchPool = useMemo(
    () => pickableExercises(readPool, me?.id, myRole === "admin" || myRole === "coach") as ExerciseLite[],
    [readPool, me?.id, myRole],
  );

  // Realtime keeps an open picker current. Refresh on each deliberate entry
  // to Search All Exercises as a fallback after background/mobile disconnects.
  useEffect(() => {
    if (open && mode === "search") void refetchSearchPool();
  }, [open, mode, refetchSearchPool]);

  // Active text search always ranks the complete eligible library. The
  // browsing-only Best Match/equipment chips never restrict this pool.
  const { local: searchOutcome, described, describeState } = useExerciseSearch(searchPool, search, {
    excludeId: exerciseId,
    limit: 300,
    describe: open && mode === "search" && searchPool.length > 0,
  });
  const typedTerms = typedExerciseTerms(searchOutcome?.parsed);
  const describedIds = useMemo(() => new Set(described.map((d) => d.exercise.id)), [described]);
  const searchRows = (searchOutcome?.results ?? []).filter((r) => !describedIds.has(r.exercise.id));
  const searchTotal = searchRows.length;
  // Cumulative windowing — "Show more" appends instead of paging, so the
  // result list never jumps under the sticky search header.
  const pagedRows = searchRows.slice(0, (page + 1) * PAGE_SIZE);

  const isSearching = isPoolLoading && searchPool.length === 0;

  const startSelect = (ex: ExerciseLite) => {
    setPending(ex);
    // Warn only when the pick trains a genuinely different target (no shared
    // primary muscle, or opposite hip action like abduction vs adduction).
    const srcMeta = srcMetaRef.current;
    const diff = srcMeta
      ? isDifferentTarget(srcMeta, metaOf(ex))
      : !!(category && ex.category && ex.category !== category);
    setMode(diff ? "warning" : "scope");
  };

  // Pull "how many future workouts" for the scope step.
  const { data: impact, isLoading: impactLoading } = useQuery({
    queryKey: ["quick-swap-impact", rowId, isMember],
    enabled: open && mode === "scope" && !!pending,
    staleTime: 30_000,
    queryFn: async () => {
      if (isMember && swapContext && swapContext.kind === "member") {
        return getImpactFnMember({
          data: {
            enrollmentId: swapContext.enrollmentId,
            weekIndex: swapContext.weekIndex,
            dayIndex: swapContext.dayIndex,
            exerciseIndex: swapContext.exerciseIndex,
          },
        });
      }
      return getImpactFnClient({ data: { rowId } });
    },
  });

  const [adding, setAdding] = useState(false);
  const addInstead = async (ex: ExerciseLite) => {
    if (!onAddInstead) return;
    setAdding(true);
    try {
      await onAddInstead({ id: ex.id, name: ex.name, muscle_group: ex.muscle_group ?? null, equipment: ex.equipment ?? null, category: ex.category ?? null });
      setOpen(false);
    } catch {
      // the add says what went wrong itself
    } finally {
      setAdding(false);
    }
  };
  // Today's sets are logged: today stays, so the only "today" is adding it.
  const todayLogged = loggedSets > 0 || !!(impact as any)?.todayLogged;

  const swapMutation = useMutation({
    mutationFn: async (vars: { newExerciseId: string; scope: "today" | "future" }) => {
      if (isMember && swapContext && swapContext.kind === "member") {
        return applySwapFnMember({
          data: {
            enrollmentId: swapContext.enrollmentId,
            weekIndex: swapContext.weekIndex,
            dayIndex: swapContext.dayIndex,
            exerciseIndex: swapContext.exerciseIndex,
            newExerciseId: vars.newExerciseId,
            scope: vars.scope,
          },
        });
      }
      return applySwapFnClient({ data: { rowId, ...vars } });
    },
    onSuccess: (res: { count: number; keptToday?: boolean; undoToken?: string | null; notesNeedReview?: boolean; skipped?: number }, vars) => {
      setOpen(false);
      const refresh = () => qc.invalidateQueries({
        predicate: (q) => typeof q.queryKey[0] === "string" && (
          q.queryKey[0].startsWith("pl-") || q.queryKey[0] === "quick-swap-impact"
        ),
      });
      void refresh();
      if (!res.count) {
        toast.info("No eligible workouts changed");
        return;
      }
      const summary = vars.scope === "future"
        ? `Swapped in ${res.count} workout${res.count === 1 ? "" : "s"}`
        : "Swapped for today";
      const description = [res.keptToday && "Today’s logged work was kept.", res.notesNeedReview && "Old cues are held for coach review.", !!res.skipped && `${res.skipped} changed or unavailable rows were skipped.`].filter(Boolean).join(" ");
      const token = res.undoToken;
      toast.success(summary, {
        description,
        ...(token && {
          id: `exercise-swap:${rowId}`,
          action: { label: "Undo", onClick: async () => {
            try {
              const result = await undoSwapFn({ data: { token } });
              void refresh();
              if (result.skipped) {
                toast.warning(result.restored ? "Swap partly undone" : "Swap could not be undone", {
                  description: `${result.skipped} exercise rows changed or now have logged work.`,
                });
              } else {
                toast.success("Exercise swap undone");
              }
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Couldn’t undo the swap");
            }
          } },
        }),
      });
    },
    onError: (err: any) => {
      toast.error(err?.message ?? "Swap failed");
    },
  });

  

  return (
    <>
      {!hideTrigger && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setOpen(true)}
          className="h-7 rounded-full px-2.5 text-xs"
          aria-label={`Quick swap ${exerciseName}`}
        >
          <ArrowLeftRight className="mr-1 h-3 w-3" /> Swap
        </Button>
      )}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          hideCloseButton
          className="flex flex-col gap-0 overflow-hidden p-0"
          style={{
            // Size off the *visual* viewport so the iOS keyboard shrinks the
            // sheet instead of hiding it, and lift the sheet above the
            // keyboard inset. Falls back to dvh when the vars are unset.
            height: mode === "search"
              ? "min(88dvh, calc(var(--vv-h, 100dvh) - env(safe-area-inset-top) - 1rem))"
              : undefined,
            maxHeight: "min(88dvh, calc(var(--vv-h, 100dvh) - env(safe-area-inset-top) - 1rem))",
            bottom: "var(--keyboard-inset, 0px)",
          }}
        >
          <div className="shrink-0 border-b border-border bg-background px-4 pb-3 pt-4">
            <SheetHeader className="min-h-0 pl-0 text-left">
              <SheetTitle className="truncate text-base">{exerciseName}</SheetTitle>
              <SheetDescription className="text-xs">
                {mode === "search"
                  ? "Search all exercises."
                  : mode === "warning"
                  ? "Confirm different target."
                  : mode === "scope"
                  ? "Just today, or your program too."
                  : "Pick an alternate exercise."}
              </SheetDescription>
            </SheetHeader>
            {mode === "search" && (
              <div className="mt-3 flex items-center gap-2">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-10 w-10 shrink-0"
                  onClick={() => setMode("suggestions")}
                  aria-label="Back to suggestions"
                >
                  <ArrowLeft className="h-4 w-4" />
                </Button>
                <Input
                  ref={searchInputRef}
                  type="search"
                  inputMode="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label="Search exercises"
                  name="exercise-search"
                  placeholder="Search or describe an exercise…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.preventDefault();
                  }}
                  /* 16px min font-size prevents iOS Safari auto-zoom. */
                  className="h-11 text-base"
                />
              </div>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2">


          {mode === "suggestions" && (
            <div className="mt-4 space-y-2">
              <Button
                variant="outline"
                className="w-full"
                onClick={() => setMode("search")}
              >
                <Search className="mr-2 h-4 w-4" /> Search All Exercises
              </Button>
              {!exerciseId && (
                <p className="text-sm text-muted-foreground">
                  This program row uses a legacy exercise name. Search the Exercise Library to swap it; your selection will link the row to the canonical exercise automatically.
                </p>
              )}
              {exerciseId && isLoading && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Finding alternates…
                </div>
              )}
              {exerciseId && !isLoading && isError && (
                <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive">
                  <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                  <div className="flex-1 text-xs">
                    <strong className="block">Couldn't load alternates</strong>
                    {(suggestionsError as Error)?.message ?? "Network error"}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => refetchSuggestions()}
                  >
                    <RefreshCw className="mr-1 h-3 w-3" /> Retry
                  </Button>
                </div>
              )}

              {exerciseId && !isLoading && !isError && suggestions.length > 0 && availableChips.length > 1 && (
                <div className="flex flex-wrap gap-1.5 pb-1">
                  {availableChips.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setChip(c)}
                      className={
                        "rounded-full border px-2.5 py-0.5 text-[11px] transition-colors " +
                        (chip === c
                          ? "border-foreground bg-foreground text-background"
                          : "border-border bg-card text-muted-foreground hover:text-foreground")
                      }
                    >
                      {c}
                    </button>
                  ))}
                </div>
              )}

              {exerciseId && !isLoading && !isError && suggestions.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No close alternates found. Try Search All Exercises below.
                </p>
              )}
              {exerciseId && !isLoading && !isError && suggestions.length > 0 && filteredSuggestions.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No alternates match "{chip}". Pick another filter.
                </p>
              )}
              {filteredSuggestions.map(({ ex, reason }) => (
                <ExerciseRowCard key={ex.id} ex={ex} reason={reason} onSelect={() => startSelect(ex)} />
              ))}
            </div>
          )}

          {mode === "search" && (
            <div className="mt-3 space-y-2 pb-2">
              {query.length < 2 && (
                <p className="px-1 text-xs text-muted-foreground">Type at least 2 characters.</p>
              )}
              {query.length >= 2 && isSearching && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Searching…
                </div>
              )}
              {query.length >= 2 && poolFailed && !isSearching && searchPool.length === 0 && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                  Couldn’t load the exercise library.
                  <Button variant="outline" size="sm" onClick={() => void refetchSearchPool()}>Retry</Button>
                </div>
              )}
              {query.length >= 2 && (!poolFailed || searchPool.length > 0) && !isSearching && searchTotal === 0 && described.length === 0 && describeState !== "loading" && (
                <p className="text-sm text-muted-foreground">No matches.</p>
              )}
              {query.length >= 2 && (
                <DescribedMatches
                  state={describeState}
                  matches={described}
                  renderRow={(m, hint) => (
                    <ExerciseRowCard ex={m.exercise} reason={hint} highlightTokens={typedTerms} typedTerms={typedTerms} onSelect={() => startSelect(m.exercise)} />
                  )}
                />
              )}
              {resultsNote(searchOutcome, described.length) && searchTotal > 0 && (
                <p className="px-1 text-xs text-muted-foreground">{resultsNote(searchOutcome, described.length)}</p>
              )}
              {pagedRows.map(({ exercise: ex, reason, highlights }) => (
                <ExerciseRowCard
                  key={ex.id}
                  ex={ex}
                  reason={reason}
                  highlightTokens={highlights}
                  typedTerms={typedTerms}
                  onSelect={() => startSelect(ex)}
                />
              ))}

              {searchTotal > pagedRows.length && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={() => setPage((p) => p + 1)}
                >
                  Show more ({searchTotal - pagedRows.length} more)
                </Button>
              )}
            </div>
          )}


          {mode === "warning" && pending && (
            <div className="mt-4 space-y-3">
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                <div className="text-xs">
                  <strong className="block">Different target</strong>
                  This exercise targets a different muscle group or category. Continue anyway?
                </div>
              </div>
              <ExerciseRowCard ex={pending} onSelect={() => setMode("scope")} />
              <Button variant="ghost" className="w-full" onClick={() => setMode("suggestions")}>
                <ArrowLeft className="mr-2 h-4 w-4" /> Back
              </Button>
            </div>
          )}

          {mode === "scope" && pending && (
            // One tap: today only, or today and the rest of this block. Sets
            // already logged today stay on the exercise they were logged as.
            <div className="mt-4 space-y-3" data-swap-scope>
              <div className="rounded-lg border border-border bg-card px-3 py-2">
                <div className="text-xs text-muted-foreground">New exercise</div>
                <div className="mt-0.5 truncate text-sm font-semibold">{pending.name}</div>
              </div>
              {todayLogged && (
                <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground" data-swap-logged>
                  You've logged {loggedSets > 0 ? `${loggedSets} set${loggedSets === 1 ? "" : "s"}` : "sets"} of {exerciseName} today. They stay as you logged them.
                </p>
              )}
              <div className="space-y-2">
                {todayLogged ? (
                  onAddInstead && (
                    <Button className="h-12 w-full" disabled={adding} onClick={() => void addInstead(pending)} data-swap-add-instead>
                      {adding && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      Add it to today's workout
                    </Button>
                  )
                ) : (
                  <Button
                    className="h-12 w-full"
                    disabled={swapMutation.isPending}
                    onClick={() => swapMutation.mutate({ newExerciseId: pending.id, scope: "today" })}
                    data-swap-today
                  >
                    {swapMutation.isPending && swapMutation.variables?.scope === "today" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Swap for today
                  </Button>
                )}
                {!impact?.isTemplate && (
                  <Button
                    variant="outline"
                    className="h-auto min-h-12 w-full flex-col gap-0 py-2"
                    disabled={swapMutation.isPending || impactLoading || (impact?.futureCount ?? 0) === 0}
                    onClick={() => swapMutation.mutate({ newExerciseId: pending.id, scope: "future" })}
                    data-swap-future
                  >
                    <span className="inline-flex items-center">
                      {swapMutation.isPending && swapMutation.variables?.scope === "future" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      {impactLoading
                        ? "Counting upcoming workouts…"
                        : (impact?.futureCount ?? 0) === 0
                          ? "Not in any upcoming workout"
                          : `${todayLogged ? "Swap" : "Today +"} ${impact?.futureCount} upcoming workout${impact?.futureCount === 1 ? "" : "s"}`}
                    </span>
                    <span className="text-[11px] font-normal text-muted-foreground">Changes your program for the rest of this block</span>
                  </Button>
                )}
              </div>
              <Button variant="ghost" onClick={() => setMode("suggestions")} className="w-full">
                <ArrowLeft className="mr-2 h-4 w-4" /> Back
              </Button>
            </div>
          )}
          </div>

          <SheetFooter
            className="shrink-0 border-t border-border bg-background px-4 pb-3 pt-2"
            style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 0.75rem)" }}
          >
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} className="w-full sm:w-auto">
              Cancel
            </Button>
          </SheetFooter>

        </SheetContent>
      </Sheet>
    </>
  );
}

export default QuickSwapButton;