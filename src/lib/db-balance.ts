import { db } from "./db";
import { getWalletSnapshot } from "./unified-balance";

// SINGLE SOURCE = custom.db
// wallet-settled stores Free (margin is subtracted at open via settleOpen),
// so Total B = Free + Locked margin. Same semantics as the TG OPEN fix.
export async function getAllFromDB(venue: "main" | "flash" = "main") {
  const snap = await getWalletSnapshot(venue);
  const wallet = await db.dryRunState
    .findUnique({ where: { id: venue === "flash" ? "flash" : "wallet" } })
    .catch(() => null);
  const total = Math.round((snap.settled + snap.locked) * 100) / 100;
  const locked = Math.round(snap.locked * 100) / 100;
  const free = Math.round(snap.settled * 100) / 100;
  const unrealized = 0;
  const equity = total + unrealized;
  const start = wallet?.capital ?? 1000;
  const totalPnl = Math.round((total - start) * 100) / 100;
  const totalPnlPct = Math.round((totalPnl / start) * 10000) / 100;
  return { total, free, locked, equity, unrealized, totalPnl, totalPnlPct, start };
}
