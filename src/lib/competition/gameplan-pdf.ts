import { jsPDF } from "jspdf";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { interRegular, interSemibold } from "@/assets/fonts/inter-gameplan";
import { PDF_COLOR, type RGB } from "@/lib/pdf/kit";
import { pdfDate, pdfText } from "@/lib/pdf/text";
import { clock, type Timeline, type TimelineEntry } from "./event-timeline";
import { athleteGameplan, attemptCondition, attemptOptions, LIFTS, projectionDetails, rackText, type GameplanDoc } from "./gameplan";
import { displayWeightClass, toLb } from "./rules";
import { addDays, athleteBriefingChecklist, type PrepItem } from "./prep-checklist";
import { priorityLabel } from "./record-opportunities";

const MARGIN = 30;
const WORD = { squat: "Squat", bench: "Bench press", deadlift: "Deadlift" } as const;
const PAPER = { letter: [612, 792], a4: [595.28, 841.89] };
const ATTEMPT = ["Opener", "Second", "Third"];
const color = PDF_COLOR;
const weight = (kg: number | null | undefined) => kg == null ? "–" : String(kg);

export type GameplanPdfInput = {
  athlete: string;
  meet: string;
  date: string;
  location: string | null;
  zone: string;
  version: number | null;
  status: "shared" | "approved" | "draft" | "cleo";
  approvedAt: string | null;
  updatedAt: string | null;
  outdatedBy?: number | null;
  paper?: keyof typeof PAPER;
  warmupPounds?: boolean;
  incrementKg?: number;
  weightClass?: string | null;
  category?: string | null;
  session?: string | null;
  flight?: string | number | null;
  sessionStart?: string | null;
  sessionConfirmed?: boolean;
  registration?: "registered" | "not_registered" | "unknown";
  generatedAt?: string;
  plan: GameplanDoc;
  timeline: Timeline;
  checklist: PrepItem[];
  review?: { version: number; items: { label: string; original: string | null; requested: string | null; note: string | null }[]; note: string | null } | null;
  qualificationKg?: number | null;
  recordReference?: string | null;
  goal?: string | null;
};

type Cell = { text: string; bold?: boolean; ink?: RGB; fill?: RGB; check?: { name: string; checked: boolean }; record?: string };
type Column = { title: string; width: number; align?: "left" | "right" | "center" };

function timing(entry: TimelineEntry | undefined, meetDate: string) {
  if (!entry) return "To confirm";
  if (entry.key === "registration_deadline") return pdfDate(entry.date, { year: "never" });
  if (entry.at == null) return entry.relative ?? "To confirm";
  const estimate = entry.status !== "confirmed";
  const rounded = (value: number) => Math.min(1439, Math.max(0, Math.round(value / 5) * 5));
  const time = estimate && entry.to != null && entry.from != null && entry.to - entry.from >= 5
    ? `${clock(rounded(entry.from))}–${clock(rounded(entry.to))}` : clock(estimate ? rounded(entry.at) : entry.at);
  return `${entry.date !== meetDate ? pdfDate(entry.date, { year: "never" }) + " " : ""}${time}`;
}

const TIMING = { confirmed: "Confirmed", recommended: "Planned", estimated: "Est.", unconfirmed: "TBC" };
const FILE_PART = (s: string) => s.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 70);

export function gameplanFileName(input: Pick<GameplanPdfInput, "athlete" | "meet" | "date" | "version">) {
  const { athlete, meet, date, version } = input;
  return `${FILE_PART(athlete)}_${FILE_PART(meet)}_${date}_Gameplan-${version ? `v${version}` : "draft"}.pdf`;
}

export async function buildGameplanPdf(input: GameplanPdfInput): Promise<File> {
  const { athlete, meet, date, timeline } = input;
  const plan = input.status === "shared" ? athleteGameplan(input.plan) : input.plan;
  const checklist = input.status === "shared" ? athleteBriefingChecklist(input.checklist) : input.checklist;
  const review = input.status === "shared" ? null : input.review;
  const format = PAPER[input.paper ?? "letter"];
  const [width, height] = format;
  const inner = width - MARGIN * 2;
  const bottom = height - 36;
  const doc = new jsPDF({ unit: "pt", format, compress: true, putOnlyUsedFonts: true });
  for (const [file, style, asset] of [["Inter-Regular.ttf", "normal", interRegular], ["Inter-Semibold.ttf", "bold", interSemibold]] as const) {
    doc.addFileToVFS(file, asset);
    doc.addFont(file, "Inter", style);
  }
  const generated = input.generatedAt ?? new Date().toISOString();
  const status = input.version ? `Version ${input.version} · ${review ? "Under review" : { shared: "Shared", approved: "Approved privately", draft: "Draft", cleo: "Draft" }[input.status]}` : "Unsaved draft";
  doc.setProperties({ title: `${athlete} – ${meet} Gameplan`, author: "JF Effect", subject: status });
  let y = MARGIN;
  const fields: { page: number; name: string; x: number; y: number; width: number; height: number; checked?: boolean; singleLine?: boolean }[] = [];

  function font(size: number, bold = false, ink = color.ink) {
    doc.setFont("Inter", bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.setTextColor(...ink);
  }

  function newPage() {
    doc.addPage(format);
    font(8, true);
    const label = doc.splitTextToSize(pdfText(`${athlete} · ${meet}`), inner - 155)[0];
    doc.text(label, MARGIN, MARGIN);
    font(8, false, color.body);
    doc.text(pdfText(status), width - MARGIN, MARGIN, { align: "right" });
    y = MARGIN + 13;
  }

  function heading(title: string, x = MARGIN, span = inner) {
    doc.setFillColor(...color.ink);
    doc.rect(x, y, span, 18, "F");
    font(11, true, [255, 255, 255]);
    doc.text(pdfText(title), x + 6, y + 12.5);
    y += 18;
  }

  function checkbox(name: string, checked: boolean, x: number, top: number) {
    doc.setDrawColor(...color.muted);
    doc.setLineWidth(0.55);
    doc.setFillColor(255, 255, 255);
    doc.rect(x, top, 9, 9, "FD");
    if (checked) {
      doc.setDrawColor(...color.ink);
      doc.setLineWidth(1);
      doc.line(x + 1.8, top + 4.5, x + 3.8, top + 6.6);
      doc.line(x + 3.8, top + 6.6, x + 7.4, top + 2.2);
    }
    fields.push({ page: doc.getCurrentPageInfo().pageNumber - 1, name, x, y: height - top - 9, width: 9, height: 9, checked });

  }

  function table(title: string, columns: Column[], groups: (string | Cell)[][][], size = 10, keepAll = false, origin = MARGIN) {
    if (!groups.length) return;
    const leading = size * 1.17;
    const span = columns.reduce((total, column) => total + column.width, 0);
    const normalize = (row: (string | Cell)[]) => row.map((cell, i) => {
      const value = typeof cell === "string" ? { text: cell } : cell;
      font(size, value.bold);
      const lines: string[] = doc.splitTextToSize(pdfText(value.text), columns[i].width - 12);
      return { ...value, lines };
    });
    const measure = (row: ReturnType<typeof normalize>) =>
      Math.max(1, ...row.map((cell) => cell.lines.length)) * leading + 4;
    const blocks = groups.map((rows) => {
      const cells = rows.map(normalize);
      return { cells, height: cells.reduce((sum, row) => sum + measure(row), 0) };
    });
    const labels = columns.some((c) => !!c.title);
    const topHeight = labels ? 34 : 18;
    const room = bottom - MARGIN - 13 - topHeight;
    const renderHeader = (label: string) => {
      heading(label, origin, span);
      if (!labels) return;
      doc.setFillColor(...color.surfaceStrong);
      doc.rect(origin, y, span, 16, "F");
      let x = origin;
      font(9, true, color.body);
      for (const col of columns) {
        doc.text(pdfText(col.title), col.align === "right" ? x + col.width - 6 : col.align === "center" ? x + col.width / 2 : x + 6, y + 11, { align: col.align ?? "left" });
        x += col.width;
      }
      y += 16;
    };
    const total = blocks.reduce((sum, block) => sum + block.height, 0);
    const first = blocks[0];
    if (y + topHeight + (keepAll && total <= room ? total : first.height <= room ? first.height : measure(first.cells[0])) > bottom) newPage();
    renderHeader(title);
    let index = 0;
    for (const block of blocks) {
      if (block.height <= room && y + block.height > bottom) {
        newPage();
        renderHeader(`${title} (continued)`);
      }
      for (const row of block.cells) {
        const h = measure(row);
        if (y + h > bottom) {
          newPage();
          renderHeader(`${title} (continued)`);
        }
        let x = origin;
        for (const [i, cell] of row.entries()) {
          const col = columns[i];
          const fill = cell.fill ?? (index % 2 ? color.surface : null);
          if (fill) {
            doc.setFillColor(...fill);
            doc.rect(x, y, col.width, h, "F");
          }
          if (cell.check) checkbox(cell.check.name, cell.check.checked, x + (col.width - 9) / 2, y + (h - 9) / 2);
          if (cell.record) {
            doc.setDrawColor(...color.muted);
            doc.setLineWidth(0.35);
            doc.line(x + 6, y + h - 2, x + col.width - 6, y + h - 2);
            fields.push({ page: doc.getCurrentPageInfo().pageNumber - 1, name: cell.record, x: x + 6,
              y: height - y - h + 2, width: col.width - 12, height: h - 3, singleLine: true });
          }
          font(size, cell.bold, cell.ink);
          doc.text(cell.lines, col.align === "right" ? x + col.width - 6 : col.align === "center" ? x + col.width / 2 : x + 6, y + size + 1, { align: col.align ?? "left", lineHeightFactor: 1.17 });
          x += col.width;
        }
        y += h;
        index++;
      }
    }
    y += 7;
  }

  const weights = (title: string, colWidth: number): Column => ({ title, width: colWidth, align: "right" });
  const boxed = (name: string, checked = false): Cell => ({ text: "", check: { name, checked }, fill: [255, 255, 255] });
  const line = (text: string, size: number, bold = false, ink = color.ink) => {
    font(size, bold, ink);
    const rows: string[] = doc.splitTextToSize(pdfText(text), inner);
    doc.text(rows, MARGIN, y + size, { lineHeightFactor: 1.22 });
    y += rows.length * size * 1.22 + 2;
  };
  const entries = [...timeline.entries];
  if (input.sessionStart && !entries.some((entry) => entry.key === "event_start")) {
    const [hours, minutes] = input.sessionStart.split(":").map(Number);
    if (Number.isFinite(hours) && Number.isFinite(minutes)) {
      entries.push({ key: "session", label: "Session start", group: "event", kind: "event", date, at: hours * 60 + minutes, from: null, to: null, status: input.sessionConfirmed ? "confirmed" : "estimated" });
    }
  }
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const session = byKey.get("session") ?? byKey.get("event_start");
  const step = input.incrementKg ?? 2.5;

  line(athlete, 16, true);
  line(`${meet} · ${pdfDate(date, { year: "always" })}`, 12, true);
  line([input.location, input.zone, displayWeightClass(input.weightClass), input.category, input.session, input.flight && !/\bflight\b/i.test(input.session ?? "") ? `Flight ${input.flight}` : null].filter(Boolean).join(" · "), 10);
  line([[byKey.get("weigh_in"), "Weigh-in"], [session, "Lifting"]].map(([entry, label]) => {
    const event = entry as TimelineEntry | undefined;
    return `${label} ${timing(event, date)}${event && event.status !== "confirmed" && event.at != null ? " (est.)" : ""}`;
  }).join("   |   "), 10);
  if (input.registration) line(`Registration · ${input.registration === "registered" ? "Confirmed" : input.registration === "not_registered" ? "Action required" : "To confirm"}`, 10);
  if (input.outdatedBy) line(`Version ${input.outdatedBy} is the current approved plan`, 9, true);
  y += 5;

  const optionColumns: Column[] = [
    { title: "Lift", width: 76 }, { title: "Attempt", width: 65 },
    ...["Conservative", "Preferred", "Aggressive"].map(title => ({ title, width: (inner - 223) / 3, align: "center" as const })),
    { title: "Actual kg / result", width: 82 },
  ];
  table("Attempt strategy  ·  All weights in kg", optionColumns, LIFTS.map(lift => {
    const rows = attemptOptions(plan.attempts[lift], step);
    return rows.map((row, index) => [
      index === 0 ? { text: lift === "deadlift" ? WORD[lift] : `${WORD[lift]}
${rackText(plan.equipment.racks[lift]) || "Rack to confirm"}`, bold: true } : "",
      ATTEMPT[index],
      ...(["conservative", "preferred", "aggressive"] as const).map(path => {
        const kg = row[path];
        const condition = attemptCondition(rows, index, kg, step);
        return { text: condition ? `${kg} · after up to ${kg! - step}` : weight(kg),
          bold: path === "preferred", ink: kg == null ? color.muted : color.ink,
          fill: path === "preferred" ? color.surfaceStrong : undefined };
      }),
      { text: "", record: `actual_${lift}_${index + 1}` },
    ]);
  }), 10.5, true);
  const totals = projectionDetails(plan, step);
  const projections = [
    { title: "Opening total", kg: totals.opening, usesPreferred: false },
    ...(["conservative", "preferred", "aggressive"] as const).map(path => ({
      title: path[0].toUpperCase() + path.slice(1), ...totals[path],
    })).filter(total => total.kg != null),
  ];
  const projectionWidth = inner / (projections.length || 1);
  if (y + 64 > bottom) newPage();
  projections.forEach(({ title, kg, usesPreferred }, index) => {
    const x = MARGIN + index * projectionWidth + 6;
    font(9, false, color.body);
    doc.text(title, x, y + 9);
    font(11, true, title === "Preferred" ? color.bad : color.ink);
    doc.text(kg == null ? "Pending" : `${kg} kg${usesPreferred ? "*" : ""}`, x, y + 23);
  });
  y += 27;
  if (projections.some(total => total.usesPreferred)) line("*Uses preferred weights where that path has no alternative. Totals assume all three lifts are made.", 8.5, false, color.body);
  line("Hard make: conservative. As planned: preferred. Easy and clean: consider aggressive.", 9, false, color.body);
  line("After a miss, consider a repeat. After a make, increase by the meet increment. A dash means no supported option.", 9, false, color.body);
  y += 5;
  if (input.qualificationKg != null) line(`Qualifying total: ${input.qualificationKg} kg`, 9, true);
  if (input.goal) line(`Meet priority: ${input.goal}`, 9, true);
  const goals = [...(plan.priorities ?? [])].sort((a, b) => Number(!!b.important) - Number(!!a.important))
    .map(goal => `${goal.important ? "Priority · " : ""}${priorityLabel(goal)}`);
  const records = input.recordReference?.split("\n").filter(Boolean) ?? [];
  if (goals.length || records.length) table("Competition goals and targets", [{ title: "", width: inner }],
    [...goals, ...records].map(entry => [[entry]]), 9);
  if (review) {
    const groups = review.items.map(item => {
      const [lift, key] = item.label.toLowerCase().split(" ");
      const selection = plan.attempts[lift as keyof GameplanDoc["attempts"]]?.[key as "opener" | "second" | "third"];
      return [[item.label, [item.original && `Original ${item.original}`, item.requested && `Requested ${item.requested}`,
        selection != null && `Draft ${selection} kg`, item.note].filter(Boolean).join(" · ")]];
    });
    if (review.note) groups.push([["Athlete note", review.note]]);
    table(`Pending athlete feedback · Sent v${review.version}`, [{ title: "Item", width: 110 }, { title: "Original, request and saved draft", width: inner - 110 }], groups, 9);
  }

  const warmupColumns: Column[] = [
    { title: "Lift", width: 72 },
    { title: "Done", width: 32, align: "center" },
    { title: "Venue time", width: inner - (input.warmupPounds ? 380 : 302) },
    weights("kg", 55), weights("Reps", 49), weights("Before opener", 94),
    ...(input.warmupPounds ? [weights("Approx. lb", 78)] : []),
  ];
  const warmupGroups: (string | Cell)[][][] = [];
  const warmupNotes: string[][][] = [];
  for (const lift of LIFTS) {
    const warmups = plan.warmups[lift]?.rows ?? [];
    const opener = plan.attempts[lift]?.opener;
    if (!warmups.length && opener == null) continue;
    const openerAt = byKey.get(`${lift}_1`);
    warmupNotes.push(...warmups.flatMap(row => row.note ? [[[`${WORD[lift]} ${row.kg} kg · ${row.note}`]]] : []));
    const rows: (string | Cell)[][] = warmups.map((row, index) => {
      const minutes = row.minutesBefore;
      const before = openerAt?.at != null && minutes != null ? openerAt.at - minutes : null;
      const clockTime = before != null && openerAt
        ? timing({ ...openerAt, date: addDays(openerAt.date, Math.floor(before / 1440)), at: (before % 1440 + 1440) % 1440, status: "estimated", from: null, to: null }, date) : "–";
      return [index === 0 ? { text: lift === "deadlift" ? WORD[lift] : `${WORD[lift]}
${rackText(plan.equipment.racks[lift]) || "Rack to confirm"}`, bold: true } : "", boxed(`warmup_${lift}_${index + 1}`), clockTime === "–" ? clockTime : `~${clockTime}`, String(row.kg),
        String(row.reps), minutes == null ? "–" : `${minutes} min`, ...(input.warmupPounds ? [{ text: String(toLb(row.kg)), ink: color.muted }] : [])];
    });
    if (opener != null) {
      const time = openerAt?.at != null ? `${openerAt.status === "confirmed" ? "" : "~"}${timing(openerAt, date)} · ` : "";
      rows.push([warmups.length ? "" : { text: WORD[lift], bold: true }, "", { text: `${time}Platform opener`, ink: color.bad, bold: true }, { text: String(opener), ink: color.bad, bold: true },
        "1", "0 min", ...(input.warmupPounds ? [""] : [])]);
    }
    warmupGroups.push(rows);
  }
  table("Warm-ups by lift", warmupColumns, warmupGroups, 9.5);
  table("Warm-up notes", [{ title: "", width: inner }], warmupNotes, 9.5);

  const timelineItems = entries.filter((entry) =>
    ["registration_deadline", "wake", "depart", "arrive", "weigh_in", "session", "event_start", "post_weigh_in_meal", "equipment_check", "rack_heights", "submit_openers", "finish", "awards"].includes(entry.key)
    || /_(warmup|1)$/.test(entry.key) && (entry.kind === "warmup" || entry.kind === "attempt"))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.at ?? Infinity) - (b.at ?? Infinity));
  const timelineColumns: Column[] = [{ title: "Done", width: 32, align: "center" }, { title: "Venue time", width: 126 }, { title: "Action", width: inner - 230 }, { title: "Timing", width: 72 }];
  const timelineRequirement: Record<string, string> = {
    equipment_check: "md_equipment", rack_heights: "rack_heights", weigh_in: "md_weighed_in", post_weigh_in_meal: "md_ate", submit_openers: "md_handed_in",
  };
  const checklistByKey = new Map(checklist.map(item => [item.key, item]));
  table("Meet-day preparation", timelineColumns, timelineItems.map((entry) => [[
    ["attempt", "finish", "event"].includes(entry.kind) ? ""
      : boxed(`timeline_${timelineRequirement[entry.key] ?? entry.key}`, checklistByKey.get(timelineRequirement[entry.key])?.state === "done"),
    timing(entry, date), entry.note && ["arrive", "weigh_in", "equipment_check", "rack_heights"].includes(entry.key) ? `${entry.label}\n${entry.note}` : entry.label, entry.status === "unconfirmed" && entry.at != null ? "Est." : TIMING[entry.status],
  ]]));

  const timelineEnd = { page: doc.getCurrentPageInfo().pageNumber, y };
  const notesBlockMinimum = 61;

  function addNotes() {
    if (y + notesBlockMinimum > bottom) newPage();
    heading("Adjustments and notes");
    doc.setDrawColor(...color.lineStrong);
    doc.setLineWidth(0.55);
    const space = Math.min(122, Math.max(33, bottom - y - 10));
    doc.rect(MARGIN, y + 4, inner, space);
    fields.push({ page: doc.getCurrentPageInfo().pageNumber - 1, name: "adjustments_and_notes", x: MARGIN + 3, y: height - y - space - 1, width: inner - 6, height: space - 5 });
    y += space + 10;
  }
  const timelineChecklist = new Set(timelineItems.flatMap(entry => timelineRequirement[entry.key] ?? []));
  const checklists = (["athlete", "coach"] as const).map(owner => ({
    title: owner === "athlete" ? "Athlete checklist" : input.status === "shared" ? "Athlete and coach" : "Coach checklist",
    items: checklist.filter(item => (item.priority !== "optional" || item.key === "rack_heights") && item.state !== "na"
      && (item.owner === owner || item.owner === "both" && owner === "coach") && !timelineChecklist.has(item.key)),
  }));
  const labelFor = (item: PrepItem) => item.key === "clean_sport"
    ? `${item.label}. Bring offline or printed proof.` : item.label;
  const half = (inner - 10) / 2;
  font(9.5);
  const heightFor = (items: PrepItem[]) => 34 + items.reduce((total, item) =>
    total + Math.max(1, doc.splitTextToSize(pdfText(labelFor(item)), half - 39).length) * 9.5 * 1.17 + 4, 0);
  const sideBySide = checklists.every(list => list.items.length) &&
    y + Math.max(...checklists.map(list => heightFor(list.items))) + 9 <= bottom;
  if (sideBySide) {
    const top = y;
    const ends = checklists.map(({ title, items }, index) => {
      y = top;
      table(title, [{ title: "Done", width: 27, align: "center" }, { title: "Requirement", width: half - 27 }],
        items.map(item => [[boxed(`checklist_${item.key}`, item.state === "done"), labelFor(item)]]), 9.5, true, MARGIN + index * (half + 10));
      return y;
    });
    y = Math.max(...ends);
  } else {
    for (const { title, items } of checklists) {
      table(title, [{ title: "Done", width: 32, align: "center" }, { title: "When", width: 106 }, { title: "Requirement", width: inner - 138 }],
        items.map((item, i) => [[boxed(`checklist_${item.key}`, item.state === "done"), item.due !== items[i - 1]?.due ? pdfDate(item.due, { year: "never" }) : "", labelFor(item)]]), 9.5);
    }
  }

  const instructions = [
    ...plan.instructions,
    ...LIFTS.flatMap(lift => plan.cues[lift]?.length ? [`${WORD[lift]} · ${plan.cues[lift]!.join(" · ")}`] : []),
    ...(plan.equipment.gear.length ? [`Equipment — ${plan.equipment.gear.join(", ")}`] : []),
    ...plan.day.afterWeighIn.map((text) => `After weigh-in — ${text}`),
    ...plan.day.during.map((text) => `Between lifts — ${text}`),
    ...(plan.day.caffeine ? [`Caffeine — ${plan.day.caffeine}`] : []),
    ...plan.day.notes,
    ...plan.contacts.filter(contact => contact.phone).map(contact => [contact.role, contact.name, contact.phone].join(" · ")),
  ];
  table("Coaching instructions", [{ title: "", width: inner }], instructions.map((text) => [[text]]));
  if (input.status !== "shared") table("Private coaching notes", [{ title: "", width: inner }], (plan.coachNotes ?? []).map(note => [[note]]));

  if (y + notesBlockMinimum > bottom && timelineEnd.y + notesBlockMinimum <= bottom && timelineEnd.page !== doc.getCurrentPageInfo().pageNumber) {
    doc.setPage(timelineEnd.page);
    y = timelineEnd.y;
  }
  addNotes();

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    font(8, false, color.body);
    doc.text(pdfText(`JF Effect  ·  ${status}  ·  Generated ${generated.slice(0, 16).replace("T", " ")} UTC`), MARGIN, height - 19);
    doc.text(`${page} / ${pages}`, width - MARGIN, height - 19, { align: "right" });
  }

  const fileName = gameplanFileName(input);
  const pdf = await PDFDocument.load(doc.output("arraybuffer"));
  const form = pdf.getForm();
  const textFont = await pdf.embedFont(StandardFonts.Helvetica);
  for (const { page, name, checked, x, y, width, height, singleLine } of fields) {
    const dimensions = { x, y, width, height, borderWidth: 0 };
    if (checked !== undefined) {
      const field = form.createCheckBox(name);
      field.addToPage(pdf.getPage(page), { ...dimensions, borderWidth: 0.55, borderColor: rgb(0.41, 0.42, 0.46) });
      if (checked) field.check();
      field.defaultUpdateAppearances();
    } else {
      const field = form.createTextField(name);
      if (!singleLine) field.enableMultiline();
      field.setMaxLength(singleLine ? 22 : 450);
      field.addToPage(pdf.getPage(page), { ...dimensions, font: textFont });
      field.setFontSize(10);
    }
  }
  const bytes = await pdf.save({ useObjectStreams: false });
  return new File([new Uint8Array(bytes)], fileName, { type: "application/pdf" });
}
