import { db } from "../src/lib/db";

const closed = (await db.autoTrade.findMany({ where: { status: { not: "open" } } }))
  .filter((t) => t.exitPrice != null);
const pct = (a: number, b: number) => (b ? (100 * a / b).toFixed(1) + "%" : "n/a");

console.log(`=== AutoTrade closed: ${closed.length} ===`);
const group = (key: (t: any) => string) => {
  const g: Record<string, any[]> = {};
  for (const t of closed) (g[key(t)] ??= []).push(t);
  for (const [k, v] of Object.entries(g).sort()) {
    const w = v.filter((t) => (t.pnlPct ?? 0) > 0).length;
    const avg = v.reduce((a, t) => a + (t.pnlPct ?? 0), 0) / v.length;
    console.log(`${k.padEnd(28)} n=${String(v.length).padEnd(5)} win=${pct(w, v.length).padEnd(7)} avgPnl=${avg.toFixed(2)}%`);
  }
};
console.log("--- theo exitKind");
group((t) => t.exitKind ?? "unknown");
console.log("--- theo side × exitKind");
group((t) => `${t.side} / ${t.exitKind ?? "?"}`);
console.log("--- theo leverage");
group((t) => "lev " + (t.leverage >= 20 ? "x20+" : t.leverage >= 15 ? "x15-19" : t.leverage >= 10 ? "x10-14" : "x<10"));
console.log("--- theo score");
group((t) => "score " + (t.score == null ? "n/a" : t.score >= 70 ? "70+" : t.score >= 60 ? "60-69" : "<60"));

const sugg = await db.suggestion.findMany({ where: { resolvedAt: { not: null } } });
if (sugg.length) {
  console.log(`\n=== Suggestion resolved: ${sugg.length} (slPct DA CO SO BO HOP) ===`);
  console.log("outcomes:", [...new Set(sugg.map((s) => s.outcome))].join(", "));
  const g2: Record<string, any[]> = {};
  for (const s of sugg) {
    const b = s.slPct <= 0.4 ? "sl<=0.4" : s.slPct <= 1 ? "sl0.5-1" : s.slPct <= 2 ? "sl1-2" : "sl>2";
    (g2[b] ??= []).push(s);
  }
  for (const [b, v] of Object.entries(g2).sort()) {
    const w = v.filter((s) => (s.pnlPct ?? 0) > 0).length;
    console.log(`${b.padEnd(10)} n=${String(v.length).padEnd(5)} win=${pct(w, v.length)}`);
  }
}
process.exit(0);
