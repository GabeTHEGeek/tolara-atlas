import { marketPay, type PayRank } from "../payRank.js";
import { SENIORITY_LABELS } from "../types.js";

/**
 * ▲ Above market / ▼ Below market -- the top or bottom quarter of posted pay
 * among open roles at the same level. See payRank.ts.
 */
export default function MarketPayTag({ rank }: { rank: PayRank | null }) {
  const side = marketPay(rank);
  if (!rank || !side) return null;
  const level = SENIORITY_LABELS[rank.seniority];
  const sample = `${rank.sampleSize.toLocaleString()} ${level} PM roles with a posted band`;
  const title =
    side === "above"
      ? `Pays more than ${Math.min(99, rank.percentile)}% of the ${sample}.`
      : `Pays less than ${Math.min(99, 100 - rank.percentile)}% of the ${sample}.`;
  return (
    <span className={`fresh-tag is-${side}-market`} title={title}>
      <span aria-hidden="true">{side === "above" ? "▲" : "▼"}</span> {side === "above" ? "Above market" : "Below market"}
    </span>
  );
}
