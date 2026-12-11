import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildProgramRoadmap,
  digestBlock,
  meetWords,
  programShortName,
  roadmapProgressLine,
  roadmapProgressParts,
  noteText,
  parseRoadmapReply,
  weekStats,
  type DigestRow,
} from "@/lib/training-roadmap";

const squat = { name: "Back Squat", is_competition_lift: true };
const curl = { name: "DB Curl", is_competition_lift: false, primary_muscle_group: "biceps" };

function block(weeks: number) {
  const ws = Array.from({ length: weeks }, (_, i) => ({ id: `w${i + 1}`, week_index: i + 1 }));
  const days = ws.map((w) => ({ id: `d${w.week_index}`, week_id: w.id, day_index: 1, title: "Lower" }));
  const rows: DigestRow[] = ws.flatMap((w) => [
    { day_id: `d${w.week_index}`, sort_order: 1, sets: 3 + w.week_index, reps_text: "5", rpe: String(6 + w.week_index), exercise: squat },
    { day_id: `d${w.week_index}`, sort_order: 2, sets: 3, reps_text: "10-12", rir: "2", exercise: curl },
  ]);
  return {
    block: { id: "b1", name: "Block 1", start_date: "2026-01-05", end_date: null, weeks },
    weeks: ws,
    days,
    rows,
  };
}

describe("training roadmap notes", () => {
  it("shows the coach's wording over Cleo's, field by field, and nothing when hidden", () => {
    const n = { block_id: "b", week_id: null, ai_label: "Hypertrophy", ai_summary: "Cleo says", coach_label: " ", coach_summary: "Coach says" };
    expect(noteText(n)).toEqual({ label: "Hypertrophy", summary: "Coach says", byCoach: true });
    expect(noteText({ ...n, coach_summary: null })).toEqual({ label: "Hypertrophy", summary: "Cleo says", byCoach: false });
    expect(noteText({ ...n, hidden: true })).toEqual({ label: null, summary: null, byCoach: false });
  });
});

describe("Cleo's digest of a block", () => {
  it("counts sets, competition-lift sets, effort and rep range per week", () => {
    const b = block(2);
    const s = weekStats([b.days[1]], b.rows);
    expect(s).toMatchObject({ days: 1, exercises: 2, sets: 8, compSets: 5, rpeMax: 8, repsMin: 5, repsMax: 12 });
  });

  it("hashes only the training: dates moving don't trigger a rewrite, a changed set does", () => {
    const a = digestBlock(block(3));
    const moved = digestBlock({ ...block(3), block: { ...block(3).block, start_date: "2026-03-02" } });
    expect(moved.hash).toBe(a.hash);
    const b = block(3);
    b.rows[0] = { ...b.rows[0], sets: 9 };
    expect(digestBlock(b).hash).not.toBe(a.hash);
    expect(a.hasTraining).toBe(true);
    expect(a.weekIndexes).toEqual([1, 2, 3]);
    expect(a.text).toContain("Back Squat (comp lift): 4x5 @RPE 7");
    expect(a.text).toContain("Week 2 (2026-01-12 to 2026-01-18)");
  });

  it("says where the meet falls relative to the block", () => {
    const d = digestBlock({ ...block(4), context: { meet: { name: "Nationals", date: "2026-02-14" } } });
    expect(d.text).toContain("Competition: Nationals on 2026-02-14 (2 weeks after this block ends).");
  });

  it("flags an empty block so Cleo describes nothing", () => {
    expect(digestBlock({ ...block(2), rows: [] }).hasTraining).toBe(false);
  });
});

describe("Cleo's reply", () => {
  it("keeps only the block's real weeks, once each, and trims long text", () => {
    const reply = `Here you go: {"style":"Meet Prep","label":"Peak","purpose":"${"x".repeat(400)}","weeks":[{"week":1,"label":"Heavy singles","focus":"Top single at RPE 8 — then back-offs."},{"week":1,"label":"dup","focus":"dup"},{"week":7,"label":"Ghost","focus":"not a week"}]}`;
    const r = parseRoadmapReply(reply, [1, 2]);
    expect(r?.style).toBe("meet_prep");
    expect(r?.purpose.length).toBeLessThanOrEqual(260);
    expect(r?.weeks).toEqual([{ week: 1, label: "Heavy singles", focus: "Top single at RPE 8, then back-offs." }]);
  });

  it("rejects replies that aren't usable", () => {
    expect(parseRoadmapReply("no json here", [1])).toBeNull();
    expect(parseRoadmapReply('{"style":"strength","label":"","purpose":"","weeks":[]}', [1])).toBeNull();
    expect(parseRoadmapReply('{"style":"yoga","label":"Base","purpose":"Builds work capacity.","weeks":[]}', [1])?.style).toBe("general_fitness");
  });
});

describe("program roadmap", () => {
  const blocks = [
    { id: "a", name: "Hypertrophy", start_date: "2026-01-05", end_date: "2026-02-01", weeks: 4, prep_id: "p" },
    { id: "b", name: "Strength", start_date: "2026-02-02", end_date: "2026-03-01", weeks: 4, prep_id: "p" },
    { id: "c", name: "Peak", start_date: "2026-03-02", end_date: "2026-03-15", weeks: 2, prep_id: "p" },
    // A program from last year: a separate program, not part of this one.
    { id: "old", name: "Old block", start_date: "2025-01-06", end_date: "2025-02-02", weeks: 4 },
  ];
  const weeks = blocks.flatMap((b) => Array.from({ length: b.weeks }, (_, i) => ({ id: `${b.id}${i + 1}`, block_id: b.id, week_index: i + 1 })));

  it("places today in the program: block, week of total, statuses, meet countdown", () => {
    const r = buildProgramRoadmap({
      blocks,
      weeks,
      notes: [
        { block_id: "b", week_id: null, ai_label: "Strength Base", ai_summary: "Heavier triples and doubles." },
        { block_id: "b", week_id: "b2", ai_label: "Volume build", ai_summary: "More top sets.", coach_label: "Big week" },
      ],
      preps: [{ id: "p", event_name: "Nationals", event_date: "2026-03-14" }],
      today: "2026-02-10",
    })!;
    expect(r.blocks.map((b) => b.id)).toEqual(["a", "b", "c"]);
    expect(r.blocks.map((b) => b.status)).toEqual(["completed", "current", "upcoming"]);
    expect(r.currentBlockId).toBe("b");
    expect(r.programWeek).toBe(6);
    expect(r.totalWeeks).toBe(10);
    expect(r.meet).toEqual({ name: "Nationals", date: "2026-03-14", daysOut: 32 });
    const b = r.byBlock.b;
    expect(b.label).toBe("Strength Base");
    expect(b.weeks.map((w) => w.status)).toEqual(["completed", "current", "upcoming", "upcoming"]);
    expect(b.weeks[1]).toMatchObject({ label: "Big week", focus: "More top sets." });
    expect(r.byBlock.old.status).toBe("completed");
  });

  it("between programs, shows the next one that hasn't started", () => {
    const r = buildProgramRoadmap({ blocks, weeks, notes: [], today: "2025-12-20" })!;
    expect(r.blocks.map((b) => b.id)).toEqual(["a", "b", "c"]);
    expect(r.programWeek).toBeNull();
    expect(r.currentBlockId).toBe("a");
  });
});

describe("one program at a time", () => {
  // A finished meet prep ending a week before the new off-season program:
  // close in dates, but two programs.
  const blocks = [
    { id: "m1", name: "Block 1 — Accumulation", start_date: "2026-06-15", end_date: "2026-07-05", weeks: 3, prep_id: "meet", status: "Completed" },
    { id: "m2", name: "Block 2 — Peak", start_date: "2026-07-06", end_date: "2026-09-20", weeks: 11, prep_id: "meet", status: "Completed" },
    { id: "o1", name: "Block 1 — Volume 5s/7s", start_date: "2026-09-27", end_date: "2026-10-31", weeks: 5, prep_id: "off", status: "Active" },
    { id: "o2", name: "Block 2 — Volume 4s/6s", start_date: "2026-11-01", end_date: "2026-12-05", weeks: 5, prep_id: "off", status: "Draft" },
  ];
  const weeks = blocks.flatMap((b) => Array.from({ length: b.weeks }, (_, i) => ({ id: `${b.id}w${i + 1}`, block_id: b.id, week_index: i + 1 })));
  const preps = [
    { id: "meet", title: "Jared McIntyre (M 66kg) — NAPF/CPF Dual Meet Prep", status: "Completed", event_name: "Commonwealths", event_date: "2026-09-19" },
    { id: "off", title: "Jared McIntyre — 28 Week Off-Season Development", status: "Active" },
  ];
  const base = { blocks, weeks, notes: [], preps, today: "2026-10-08", ownerName: "Jared McIntyre" };

  it("counts, numbers and dates only the current program's blocks", () => {
    const r = buildProgramRoadmap(base)!;
    expect(r.program).toMatchObject({ id: "prep:off", title: "28 Week Off-Season Development", status: "active" });
    expect(r.blocks.map((b) => b.id)).toEqual(["o1", "o2"]);
    expect(r.totalWeeks).toBe(10);
    expect(r.programWeek).toBe(2);
    expect(r.currentBlockId).toBe("o1");
    expect(r.start).toBe("2026-09-27");
    expect(r.meet).toBeNull();
  });

  it("lists every program, current first, active vs completed", () => {
    const r = buildProgramRoadmap(base)!;
    expect(r.programs.map((p) => [p.id, p.status, p.blockCount, p.totalWeeks])).toEqual([
      ["prep:off", "active", 2, 10],
      ["prep:meet", "completed", 2, 14],
    ]);
    expect(r.defaultProgramId).toBe("prep:off");
  });

  it("shows a past program read-only with its own blocks and dates, no current week", () => {
    const r = buildProgramRoadmap({ ...base, programId: "prep:meet" })!;
    expect(r.program).toMatchObject({ title: "NAPF/CPF Dual Meet Prep", status: "completed" });
    expect(r.blocks.map((b) => b.id)).toEqual(["m1", "m2"]);
    expect(r.blocks.every((b) => b.status === "completed")).toBe(true);
    expect(r.currentBlockId).toBeNull();
    expect(r.programWeek).toBeNull();
    expect(r.defaultProgramId).toBe("prep:off");
    // An id that no longer exists falls back to the current program.
    expect(buildProgramRoadmap({ ...base, programId: "prep:gone" })!.program.id).toBe("prep:off");
  });

  it("blocks without a program record never join a recorded program", () => {
    const loose = [{ id: "x", name: "Extra", start_date: "2026-09-21", end_date: "2026-09-26", weeks: 1 }];
    const r = buildProgramRoadmap({ ...base, blocks: [...blocks, ...loose], weeks: [...weeks, { id: "xw1", block_id: "x", week_index: 1 }] })!;
    expect(r.blocks.map((b) => b.id)).toEqual(["o1", "o2"]);
    expect(r.programs.map((p) => p.id)).toContain("blocks:x");
    // one block with no program record is called by its block, not "Program from Sep 2026"
    expect(r.programs.find((p) => p.id === "blocks:x")?.title).toBe("Extra");
  });

  it("a program someone started on its own is named by its one block", () => {
    const solo = [{ id: "s", name: "Upper Lower", start_date: "2026-11-02", end_date: "2026-11-29", weeks: 4, status: "Active" }];
    const sw = Array.from({ length: 4 }, (_, i) => ({ id: `sw${i + 1}`, block_id: "s", week_index: i + 1 }));
    const r = buildProgramRoadmap({ blocks: solo, weeks: sw, notes: [], preps: [], today: "2026-11-05" })!;
    expect(r.program).toMatchObject({ id: "blocks:s", title: "Upper Lower", status: "active" });
    // two loose blocks together have no one name
    const two = [...solo, { id: "t", name: "Block 2 — Peak", start_date: "2026-11-30", end_date: "2026-12-20", weeks: 3 }];
    const tw = [...sw, ...[1, 2, 3].map((i) => ({ id: `tw${i}`, block_id: "t", week_index: i }))];
    expect(buildProgramRoadmap({ blocks: two, weeks: tw, notes: [], preps: [], today: "2026-11-05" })!.program.title).toBeNull();
  });
});

describe("roadmap wiring", () => {
  const sql = readFileSync("supabase/migrations/20261106090000_training_roadmap.sql", "utf8");

  it("athletes never read hidden notes, and every program change queues the block", () => {
    expect(sql).toMatch(/Client read own pl_roadmap_notes[\s\S]*not hidden/);
    expect(sql).toMatch(/Linked login reads own pl_roadmap_notes[\s\S]*not hidden/);
    for (const t of ["pl_weeks", "pl_days", "pl_exercise_rows"]) {
      for (const op of ["insert", "update", "delete"]) {
        expect(sql).toMatch(new RegExp(`after ${op} on public\\.${t}`));
      }
    }
    expect(sql).toMatch(/after insert or update of name[^;]*on public\.pl_blocks/);
  });

  it("Cleo's words come from the router on the OpenAI key, never Lovable credits", async () => {
    const server = readFileSync("src/lib/training-roadmap.server.ts", "utf8");
    expect(server).toContain('resolveRoute("roadmap", override, { openaiOnly: true })');
    expect(server).not.toMatch(/createLovableAiGateway|global_ai_config/);
    const { DEFAULT_ROUTES } = await import("@/lib/ai/routing");
    expect(DEFAULT_ROUTES.roadmap.models).toEqual(["openai:gpt-5-mini", "openai:gpt-5.5"]);
  });

  it("Cleo only ever writes its own columns", () => {
    const server = readFileSync("src/lib/training-roadmap.server.ts", "utf8");
    expect(server).not.toMatch(/coach_label|coach_summary/);
    expect(server).not.toMatch(/from\("pl_(blocks|weeks|days|exercise_rows)"\)\s*\.(update|insert|delete|upsert)/);
  });
});

describe("Cleo's wording rules", () => {
  it("speaks in prescriptions, not week totals, and backup blocks are skipped", async () => {
    const { ROADMAP_SYSTEM_PROMPT } = await import("@/lib/training-roadmap");
    expect(ROADMAP_SYSTEM_PROMPT).toMatch(/No numbers or percentages at all/);
    expect(ROADMAP_SYSTEM_PROMPT).toMatch(/Never use: RPE, RIR, top set, back-off/);
    const server = readFileSync("src/lib/training-roadmap.server.ts", "utf8");
    expect(server).toMatch(/isAtHomeBackupSessionBlock\(block\)/);
  });
});

describe("no week totals in athlete text", () => {
  it("Cleo's digest describes volume change in words, never counts", async () => {
    const d = digestBlock(block(3));
    expect(d.text).not.toMatch(/working sets|exercises,|avg/);
    expect(d.text).toMatch(/Week 1[^\n]*volume first week/);
    expect(d.text).toMatch(/Week 2[^\n]*volume about 10% more than last week/);
    expect(d.text).toMatch(/effort RPE 8, 2 RIR/);
  });

  it("rejects replies that quote totals or averages, keeps real prescriptions", async () => {
    const { quotesTotals } = await import("@/lib/training-roadmap");
    expect(quotesTotals("Establish a baseline with 96 working sets at 3 RIR.")).toBe(true);
    expect(quotesTotals("Effort rises to an average RPE of 8.3.")).toBe(true);
    expect(quotesTotals("Across all 28 exercises.")).toBe(true);
    expect(quotesTotals("Top single at RPE 8, then 3 sets of 3 at RPE 7.5.")).toBe(false);
    expect(quotesTotals("About 40% less volume than last week, sets at 3 to 4 RIR.")).toBe(false);
  });
});

describe("the program card's heading and its one progress line", () => {
  it("names a program by its own name, not its level and days", () => {
    expect(programShortName("Apex Hypertrophy — Advanced–Elite • 3-Day • Bodybuilding")).toBe("Apex Hypertrophy");
    expect(programShortName("Elite Powerlifting — Intermediate • 4-Day")).toBe("Elite Powerlifting");
    // a dash that's part of the name stays
    expect(programShortName("Block 1 — Nationals Base")).toBe("Block 1 — Nationals Base");
    expect(programShortName("Full-Body Strength")).toBe("Full-Body Strength");
    expect(programShortName("  ")).toBeNull();
  });
  it("says the program's week and when it ends, the meet instead when there is one", () => {
    const base = { programWeek: 5, totalWeeks: 12, start: "2026-10-19", end: "2027-01-10", meet: null };
    expect(roadmapProgressLine(base, "2026-11-19")).toBe("Week 5 of 12 · Ends Jan 10");
    expect(roadmapProgressLine({ ...base, meet: { name: "Nationals", date: "2027-01-09", daysOut: 51 } }, "2026-11-19")).toBe(
      "Week 5 of 12 · Meet in 7 weeks",
    );
    expect(roadmapProgressParts({ ...base, meet: { name: null, date: "2026-11-27", daysOut: 8 } }, "2026-11-19")).toEqual({
      where: "Week 5 of 12",
      until: "Meet in 8 days",
      meet: true,
    });
    expect(roadmapProgressLine({ ...base, programWeek: null, start: "2026-11-30" }, "2026-11-19")).toBe("Starts Nov 30 · 12 weeks");
    expect(roadmapProgressLine({ ...base, end: "2026-11-15" }, "2026-11-19")).toBe("Finished Nov 15");
  });
  it("words a meet's distance the way the card says it", () => {
    expect(meetWords(0)).toBe("Meet day");
    expect(meetWords(1)).toBe("Meet tomorrow");
    expect(meetWords(13)).toBe("Meet in 13 days");
    expect(meetWords(21)).toBe("Meet in 3 weeks");
  });
});

describe("the athlete reads plain words (Nov 23 2026: Dwayne's plan read \"RPE 6, 7 (2, 3 RIR)… 90% top_set\")", () => {
  it("a number, a coaching term, a code word or too many characters is a problem", async () => {
    const { plainProblems } = await import("@/lib/training-roadmap");
    expect(plainProblems("Lighter weights so you get the feel of the main lifts back.", 110)).toEqual([]);
    expect(plainProblems("Top sets at RPE 6, 7 with 90% top_set on back-off sets", 200)).toEqual([
      "it has a number in it",
      'it uses "Top sets"',
      "it has a code word in it",
    ]);
    expect(plainProblems("Accumulation 1", 24)).toContain('it uses "Accumulation"');
    expect(plainProblems("SBD reintroduction", 24)).toContain('it uses "SBD"');
    expect(plainProblems("Re-Specificity", 32)).toContain('it uses "Re-Specificity"');
    expect(plainProblems("Specific week", 24)).toContain('it uses "Specific"');
    expect(plainProblems("Stay within the coach's effort cap.", 110)).toContain('it uses "cap"');
    // Nov 24 2026's first live rewrite still let coach phrasing through
    expect(plainProblems("Peak strength exposure", 32)).toContain('it uses "exposure"');
    expect(plainProblems("Expose heavier singles, keep bar speed, and shift toward expressing strength", 110).join(" ")).toMatch(/Expose/);
    expect(plainProblems("Keep the bar speed up.", 110)).toContain('it uses "bar speed"');
    expect(plainProblems("Fewer sets to aid recovery and express strength.", 110)).toContain('it uses "express strength"');
    expect(plainProblems("Assistance remains steady to hold capacity.", 110)).toContain('it uses "Assistance"');
    expect(plainProblems("Planned top loads for the block.", 110)).toContain('it uses "top loads"');
    expect(plainProblems("Less work than week seven.", 110)).toContain('it names a week by its number (say "last week" or "next week")');
    expect(plainProblems("A bit heavier than last week.", 110)).toEqual([]);
    // and the v7 rewrite's two misses
    expect(plainProblems("About ten percent less total work to recover while keeping loads up.", 110)).toContain('it uses "percent"');
    expect(plainProblems("More sets and reps than last week, mostly submaximal effort on the main lifts.", 110)).toContain('it uses "submaximal"');
    expect(plainProblems("x".repeat(40), 24)).toContain("it's longer than 24 characters");
    expect(plainProblems("", 24)).toEqual(["it's empty"]);
  });
  it("a week that fails is said from its own shape, never from the model's jargon", async () => {
    const { plainWeekWords } = await import("@/lib/training-roadmap");
    const w = (x: Partial<import("@/lib/training-roadmap").WeekShape>) => plainWeekWords({ week: 2, phase: null, start: null, volume: "same", heavier: false, ...x });
    expect(w({ phase: "SBD reintroduction / baseline RPE calibration", start: "first" }).label).toBe("Ease in");
    expect(w({ phase: "Pivot / low-fatigue technique week" }).label).toBe("Lighter week");
    expect(w({ volume: "much_less" }).label).toBe("Lighter week");
    expect(w({ phase: "Taper" }).label).toBe("Taper");
    expect(w({ phase: "Realization: heavy singles" }).label).toBe("Peak");
    expect(w({ start: "next" }).label).toBe("New phase");
    expect(w({ heavier: true }).label).toBe("A bit heavier");
    expect(w({ volume: "more" }).label).toBe("Build");
    expect(w({}).label).toBe("Keep building");
    for (const x of [w({}), w({ heavier: true }), w({ phase: "Taper" }), w({ start: "first" })]) {
      const { plainProblems } = await import("@/lib/training-roadmap");
      expect(plainProblems(x.label, 24)).toEqual([]);
      expect(plainProblems(x.focus, 110)).toEqual([]);
    }
  });
  it("plainReply keeps Cleo's plain words and swaps only what isn't", async () => {
    const { plainReply, replyProblems, plainBlockLabel } = await import("@/lib/training-roadmap");
    const reply = {
      style: "strength" as const,
      label: "Re-Specificity",
      purpose: "Reintroduce competition squat while keeping the incline Smith press that progressed; conservative RPE top sets.",
      weeks: [
        { week: 1, label: "Ease in", focus: "Lighter weights so you get the feel of the main lifts back." },
        { week: 2, label: "Accumulation 1", focus: "Top sets at RPE 6, 7 with 90% top_set on back-off sets." },
      ],
    };
    expect(replyProblems(reply).length).toBeGreaterThan(0);
    const shapes = [
      { week: 1, phase: "SBD reintroduction", start: "first" as const, volume: null, heavier: false },
      { week: 2, phase: "Accumulation 1", start: null, volume: "same" as const, heavier: true },
    ];
    const out = plainReply(reply, { shapes, blockWords: "Foundation / Re-Specificity Accumulation" });
    expect(out.label).toBe("Build a base");
    expect(out.purpose).toBe("");
    expect(out.weeks[0]).toEqual(reply.weeks[0]);
    expect(out.weeks[1]).toEqual({ week: 2, label: "A bit heavier", focus: "Same idea as last week, a little heavier." });
    // a plain name over a sentence that fails: both come from the week's shape, so they never disagree
    const half = plainReply({ ...reply, weeks: [reply.weeks[0], { week: 2, label: "Heaviest week", focus: "Top sets at RPE 8." }] }, { shapes, blockWords: "" });
    expect(half.weeks[1]).toEqual({ week: 2, label: "A bit heavier", focus: "Same idea as last week, a little heavier." });
    expect(replyProblems({ ...out, label: out.label, purpose: "Get back into the main lifts." })).toEqual([]);
    expect(plainBlockLabel("Peak / Taper", true)).toBe("Taper");
    expect(plainBlockLabel("Peak block", true)).toBe("Peak for the meet");
    expect(plainBlockLabel("Hypertrophy 1", false)).toBe("Build muscle");
  });
  it("a range is said as a range, never as a list", () => {
    const r = parseRoadmapReply('{"style":"strength","label":"Build","purpose":"Sets of 8–12.","weeks":[{"week":1,"label":"Build","focus":"Effort 6–7, then rest."}]}', [1]);
    expect(r?.purpose).toBe("Sets of 8 to 12.");
    expect(r?.weeks[0].focus).toBe("Effort 6 to 7, then rest.");
  });
  it("the writer asks again with what was wrong, then falls back to plain words; the version moved so live roadmaps are rewritten", async () => {
    const server = readFileSync("src/lib/training-roadmap.server.ts", "utf8");
    expect(server).toContain("const problems = replyProblems(parsed);");
    expect(server).toContain("Your last reply broke the plain-words rules.");
    expect(server).toContain("return plainReply(best.reply, digest, meet);");
    const { ROADMAP_PROMPT_VERSION, digestBlock: digest } = await import("@/lib/training-roadmap");
    expect(ROADMAP_PROMPT_VERSION).toBe(8);
    const d = digest(block(3));
    expect(d.shapes.map((s) => s.week)).toEqual([1, 2, 3]);
    expect(d.shapes[0].start).toBe("first");
  });
});

describe("a sentence the athlete reads ends with a stop", () => {
  it("adds a full stop only when it's missing", async () => {
    const { endSentence, parseRoadmapReply } = await import("@/lib/training-roadmap");
    expect(endSentence("Push workload over several weeks so you finish with a lighter recovery week")).toBe(
      "Push workload over several weeks so you finish with a lighter recovery week.",
    );
    expect(endSentence("Stay sharp and rested. It's meet week.")).toBe("Stay sharp and rested. It's meet week.");
    expect(endSentence("Ready?")).toBe("Ready?");
    const r = parseRoadmapReply(
      JSON.stringify({ style: "strength", label: "Get stronger", purpose: "Lift a little heavier each week", weeks: [{ week: 1, label: "Build", focus: "A few more sets than last week" }] }),
      [1],
    );
    expect(r?.purpose).toBe("Lift a little heavier each week.");
    expect(r?.weeks[0].focus).toBe("A few more sets than last week.");
  });
});
