import { db } from "../src/lib/db";
const done = (await db.autoTrade.findMany({ orderBy: { entryTime: "asc" } }))
  .filter((t) => t.exitPrice != null);

const byCombo: Record<string, typeof done> = {};
for (const t of done) {
  const k = `${t.symbol}|${t.interval}|${t.side}`;
  (byCombo[k] ??= []).push(t);
}

console.log(`=== combo mo nhieu nhat ===`);
for (const [k, arr] of Object.entries(byCombo).sort((a, b) => b[1].length - a[1].length).slice(0, 8)) {
  const w = arr.filter((t) => (t.pnlPct ?? 0) > 0).length;
  const avg = arr.reduce((s, t) => s + (t.pnlPct ?? 0), 0) / arr.length;
  console.log(`${k.padEnd(28)} n=${String(arr.length).padEnd(3)} win=${(100 * w / arr.length).toFixed(0)}% avgPnl=${avg.toFixed(2)}%`);
}

console.log(`\n=== reopen sau lenh thua cung combo ===`);
const fast = { n: 0, w: 0, pnl: 0 }, slow = { n: 0, w: 0, pnl: 0 }, fresh = { n: 0, w: 0, pnl: 0 };
for (const arr of Object.values(byCombo)) {
  for (let i = 0; i < arr.length; i++) {
    const t = arr[i], prev = i > 0 ? arr[i - 1] : null;
    let b = fresh;
    if (prev?.exitTime) {
      const gapMin = (+new Date(t.entryTime) - +new Date(prev.exitTime)) / 60000;
      b = (prev.pnlPct ?? 0) <= 0 && gapMin <= 60 ? fast : slow;
    }
    b.n++; b.pnl += t.pnlPct ?? 0; if ((t.pnlPct ?? 0) > 0) b.w++;
  }
}
for (const [name, b] of Object.entries({ "reopen<=60m sau LO": fast, "reopen muon hon": slow, "lenh dau tien combo": fresh }))
  console.log(`${name.padEnd(24)} n=${String(b.n).padEnd(3)} win=${(100 * b.w / b.n).toFixed(0)}% avgPnl=${(b.pnl / b.n).toFixed(2)}%`);

console.log(`\n=== chuoi SL lien tiep (max) theo combo ===`);
for (const [k, arr] of Object.entries(byCombo)) {
  let cur = 0, max = 0;
  for (const t of arr) { cur = (t.pnlPct ?? 0) <= 0 ? cur + 1 : 0; max = Math.max(max, cur); }
  if (max >= 2) console.log(`${k.padEnd(28)} max consecutive losses = ${max}`);
}
process.exit(0);
