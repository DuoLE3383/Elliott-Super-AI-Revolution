import { db } from "../src/lib/db";

const closed = (await db.autoTrade.findMany({ where: { status: { not: "open" } } }))
  .filter((t) => t.exitPrice != null);

console.log(`=== AutoTrade closed: ${closed.length} — re-tag theo hinh hoc ===`);
let trueLoss = { n: 0, pnl: 0 }, trueWin = { n: 0, pnl: 0 };
for (const t of closed) {
  const short = t.side === "SHORT";
  const profit = (short ? t.exitPrice! < t.entryPrice : t.exitPrice! > t.entryPrice);
  const g = profit ? trueWin : trueLoss;
  g.n++; g.pnl += t.pnlPct ?? 0;
  if (t.exitKind === "sl" && profit)
    console.log(`  MISLABEL ${t.symbol} ${t.interval} ${t.side} tagged=sl but PROFIT +${(t.pnlPct ?? 0).toFixed(2)}% basis=${t.exitBasis ?? "?"}`);
  if (t.exitKind === "trail" && !profit)
    console.log(`  MISLABEL ${t.symbol} ${t.interval} ${t.side} tagged=trail but LOSS ${(t.pnlPct ?? 0).toFixed(2)}% basis=${t.exitBasis ?? "?"}`);
}
console.log(`TRUE losers : n=${trueLoss.n} avg=${(trueLoss.pnl / Math.max(1, trueLoss.n)).toFixed(2)}%`);
console.log(`TRUE winners: n=${trueWin.n}  avg=${(trueWin.pnl / Math.max(1, trueWin.n)).toFixed(2)}%`);
console.log(`Expectancy/lenh: ${((trueLoss.pnl + trueWin.pnl) / Math.max(1, closed.length)).toFixed(2)}%`);

console.log(`\n=== AutoTrade that — theo prob ===`);
const gb: Record<string, { n: number; w: number; pnl: number }> = {};
for (const t of closed) {
  const p = t.prob ?? 0;
  const b = p >= 0.8 ? ">=0.80" : p >= 0.7 ? "0.70-0.79" : p >= 0.6 ? "0.60-0.69" : "<0.60";
  const g = (gb[b] ??= { n: 0, w: 0, pnl: 0 });
  g.n++; g.pnl += t.pnlPct ?? 0; if ((t.pnlPct ?? 0) > 0) g.w++;
}
for (const [b, g] of Object.entries(gb).sort().reverse())
  console.log(`${b.padEnd(10)} n=${String(g.n).padEnd(4)} win=${(100 * g.w / g.n).toFixed(0)}% avgPnl=${(g.pnl / g.n).toFixed(2)}%`);

const sugg = await db.suggestion.findMany({ where: { resolvedAt: { not: null } } });
console.log(`\n=== Suggestion ${sugg.length} — theo prob bucket ===`);
const gp: Record<string, { n: number; w: number; pnl: number }> = {};
for (const s of sugg) {
  const b = s.prob >= 0.9 ? ">=0.90" : s.prob >= 0.8 ? "0.80-0.89" : s.prob >= 0.7 ? "0.70-0.79"
    : s.prob >= 0.6 ? "0.60-0.69" : s.prob >= 0.55 ? "0.55-0.59" : "<0.55";
  const g = (gp[b] ??= { n: 0, w: 0, pnl: 0 });
  g.n++; g.pnl += s.pnlPct ?? 0; if ((s.pnlPct ?? 0) > 0) g.w++;
}
for (const [b, g] of Object.entries(gp).sort().reverse())
  console.log(`${b.padEnd(10)} n=${String(g.n).padEnd(7)} win=${(100 * g.w / g.n).toFixed(1)}% avgPnl=${(g.pnl / g.n).toFixed(3)}%`);

console.log(`\n=== Suggestion — theo bias ===`);
const gbias: Record<string, { n: number; w: number; pnl: number }> = {};
for (const s of sugg) {
  const g = (gbias[s.bias] ??= { n: 0, w: 0, pnl: 0 });
  g.n++; g.pnl += s.pnlPct ?? 0; if ((s.pnlPct ?? 0) > 0) g.w++;
}
for (const [b, g] of Object.entries(gbias))
  console.log(`${b.padEnd(8)} n=${String(g.n).padEnd(7)} win=${(100 * g.w / g.n).toFixed(1)}% avgPnl=${(g.pnl / g.n).toFixed(3)}%`);
process.exit(0);
