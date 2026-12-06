import { db } from "../src/lib/db";
const rows = await db.autoTrade.findMany({ where: { status: "closed", exitKind: "sl" } });
let n = 0;
for (const t of rows) {
  const profit = t.side === "SHORT" ? t.exitPrice! < t.entryPrice : t.exitPrice! > t.entryPrice;
  if (profit && (t.pnlPct ?? 0) > 0) {
    await db.autoTrade.update({ where: { id: t.id }, data: { exitKind: "trail" } });
    n++;
  }
}
console.log(`re-tagged ${n} rows`);
process.exit(0);
