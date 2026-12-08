import { db } from "./db";
import { readUnifiedSettled } from "./unified-balance";

// SINGLE SOURCE = custom.db
// Total = wallet-settled, Start = wallet, không đọc engine.json / AutoState
export async function getAllFromDB(venue: "main" | "flash" = "main") {
  const settled = await readUnifiedSettled(venue);
  const wallet = await db.dryRunState.findUnique({ where: { id: "wallet" } }).catch(() => null);
  const total = settled.balance; // 2243.00
  const locked = settled.locked; // 582.06
  const free = total - locked; // 1660.94
  const unrealized = (settled as any).unrealized ?? 0; // -48.30
  const equity = total + unrealized; // 2194.70
  const start = wallet?.capital ?? 1000; // 1000, đọc từ DB
  const totalPnl = total - start; // +1243.00
  const totalPnlPct = (totalPnl / start) * 100; // +124.30%
  return { total, free, locked, equity, unrealized, totalPnl, totalPnlPct, start };
}
