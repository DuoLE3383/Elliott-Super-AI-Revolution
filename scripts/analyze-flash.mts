import { db } from "../src/lib/db";

const sugg = await db.suggestion.findMany({ where: { resolvedAt: { not: null } } });
const win = (s: any) => (s.pnlPct ?? 0) > 0;
const avg = (arr: any[]) => arr.length ? arr.reduce((a, s) => a + (s.pnlPct ?? 0), 0) / arr.length : NaN;

console.log("=== Suggestion resolved theo TF ===");
const byTf: Record<string, any[]> = {};
for (const s of sugg) (byTf[s.interval] ??= []).push(s);
for (const [tf, arr] of Object.entries(byTf).sort()) {
  console.log(`${tf.padEnd(5)} n=${String(arr.length).padStart(7)} win=${(100 * arr.filter(win).length / arr.length).toFixed(1)}% avgPnl=${avg(arr).toFixed(2)}%`);
}

const target = process.argv[2] ?? "1m";
const t = byTf[target] ?? [];
console.log(`\n=== ${target} chi tiet (n=${t.length}) ===`);
for (const [lo, hi] of [[0, 0.55], [0.55, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, null]] as [number, number | null][]) {
  const b = t.filter((s) => s.prob >= lo && (hi == null || s.prob < hi));
  if (b.length) console.log(`prob ${lo}-${hi ?? "+"}: n=${b.length} win=${(100 * b.filter(win).length / b.length).toFixed(1)}% avgPnl=${avg(b).toFixed(2)}%`);
}

const days = new Set(t.map((s) => new Date(s.createdAt).toISOString().slice(0, 10))).size || 1;
const cur = t.filter((s) => s.auc >= 0.74 && s.acc >= 72 && s.prob >= 0.6);
const flash = t.filter((s) => s.auc >= 0.7 && s.acc >= 70 && s.prob >= 0.55);
const curKeys = new Set(cur.map((s) => s.id));
const extra = flash.filter((s) => !curKeys.has(s.id));
console.log(`\nNgung hien tai (auc.74/acc72/prob.60): ${cur.length} signal ~ ${(cur.length / days).toFixed(1)}/ngay`);
console.log(`FLASH ha nguong (auc.70/acc70/prob.55): ${flash.length} ~ ${(flash.length / days).toFixed(1)}/ngay`);
console.log(`Bucket THEM MA FLASH se an: n=${extra.length} win=${extra.length ? (100 * extra.filter(win).length / extra.length).toFixed(1) : "-"}% avgPnl=${extra.length ? avg(extra).toFixed(2) : "-"}%`);
console.log("(luu y: pnlPct cua Suggestion chua kiem tra semantics — so win bang outcome truc tiep de doi chieu)");
process.exit(0);
