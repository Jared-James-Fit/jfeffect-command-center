import { meetsFromOplCsv, parseCsv } from "./opl";
const normalize = (value: unknown) => String(value ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
const meetName = (value: unknown) => normalize(String(value ?? "").replace(/\b20\d{2}\b/g, ""));
export function parseResultSource(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Paste an OpenPowerlifting athlete profile URL."); }
  const match = /^\/u\/([a-z0-9]{2,80})\/?$/i.exec(url.pathname);
  if (url.protocol !== "https:" || !["openpowerlifting.org", "www.openpowerlifting.org", "openipf.org", "www.openipf.org"].includes(url.hostname) || url.username || url.password || url.port || !match)
    throw new Error("Currently supported: OpenPowerlifting or OpenIPF athlete profile links. Other scoresheets can be entered manually.");
  const slug = match[1].toLowerCase();
  return { slug, url: `https://www.openpowerlifting.org/u/${slug}` };
}
export function matchImportedMeet(csv: string, athlete: string, comp: { name: string; meet_date: string; meet_end_date?: string | null; weight_class?: string | null; equipment_event?: string | null; division?: string | null }) {
  const rows = parseCsv(csv);
  if (!rows.length || rows.some(row => normalize(row.Name) !== normalize(athlete))) throw new Error("The profile name does not match this athlete. Verify the profile link.");
  const cls = String(comp.weight_class ?? "").replace(/[^0-9+]/g, "");
  const event = /bench.only|bench press only/i.test(comp.equipment_event ?? "") ? "B" : "SBD";
  const matchingRows = rows.filter(r => r.Date >= comp.meet_date && r.Date <= (comp.meet_end_date ?? comp.meet_date) && meetName(r.MeetName) === meetName(comp.name) && (!cls || cls === String(r.WeightClassKg ?? "").replace(/[^0-9+]/g, "")) && (r.Event || "SBD").toUpperCase() === event);
  // Do not silently choose the Open division when the meet has multiple entries.
  const division = normalize(comp.division);
  const knownDivision = /^(open|fou|mou|fo|mo)$/.test(division) ? "open" : division;
  const sameDivision = matchingRows.filter(r => normalize(r.Division) === knownDivision);
  const selected = sameDivision.length ? sameDivision : matchingRows;
  if (selected.length !== 1) throw new Error("No unique matching result yet. Verify the meet name, date, class and division, or enter results manually.");
  const headers = Object.keys(selected[0]);
  const quoted = (v: string) => '"' + v.replace(/"/g, '""') + '"';
  const single = headers.join(",") + "\n" + headers.map(h => quoted(selected[0][h])).join(",");
  const matches = meetsFromOplCsv(single).filter(m => m.date >= comp.meet_date && m.date <= (comp.meet_end_date ?? comp.meet_date) && meetName(m.name) === meetName(comp.name) && (!cls || cls === String(m.weightClass ?? "").replace(/[^0-9+]/g, "")) && m.event === event);
  if (matches.length !== 1) throw new Error("No unique matching result yet. Verify the meet name, date, class and event, or enter results manually.");
  const match = matches[0];
  if (match.total == null && !match.place) throw new Error("The result is incomplete; wait for the published result or enter it manually.");
  return match;
}
