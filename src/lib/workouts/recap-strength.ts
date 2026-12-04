import { compLiftFromName } from "@/lib/analytics/sbd-split";
import { formatLoad, formatMultiple, LIFT_NAME, pickBoard, rankOf, type BoardMode, type StrengthRow } from "@/lib/strength-board";

export function recapStrength(
  rows: StrengthRow[],
  baseline: StrengthRow[] | undefined,
  exerciseName: string | undefined,
  completionDate: string | undefined,
  unit: "kg" | "lb",
) {
  const lift = compLiftFromName(exerciseName);
  if (!lift || !completionDate) return null;
  const sex = rows.find((row) => row.is_me && row.lift === lift)?.sex;
  if (!sex) return null;
  const candidates = (["absolute", "p4p"] as const).flatMap((mode: BoardMode) => (["total", lift] as const).flatMap((category) => {
    const board = pickBoard(rows, mode, category, sex, Infinity);
    const me = board.me;
    const rank = me && rankOf(me, mode, sex);
    if (!me || rank == null || me.source !== "training" || board.count < 2) return [];
    const old = baseline && pickBoard(baseline, mode, category, sex).me;
    const oldRank = old && rankOf(old, mode, sex);
    const improved = old && (mode === "absolute" ? me.kg > old.kg + 0.01 : Number(me.bw_multiple) > Number(old.bw_multiple) + 0.001);
    const change = oldRank != null && improved ? oldRank - rank : 0;
    const sameSession = me.lifted_at.slice(0, 10) === completionDate.slice(0, 10);
    if (!sameSession || (change <= 0 && rank > 10)) return [];
    const next = board.top.find((r) => rankOf(r, mode, sex) === rank - 1);
    const below = board.top.find((r) => rankOf(r, mode, sex) === rank + 1);
    const score = mode === "absolute" ? formatLoad(me.kg, unit) : `${formatMultiple(me.bw_multiple)} bodyweight`;
    return [{
      lift: category, division: sex, mode, next, below, me, unit,
      score: (change > 0 ? 50 + change : 0) + (rank <= 3 ? 20 : 0) + (category === "total" ? 3 : 1),
      moment: {
        title: `${LIFT_NAME[category]} · ${mode === "absolute" ? "absolute" : "pound for pound"}`,
        value: `#${rank}`,
        detail: [score, `${board.count} ranked`, change > 0 ? `Up ${change} since your last Hall standings` : null].filter(Boolean).join(" · "),
        exceptional: change > 0 && (rank <= 3 || change >= 3),
      },
    }];
  }));
  return candidates.sort((a, b) => b.score - a.score)[0] ?? null;
}
