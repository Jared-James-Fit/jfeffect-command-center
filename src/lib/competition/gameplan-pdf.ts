import { jsPDF } from "jspdf";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { interRegular, interSemibold } from "@/assets/fonts/inter-gameplan";
import { PDF_COLOR, type RGB } from "@/lib/pdf/kit";
import { pdfDate, pdfText } from "@/lib/pdf/text";
import { clock, type Timeline, type TimelineEntry } from "./event-timeline";
import { attemptOptions, LIFTS, projectedTotals, rackText, type GameplanDoc } from "./gameplan";
import type { PrepItem } from "./prep-checklist";

const MARGIN = 30;
const WORD = { squat: "Squat", bench: "Bench press", deadlift: "Deadlift" } as const;
const PAPER = { letter: [612, 792], a4: [595.28, 841.89] };
const STAGE = { early: "Before competition", travel: "Travel and packing", day_before: "Night before", meet_day: "Meet day" };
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
  status: "approved" | "draft" | "cleo";
  approvedAt: string | null;
  updatedAt: string | null;
  outdatedBy?: number | null;
  paper?: keyof typeof PAPER;
  incrementKg?: number;
  weightClass?: string | null;
  category?: string | null;
  session?: string | null;
  flight?: string | number | null;
  sessionStart?: string | null;
  sessionConfirmed?: boolean;
  generatedAt?: string;
  plan: GameplanDoc;
  timeline: Timeline;
  checklist: PrepItem[];
};

type Cell = { text: string; bold?: boolean; ink?: RGB; fill?: RGB; check?: { name: string; checked: boolean } };
type Column = { title: string; width: number; align?: "left" | "right" | "center" };

function timing(entry: TimelineEntry | undefined, meetDate: string) {
  if (!entry) return "To confirm";
  if (entry.at == null) return entry.relative ?? "To confirm";
  const time = entry.to != null && entry.from != null && entry.to - entry.from >= 5
    ? `${clock(entry.from)}–${clock(entry.to)}` : clock(entry.at);
  return `${entry.date !== meetDate ? pdfDate(entry.date, { year: "never" }) + " " : ""}${time}`;
}

const TIMING = { confirmed: "Confirmed", recommended: "Planned", estimated: "Estimated", unconfirmed: "Unconfirmed" };
const FILE_PART = (s: string) => s.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 70);

export function gameplanFileName(input: Pick<GameplanPdfInput, "athlete" | "meet" | "date" | "version">) {
  const { athlete, meet, date, version } = input;
  return `${FILE_PART(athlete)}_${FILE_PART(meet)}_${date}_Gameplan-${version ? `v${version}` : "draft"}.pdf`;
}

export async function buildGameplanPdf(input: GameplanPdfInput): Promise<File> {
  const { athlete, meet, date, plan, timeline } = input;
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
  const status = input.version ? `Version ${input.version} · ${input.status === "approved" ? "Approved" : "Draft"}` : "Unsaved draft";
  doc.setProperties({ title: `${athlete} – ${meet} Gameplan`, author: "JF Effect", subject: status });
  let y = MARGIN;
  const fields: { page: number; name: string; x: number; y: number; width: number; height: number; checked?: boolean }[] = [];

  function font(size: number, bold = false, ink = color.ink) {
    doc.setFont("Inter", bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.setTextColor(...ink);
  }

  function newPage() {
    doc.addPage(format);
    font(8, true);
    const label = doc.splitTextToSize(pdfText(`${athlete} · ${meet}`), inner - 100)[0];
    doc.text(label, MARGIN, MARGIN);
    font(8, false, color.body);
    doc.text(pdfText(status), width - MARGIN, MARGIN, { align: "right" });
    y = MARGIN + 13;
  }

  function heading(title: string) {
    doc.setFillColor(...color.ink);
    doc.rect(MARGIN, y, inner, 18, "F");
    font(11, true, [255, 255, 255]);
    doc.text(pdfText(title), MARGIN + 6, y + 12.5);
    y += 18;
  }

  function checkbox(name: string, checked: boolean, x: number, top: number) {
    doc.setDrawColor(...color.muted);
    doc.setLineWidth(0.55);
    doc.setFillColor(255, 255, 255);
    doc.rect(x, top, 9, 9, "FD");
    fields.push({ page: doc.getNumberOfPages() - 1, name, x: x + 0.6, y: height - top - 8.4, width: 7.8, height: 7.8, checked });

  }

  function table(title: string, columns: Column[], groups: (string | Cell)[][][], size = 10) {
    if (!groups.length) return;
    const leading = size * 1.17;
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
      heading(label);
      if (!labels) return;
      doc.setFillColor(...color.surfaceStrong);
      doc.rect(MARGIN, y, inner, 16, "F");
      let x = MARGIN;
      font(9, true, color.body);
      for (const col of columns) {
        doc.text(pdfText(col.title), col.align === "right" ? x + col.width - 6 : col.align === "center" ? x + col.width / 2 : x + 6, y + 11, { align: col.align ?? "left" });
        x += col.width;
      }
      y += 16;
    };
    const total = blocks.reduce((sum, block) => sum + block.height, 0);
    const first = blocks[0];
    if (y + topHeight + (total <= room ? total : first.height <= room ? first.height : measure(first.cells[0])) > bottom) newPage();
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
        let x = MARGIN;
        for (const [i, cell] of row.entries()) {
          const col = columns[i];
          const fill = cell.fill ?? (index % 2 ? color.surface : null);
          if (fill) {
            doc.setFillColor(...fill);
            doc.rect(x, y, col.width, h, "F");
          }
          if (cell.check) checkbox(cell.check.name, cell.check.checked, x + (col.width - 9) / 2, y + (h - 9) / 2);
          font(size, cell.bold, cell.ink);
          doc.text(cell.lines, col.align === "right" ? x + col.width - 6 : col.align === "center" ? x + col.width / 2 : x + 6, y + size + 1, { align: col.align ?? "left", lineHeightFactor: 1.17 });
          x += col.width;
        }
        y += h;
        index++;
      }
    }
    y += 9;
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

  line(athlete, 17, true);
  line(`${meet} · ${pdfDate(date, { year: "always" })}`, 12, true);
  line([input.location, input.zone, input.weightClass ? `${String(input.weightClass).replace(/\s*kg$/i, "")} kg` : null, input.category, input.session, input.flight ? `Flight ${input.flight}` : null].filter(Boolean).join(" · "), 10);
  line(`Arrival ${timing(byKey.get("arrive"), date)}   |   Weigh-in ${timing(byKey.get("weigh_in"), date)}   |   Session ${timing(session, date)}`, 10);
  line(`Squat rack ${rackText(plan.equipment.racks.squat) || "To confirm"}   |   Bench rack ${rackText(plan.equipment.racks.bench) || "To confirm"}`, 10);
  if (input.outdatedBy) line(`Version ${input.outdatedBy} is the current approved plan`, 9, true);
  y += 5;

  const optionColumns: Column[] = [{ title: "Lift", width: inner - 346 }, { title: "Attempt", width: 76 }, weights("Conservative", 90), weights("Preferred", 90), weights("Aggressive", 90)];
  table("Attempt strategy  ·  All weights in kg", optionColumns, LIFTS.map((lift) => attemptOptions(plan.attempts[lift], step).map((option, index) => [
    index === 0 ? { text: WORD[lift], bold: true } : "",
    ATTEMPT[index],
    weight(option.conservative),
    { text: weight(option.preferred), bold: true, ink: option.preferred == null ? color.muted : color.bad, fill: color.surfaceStrong },
    weight(option.aggressive),
  ])), 11);
  const totals = projectedTotals(plan, step);
  const projected = (["conservative", "preferred", "aggressive"] as const)
    .flatMap(option => totals[option] == null ? [] : [`${option} ${totals[option]}`]);
  line(
    [totals.opening == null ? "Opening total pending" : `Opening total ${totals.opening}`,
      projected.length ? `Projected if made: ${projected.join(" · ")}` : "Projections need a complete sequence"].join("   |   "),
    10, true, totals.preferred != null ? color.bad : color.body,
  );
  if (LIFTS.some((lift) => plan.attempts[lift]?.second != null || plan.attempts[lift]?.third != null)) {
    line("After a make, choose a legal increase. After a miss, consider repeating the weight.", 9, false, color.body);
  }
  y += 5;

  const timelineItems = entries.filter((entry) =>
    ["depart", "arrive", "weigh_in", "session", "event_start", "post_weigh_in_meal", "equipment_check", "rack_heights", "submit_openers", "finish"].includes(entry.key)
    || /_(warmup|1)$/.test(entry.key) && (entry.kind === "warmup" || entry.kind === "attempt"))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.at ?? Infinity) - (b.at ?? Infinity));
  const timelineColumns: Column[] = [{ title: "Done", width: 32, align: "center" }, { title: "Venue time", width: 126 }, { title: "Action", width: inner - 230 }, { title: "Timing", width: 72 }];
  table("Competition timeline", timelineColumns, timelineItems.map((entry) => [[
    ["attempt", "finish", "event"].includes(entry.kind) ? "" : boxed(`timeline_${entry.key}`),
    timing(entry, date), entry.label, TIMING[entry.status],
  ]]));

  function addNotes() {
    if (y + 55 > bottom) newPage();
    heading("Adjustments and notes");
    doc.setDrawColor(...color.lineStrong);
    doc.setLineWidth(0.55);
    doc.rect(MARGIN, y + 4, inner, 33);
    fields.push({ page: doc.getNumberOfPages() - 1, name: "adjustments_and_notes", x: MARGIN + 3, y: height - y - 34, width: inner - 6, height: 28 });
    y += 46;
  }
  if (y + 55 <= bottom) addNotes();
  const warmupRowCount = LIFTS.reduce((count, lift) => count + (plan.warmups[lift]?.rows.length ?? 0), 0);
  if (warmupRowCount >= 8 && y > height * 0.55) newPage();

  for (const lift of LIFTS) {
    const warmups = plan.warmups[lift]?.rows ?? [];
    const opener = plan.attempts[lift]?.opener;
    if (!warmups.length && opener == null) continue;
    const openerAt = byKey.get(`${lift}_1`);
    const warmupColumns: Column[] = [
      { title: "Done", width: 32, align: "center" }, { title: "Venue time", width: 126 },
      weights("kg", 56), weights("Reps", 48), weights("Before opener", 84), { title: "Cue", width: inner - 346 },
    ];
    const rows: (string | Cell)[][] = warmups.map((row, index) => {
      const minutes = row.minutesBefore;
      const clockTime = openerAt?.at != null && minutes != null
        ? timing({ ...openerAt, at: openerAt.at - minutes, from: null, to: null }, date) : "–";
      return [boxed(`warmup_${lift}_${index + 1}`), clockTime === "–" ? clockTime : `~${clockTime}`, String(row.kg), String(row.reps), minutes == null ? "–" : `${minutes} min`, row.note ?? ""];
    });
    if (opener != null) {
      rows.push(["", timing(openerAt && { ...openerAt, from: null, to: null }, date), { text: String(opener), ink: color.bad, bold: true }, "1", "0 min", { text: "Platform opener", ink: color.bad, bold: true }]);
    }
    const cues = plan.cues[lift] ?? [];
    table(`${WORD[lift]} warm-ups`, warmupColumns, [rows], 10.5);
    if (cues.length) table(`${WORD[lift]} cues`, [{ title: "", width: inner }], cues.map((cue) => [[cue]]));
  }

  const timelineChecklist = new Set(["weigh_in", "schedule", "md_weighed_in", "md_ate"]);
  for (const owner of ["athlete", "coach"] as const) {
    const rows = input.checklist.filter((item) => item.priority === "critical" && item.state !== "na" && (item.owner === owner || item.owner === "both" && owner === "coach") && !timelineChecklist.has(item.key));
    table(owner === "athlete" ? "Athlete checklist" : "Coach checklist", [
      { title: "Done", width: 32, align: "center" }, { title: "When", width: 112 }, { title: "Requirement", width: inner - 144 },
    ], rows.map((row) => [[boxed(`checklist_${row.key}`, row.state === "done"), STAGE[row.stage], row.label]]));
  }

  const instructions = [
    ...plan.instructions,
    ...(plan.equipment.gear.length ? [`Equipment — ${plan.equipment.gear.join(", ")}`] : []),
    ...plan.day.afterWeighIn.map((text) => `After weigh-in — ${text}`),
    ...plan.day.during.map((text) => `Between lifts — ${text}`),
    ...(plan.day.caffeine ? [`Caffeine — ${plan.day.caffeine}`] : []),
    ...plan.day.notes,
    ...plan.contacts.map((contact) => [contact.role, contact.name, contact.phone, contact.responsibility].filter(Boolean).join(" · ")),
  ];
  table("Coaching instructions and contacts", [{ title: "", width: inner }], instructions.map((text) => [[text]]));

  if (!fields.some(field => field.name === "adjustments_and_notes")) addNotes();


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
  for (const { page, name, checked, x, y, width, height } of fields) {
    const dimensions = { x, y, width, height, borderWidth: 0 };
    if (checked !== undefined) {
      const field = form.createCheckBox(name);
      field.addToPage(pdf.getPage(page), dimensions);
      if (checked) field.check();
    } else {
      const field = form.createTextField(name);
      field.enableMultiline();
      field.setMaxLength(450);
      field.addToPage(pdf.getPage(page), { ...dimensions, font: textFont });
      field.setFontSize(10);
    }
  }
  const bytes = await pdf.save({ useObjectStreams: false });
  return new File([new Uint8Array(bytes)], fileName, { type: "application/pdf" });
}
