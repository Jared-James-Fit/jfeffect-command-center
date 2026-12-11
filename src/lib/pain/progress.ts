export type PainProgress = {
  created_at: string;
  status: "better" | "same" | "worse" | "resolved" | "unsure";
  score: number | null;
};

export function latestPainProgress(
  updates: PainProgress[] | null | undefined,
): PainProgress | null {
  return (updates ?? []).reduce<PainProgress | null>(
    (latest, update) => (!latest || update.created_at > latest.created_at ? update : latest),
    null,
  );
}
