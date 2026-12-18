// ─── reconcile-check — one-shot READ-ONLY DB ↔ Binance USDT-M position check ──
// Usage (on the host with the live DB + keys; env from .env):
//     set -a; . ./.env; set +a; npx -y tsx scripts/reconcile-check.mts [--json]
// Reads LiveBook open rows + signed GET /fapi/v2/positionRisk + /fapi/v1/openOrders
// and prints the diff. Never places/closes/cancels orders, never writes the DB,
// never sends Telegram. LIVE_ORDERS is forced to 0 for this process.
process.env.LIVE_ORDERS = "0";

const { runReconcile } = await import("../src/lib/reconcile-run");
const r = await runReconcile();
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(r, null, 2));
} else {
  console.log(`[reconcile] status=${r.status}${r.note ? ` note=${r.note}` : ""}`);
  if (r.counts) console.log(`[reconcile] counts ${JSON.stringify(r.counts)}`);
  const d = r.diff;
  if (d) {
    for (const x of d.onlyInDb) console.log(`  DB có / sàn không: ${x.symbol} ${x.side}`);
    for (const x of d.onlyOnExchange) console.log(`  Sàn có / DB không: ${x.symbol} ${x.side}`);
    for (const x of d.sideMismatch) console.log(`  Lệch chiều: ${x.symbol} (DB ${x.dbSide} / sàn ${x.exSide})`);
    for (const x of d.qtyMismatch) console.log(`  Lệch khối lượng: ${x.symbol} ${x.side}`);
    for (const s of d.orphanOrders) console.log(`  Lệnh chờ không có vị thế: ${s}`);
  }
}
const { db } = await import("../src/lib/db");
await db.$disconnect().catch(() => undefined);
process.exit(r.status === "error" ? 2 : 0);
