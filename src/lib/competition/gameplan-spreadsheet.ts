import { strToU8, zipSync } from "fflate";
import { toast } from "sonner";
import { saveFiles } from "@/lib/file-share";
import { gameplanFileStem } from "./gameplan-export";
import type { GameplanPdfInput } from "./gameplan-pdf";
import { athleteGameplan, LIFTS } from "./gameplan";
import { selectedWorksheetWeight, worksheetOptions, WORKSHEET_ATTEMPTS, WORKSHEET_OPTIONS } from "./worksheet";

type SpreadsheetInput = Pick<GameplanPdfInput, "athlete" | "meet" | "date" | "version" | "status" | "plan">;
type CellValue = string | number | null | undefined;
type Row = { values: CellValue[]; styles?: number[]; height?: number };

const MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const SHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const LIFT_NAME = { squat: "Squat", bench: "Bench press", deadlift: "Deadlift" };
const ATTEMPT_NAME = { opener: "Opener", second: "Second", third: "Third" };
const STATUS_NAME = { shared: "Shared", approved: "Approved", draft: "Draft", cleo: "Draft" };
const STYLE = { header: 1, lower: 2, middle: 3, top: 4, selected: 5, notes: 6 };

function xmlText(value: string) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function workbookRows(input: SpreadsheetInput): Row[] {
  const plan = input.status === "shared" ? athleteGameplan(input.plan) : input.plan;
  const header = (...values: string[]): Row => ({ values, styles: values.map(() => STYLE.header) });
  return [
    header("Competition Gameplan"),
    { values: [input.athlete, input.meet, input.date, input.version ? `Version ${input.version}` : null, STATUS_NAME[input.status]] },
    { values: [] },
    header("Lift", "Attempt", ...WORKSHEET_OPTIONS.map(option => `${option} (kg)`), "Selected (kg)"),
    ...LIFTS.flatMap(lift => WORKSHEET_ATTEMPTS.map(key => ({
      values: [LIFT_NAME[lift], ATTEMPT_NAME[key], ...worksheetOptions(plan.attempts[lift], key), selectedWorksheetWeight(plan.attempts[lift], key)],
      styles: [0, 0, STYLE.lower, STYLE.middle, STYLE.top, STYLE.selected],
    }))),
    { values: [] },
    header("Lift", "Warm-up", "Weight (kg)", "Reps", "Min before opener", "Rack height", "Safety height", "Warm-up note"),
    ...LIFTS.flatMap(lift => (plan.warmups[lift]?.rows ?? []).map((row, index) => ({
      values: [LIFT_NAME[lift], index + 1, row.kg, row.reps, row.minutesBefore,
        plan.equipment.racks[lift]?.height, plan.equipment.racks[lift]?.safety, row.note],
      styles: [0, 0, 0, 0, 0, 0, 0, STYLE.notes],
    }))),
    { values: [] },
    header("Lift", "Rack height", "Safety height", "Foot blocks", "", "", "Lift notes", "Technical cues"),
    ...LIFTS.map(lift => {
      const rack = plan.equipment.racks[lift];
      const note = plan.attempts[lift]?.note;
      const cues = plan.cues[lift] ?? [];
      return {
        values: [LIFT_NAME[lift], rack?.height, rack?.safety, rack?.footBlocks, null, null, note, cues.join("\n")],
        styles: [0, 0, 0, 0, 0, 0, STYLE.notes, STYLE.notes],
        height: Math.min(150, Math.max(18, 15 * Math.max(cues.length, Math.ceil((note?.length ?? 0) / 38)))),
      };
    }),
  ];
}

function worksheetXml(rows: Row[]) {
  const columns = [20, 31, 16, 15, 21, 16, 42, 54].map((width, index) =>
    `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("");
  const sheetData = rows.map(({ values, styles, height }, row) => {
    const rowNumber = row + 1;
    const cells = values.map((value, col) => {
      const address = `${String.fromCharCode(65 + col)}${rowNumber}`;
      const prefix = `<c r="${address}"${styles?.[col] ? ` s="${styles[col]}"` : ""}`;
      if (value == null) return `${prefix}/>`;
      if (typeof value === "number") return `${prefix}><v>${value}</v></c>`;
      return `${prefix} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
    }).join("");
    return `<row r="${rowNumber}"${height ? ` ht="${height}" customHeight="1"` : ""}>${cells}</row>`;
  }).join("");
  return `<worksheet xmlns="${SHEET_NS}"><cols>${columns}</cols><sheetData>${sheetData}</sheetData></worksheet>`;
}

function stylesXml() {
  const fills = ["ECEEF1", "FCE9EA", "FAF5C6", "E6F4EE"].map(color =>
    `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`).join("");
  const formats = [[0, 0], [1, 2], [0, 3], [0, 4], [0, 5], [1, 0]].map(([fontId, fillId]) =>
    `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0" applyFont="1" applyFill="1"/>`).join("");
  return `<styleSheet xmlns="${SHEET_NS}">
    <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
    <fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills}</fills>
    <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="7">${formats}<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`;
}

/** An editable workbook with numeric weights and literal note cells. */
export function buildGameplanSpreadsheet(input: SpreadsheetInput): File {
  const parts = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${MIME}.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
    </Types>`,
    "_rels/.rels": `<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${OFFICE_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${SHEET_NS}" xmlns:r="${OFFICE_REL}"><sheets><sheet name="Gameplan" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${PACKAGE_REL}">
      <Relationship Id="rId1" Type="${OFFICE_REL}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${OFFICE_REL}/styles" Target="styles.xml"/>
    </Relationships>`,
    "xl/styles.xml": stylesXml(),
    "xl/worksheets/sheet1.xml": worksheetXml(workbookRows(input)),
  };
  const bytes = zipSync(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, strToU8(xml)])));
  return new File([Uint8Array.from(bytes)], `${gameplanFileStem(input)}.xlsx`, { type: MIME });
}

export async function deliverGameplanSpreadsheet(input: SpreadsheetInput) {
  const file = buildGameplanSpreadsheet(input);
  const outcome = await saveFiles([file]);
  if (outcome === "again") {
    toast("Gameplan spreadsheet is ready", {
      duration: 20_000,
      action: { label: "Save", onClick: () => void saveFiles([file]) },
    });
  } else if (outcome === "saved") {
    toast.success("Gameplan spreadsheet downloaded");
  } else if (outcome === "failed") {
    throw new Error("Couldn’t save the spreadsheet. Try again.");
  }
}
