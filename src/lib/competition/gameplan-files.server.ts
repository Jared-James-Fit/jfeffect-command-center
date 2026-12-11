import { recordDocument } from "@/lib/documents/documents.server";
import { briefingExport } from "./briefing.server";
import { buildGameplanPdf } from "./gameplan-pdf";
import { loadPrep, PLAN_COLS } from "./prep.server";

export async function fileApprovedGameplan(sb: any, competitionId: string, versionId: string, actor: string, prepareOnly = false) {
  const readFile = () => sb.from("documents").select("id, title")
    .eq("linked_kind", "competition_gameplan").eq("linked_id", versionId).is("deleted_at", null).maybeSingle();
  const [{ data: version, error: versionError }, first] = await Promise.all([
    sb.from("competition_gameplans").select(PLAN_COLS).eq("competition_id", competitionId).eq("id", versionId).maybeSingle(),
    readFile(),
  ]);
  if (versionError || first.error) throw versionError ?? first.error;
  if (!version?.approved_at || !(version.shared_at || prepareOnly && version.briefing_snapshot)) {
    throw new Error("Prepare the approved briefing before filing its PDF.");
  }

  let document = first.data;
  if (!document) {
    const prep = await loadPrep(sb, competitionId, { coach: true });
    const file = await buildGameplanPdf({ ...briefingExport(prep, version), generatedAt: version.approved_at });
    const recorded = await recordDocument(sb, {
      ownerUserId: version.approved_by ?? actor,
      clientId: version.client_id,
      category: "client_document",
      title: `${String(prep.competition.name).slice(0, 165)} · Gameplan v${version.version}`,
      tags: ["Competition", "Gameplan"],
      visibility: version.shared_at ? "client" : "coach",
      source: "export",
      linkedKind: "competition_gameplan",
      linkedId: versionId,
      file: { data: file, name: file.name },
    });
    document = recorded.ok ? recorded.document : (await readFile()).data;
    if (!document) throw new Error(recorded.ok ? "Couldn't file the PDF" : recorded.error);
  }

  if (prepareOnly) return document.id as string;
  const { error } = await sb.from("competition_resources").upsert({
    id: document.id,
    competition_id: competitionId,
    client_id: version.client_id,
    kind: "document",
    title: document.title,
    document_id: document.id,
    added_by: version.approved_by ?? actor,
  }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
  return document.id as string;
}
