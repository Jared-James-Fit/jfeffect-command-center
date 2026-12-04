import { type CleanSportFile } from "./clean-sport";

export async function readCleanSportFiles(db: any, clientIds: string[]): Promise<CleanSportFile[]> {
  if (!clientIds.length) return [];
  const { data, error } = await db.from("documents").select("id,client_id,title,clean_sport")
    .in("client_id", clientIds).is("deleted_at", null)
    .or("clean_sport.not.is.null,title.ilike.%clean%sport%,title.ilike.%true%sport%,title.ilike.%cces%,title.ilike.%sic%,title.ilike.%sport%integrity%canada%")
    .order("updated_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}
