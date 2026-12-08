// ─── Auto-trade book reader (server-only) ─────────────────────────────────────
// Single source of truth for the dry-run position book — shared by the
// /api/autotrade GET handler and the /api/autotrade/push digest sender, so the
// UI and the Telegram reports always quote the same numbers.

import { db } from "@/lib/db";
import { readUnifiedSettled, isFlashMethod } from "@/lib/unified-balance";
import { comboStats, type AutoAnalytics, type AutoState, type BookKey, type BookRecent } from "@/lib/autotrade";

// ─── Analytics chi tiet (0.2.97) — ham thuan, test is doc lap ──────────────
// Input: EVERY closed trade sorted OLD -> NEW (correct exit-time order) + base capital
// (after most recent reset) so capital curve has a start point when book is empty.

export function analyticsFromClosed(
  closedAsc: Array<{ symbol: string; interval: string; side: string; pnlPct: number | null; exitKind: string | null; entryTime: Date; exitTime: Date | null; stakeAmt: number | null; capitalAfter?: number | null; capitalBefore?: number | null }>,
  walletCapital: number | null,
  startCapitalOverride?: number | null,
): AutoAnalytics {
  const n = closedAsc.length;
  const pnls = closedAsc.map((t) => t.pnlPct ?? 0);
  const wins = pnls.filter((x) => x > 0);
  const losses = pnls.filter((x) => x <= 0);
  const sumWin = wins.reduce((s, x) => s + x, 0);
  const sumLoss = Math.abs(losses.reduce((s, x) => s + x, 0));

  // H8 fix — delta USDT each trade = stakeAmt × pnlPct/100 (single ledger: S khoa
  // luc open, ROI compute above S). Chuoi capitalAfter−capitalBefore already dead after
// migration (no writer) - capital curve used to freeze / show 0 in UI.
  const deltaOf = (t: { pnlPct: number | null; stakeAmt: number | null }): number =>
    Math.round(((t.stakeAmt ?? 0) * (t.pnlPct ?? 0)) / 100 * 100) / 100;
// max drawdown % from capital peak over closed-trade chain (fallback = base capital)
  const equity: Array<{ t: string; capital: number; pnl?: number; symbol?: string; side?: string; exitKind?: string | null }> = [];
  let runCapital = walletCapital ?? 0;
  if (walletCapital != null && walletCapital > 0) equity.push({ t: closedAsc.at(0)?.entryTime.toISOString() ?? new Date().toISOString(), capital: walletCapital });
  for (const t of closedAsc) {
    const delta = deltaOf(t);
    runCapital = Math.round((runCapital + delta) * 100) / 100;
    equity.push({ t: (t.exitTime ?? t.entryTime).toISOString(), capital: runCapital, pnl: delta, symbol: t.symbol, side: t.side, exitKind: t.exitKind });
  }
  let peak = equity.length ? equity[0].capital : 0;
  let maxDD = 0;
  for (const p of equity) {
    if (p.capital > peak) peak = p.capital;
    if (peak > 0) maxDD = Math.max(maxDD, ((peak - p.capital) / peak) * 100);
  }

  // streak — di tu EVERY ve CU cho chuoi current; tu CU → EVERY cho ky luc
  let current = 0;
  let currentKind: "win" | "loss" | "none" = "none";
  for (let i = n - 1; i >= 0; i--) {
    const p = pnls[i];
    const kind = p > 0 ? "win" : "loss";
    if (currentKind === "none") {
      currentKind = kind;
      current = 1;
    } else if (kind === currentKind) current++;
    else break;
  }
  let maxWin = 0;
  let maxLoss = 0;
  let run = 0;
  let runKind: "win" | "loss" | "none" = "none";
  for (const p of pnls) {
    const kind = p > 0 ? "win" : "loss";
    if (kind === runKind) run++;
    else {
      run = 1;
      runKind = kind;
    }
    if (kind === "win") maxWin = Math.max(maxWin, run);
    else maxLoss = Math.max(maxLoss, run);
  }

  const holdMin = closedAsc
    .filter((t) => t.exitTime)
    .map((t) => (t.exitTime!.getTime() - t.entryTime.getTime()) / 60000);

  const group = (keyOf: (t: (typeof closedAsc)[number]) => string) => {
    const m = new Map<string, { n: number; net: number; wins: number }>();
    for (const t of closedAsc) {
      const k = keyOf(t) || "—";
      const e = m.get(k) ?? { n: 0, net: 0, wins: 0 };
      e.n++;
      e.net += t.pnlPct ?? 0;
      if ((t.pnlPct ?? 0) > 0) e.wins++;
      m.set(k, e);
    }
    return [...m.entries()]
      .map(([k, v]) => ({ kindOrName: k, n: v.n, net: Math.round(v.net * 100) / 100, wr: Math.round((v.wins / v.n) * 1000) / 10 }))
      .sort((a, b) => b.n - a.n);
  };

  const byExitKind = group((t) => t.exitKind ?? "manual");
  const bySymbol = group((t) => t.symbol);
  const byInterval = group((t) => t.interval);
  const bySide = group((t) => t.side);

  return {
    expectancy: n ? Math.round((pnls.reduce((s, x) => s + x, 0) / n) * 100) / 100 : 0,
    profitFactor: sumLoss > 0 ? Math.round((sumWin / sumLoss) * 100) / 100 : sumWin > 0 ? 99.99 : 0,
    maxDrawdownPct: Math.round(maxDD * 100) / 100,
    avgHoldMin: holdMin.length ? Math.round(holdMin.reduce((s, x) => s + x, 0) / holdMin.length) : 0,
    streak: { current, currentKind, maxWin, maxLoss },
    byExitKind: byExitKind.map((x) => ({ kind: x.kindOrName, n: x.n, net: x.net, wr: x.wr })),
    bySymbol: bySymbol.slice(0, 8).map((x) => ({ symbol: x.kindOrName, n: x.n, net: x.net, wr: x.wr })),
    byInterval: byInterval.map((x) => ({ interval: x.kindOrName, n: x.n, net: x.net, wr: x.wr })),
    bySide: bySide.map((x) => ({ side: x.kindOrName, n: x.n, net: x.net, wr: x.wr })),
    equity,
    closed: n,
    wins: wins.length,
    winRate: n ? Math.round((wins.length / n) * 1000) / 10 : 0,
    netPnlPct: (() => { const usdt = closedAsc.reduce((sum, t) => sum + ((t.stakeAmt ?? 0) * (t.pnlPct ?? 0)) / 100, 0); const start = startCapitalOverride ?? walletCapital ?? null; return start != null && start > 0 ? Math.round((usdt / start) * 100 * 100) / 100 : Math.round(pnls.reduce((a, x) => a + x, 0) * 100) / 100; })(),
  };
}

export type TradeRow = {
  id: string;
  symbol: string;
  interval: string;
  side: string;
  entryPrice: number;
  entryTime: string;
  slPct: number;
  tpPct: number;
  leverage: number;
  stakePct: number | null;
  status: string;
  exitPrice: number | null;
  exitTime: string | null;
  pnlPct: number | null;
  exitKind: string | null;
  prob: number | null;
  acc: number | null;
  auc: number | null;
  score: number | null;
  stakeAmt: number | null; // M6 — margin khoa luc open (single ledger), null = row legacy
  capitalBefore: number | null;
  capitalAfter: number | null;
  llmVerdict: string | null;
  llmReason: string | null;
  autopsy: string | null;
  methodId: string | null;
  // 0.3.3 — TP1 partial → runner state (trade-mgmt.ts)
  p1Pct: number | null;
  p1Share: number | null;
  tp2Pct: number | null;
  trailPct: number | null;
  createdAt: string;
};

export const serialize = (r: {
  id: string;
  symbol: string;
  interval: string;
  side: string;
  entryPrice: number;
  entryTime: Date;
  slPct: number;
  tpPct: number;
  leverage: number;
  stakePct: number | null;
  status: string;
  exitPrice: number | null;
  exitTime: Date | null;
  pnlPct: number | null;
  exitKind: string | null;
  prob: number | null;
  acc: number | null;
  auc: number | null;
  score: number | null;
  stakeAmt: number | null;
  capitalBefore: number | null;
  capitalAfter: number | null;
  llmVerdict: string | null;
  llmReason: string | null;
  autopsy: string | null;
  methodId?: string | null;
  p1Pct?: number | null;
  p1Share?: number | null;
  tp2Pct?: number | null;
  trailPct?: number | null;
  createdAt: Date;
}): TradeRow => ({
  id: r.id,
  symbol: r.symbol,
  interval: r.interval,
  side: r.side,
  entryPrice: r.entryPrice,
  entryTime: r.entryTime.toISOString(),
  slPct: r.slPct,
  tpPct: r.tpPct,
  leverage: r.leverage,
  stakePct: r.stakePct,
  status: r.status === "open" ? "open" : r.status === "pending" ? "pending" : "closed",
  exitPrice: r.exitPrice,
  exitTime: r.exitTime?.toISOString() ?? null,
  pnlPct: r.pnlPct,
  exitKind: r.exitKind,
  prob: r.prob,
  acc: r.acc,
  auc: r.auc,
  score: r.score,
  stakeAmt: (r as any).stakeAmt ?? null, // M6 — margin already khoa luc open, UI read before capitalBefore
  capitalBefore: r.capitalBefore,
  capitalAfter: r.capitalAfter,
  llmVerdict: r.llmVerdict,
  llmReason: r.llmReason,
  autopsy: r.autopsy,
  methodId: r.methodId ?? null,
  p1Pct: r.p1Pct ?? null,
  p1Share: r.p1Share ?? null,
  tp2Pct: r.tp2Pct ?? null,
  trailPct: r.trailPct ?? null,
  createdAt: r.createdAt.toISOString(),
});

// --- Wallet - base capital of dry-run book (0.2.86) ---
// One row id "wallet" in DryRunState: capital after most recent reset.
// Previously capital only lived in capitalAfter chain of trades - deleting book made
// capital null (UI showed "?") and next trade had to guess from panel cfg.

export interface WalletState {
  capital: number | null;
  resetAt: string | null;
}

export async function readWallet(): Promise<WalletState> {
  // H7 fix — skip nhanh CapitalState: bang this only is tao MOT lan voi equity
  // = capitalAfter (cot already dead) ?? 1000 roi KHONG BAO GIO cap nhat lai (not
// has no writer), but readWallet prefers it -> every capital baseline (analytics,
  // reset_capital default, engine stake basis) dung con so close bang thay because
// for true single-ledger. Single source: DryRunState "wallet" (base capital after
  // reset most recent) — so hieu qua current hanh nam o "wallet-settled".
  try {
    const row = await db.dryRunState.findUnique({ where: { id: "wallet" } });
    return { capital: row?.capital ?? null, resetAt: row?.resetAt?.toISOString() ?? null };
  } catch {
    return { capital: null, resetAt: null };
  }
}


type ClosedRow = { symbol: string; interval: string; side: string; pnlPct: number | null; exitKind: string | null; entryTime: Date; exitTime: Date | null; stakeAmt: number | null; capitalAfter?: number | null; capitalBefore?: number | null };
function toRecent(book: BookKey, r: any): BookRecent { return { id: String(r.id), symbol: r.symbol, interval: r.interval ?? (book === 'A' ? '15m' : '1d'), side: r.side, pnlPct: r.pnlPct ?? r.roePct ?? null, exitKind: r.exitKind ?? null, exitTime: r.exitTime ? r.exitTime.toISOString() : null, entryTime: r.entryTime.toISOString(), entryPrice: r.entryPrice }; }
function equityAll(events: Array<{ book: BookKey; exitTime: Date | null; entryTime: Date; stakeAmt: number | null; pnlPct: number | null; symbol?: string; side?: string; exitKind?: string | null }>, seeds: Array<{ book: BookKey; t: Date; capital: number }>): Array<{ t: string; capital: number; pnl?: number; symbol?: string; side?: string; exitKind?: string | null }> {
  const last = new Map();
  for (const x of seeds) last.set(x.book, x.capital);
  const t0 = seeds.length ? new Date(Math.min(...seeds.map((x) => x.t.getTime()))) : new Date();
  const seedTotal = seeds.reduce((sum, x) => sum + x.capital, 0);
  const out: Array<{ t: string; capital: number; pnl?: number; symbol?: string; side?: string; exitKind?: string | null }> = [];
  out.push({ t: t0.toISOString(), capital: Math.round(seedTotal * 100) / 100 });
  const evs = events.sort((a, b) => ((a.exitTime ?? a.entryTime).getTime() - (b.exitTime ?? b.entryTime).getTime()));
  let total = Math.round(seedTotal * 100) / 100;
  for (const e of evs) {
    // H8 — delta single ledger: stakeAmt × pnlPct/100 (chuoi capitalAfter already dead)
    const delta = Math.round((((e.stakeAmt ?? 0) * (e.pnlPct ?? 0)) / 100) * 100) / 100;
    total = Math.round((total + delta) * 100) / 100;
    out.push({ t: (e.exitTime ?? e.entryTime).toISOString(), capital: total, pnl: delta, symbol: e.symbol, side: e.side, exitKind: e.exitKind });
  }
  return out;
}

export async function readAutoState(): Promise<AutoState> {
  // SPLIT FLASH - /auto book (positions + history) never lists flash rows
  const rows = await db.autoTrade.findMany({
    where: { OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
    orderBy: { createdAt: "desc" }, take: 200,
  });
  // win-rate table aggregates the ENTIRE closed history, not just the last 200
  const allClosed = await db.autoTrade.findMany({
    where: { status: "closed" },
    select: { symbol: true, interval: true, status: true, pnlPct: true, methodId: true },
  });
  // 0.2.97 — analytics needs the full closed history (old -> new); H8: stakeAmt
  // is delta source USDT duy most con live after migration single ledger
  const closedAsc = await db.autoTrade.findMany({
    where: { status: "closed" },
    orderBy: { exitTime: "asc" },
    select: {
      symbol: true,
      interval: true,
      side: true,
      pnlPct: true,
      exitKind: true,
      entryTime: true,
      exitTime: true,
      stakeAmt: true,
      methodId: true,
    },
  });
  // SPLIT FLASH — order methodId=flash la vi lab rieng: exclude from book B
  // (anaB/recent/equity/stats/combo) hay chuoi capital main.
  const closedMain = closedAsc.filter((r: any) => !isFlashMethod(r.methodId));
  const wallet = await readWallet();
  const aClosed = await db.vulcanBook.findMany({ where: { status: "closed" }, orderBy: { exitTime: "asc" }, select: { id: true, symbol: true, side: true, roePct: true, stakeAmt: true, exitKind: true, entryTime: true, exitTime: true, entryPrice: true } });
  const cClosed = await db.wyckoffBook.findMany({ where: { status: "closed" }, orderBy: { exitTime: "asc" }, select: { id: true, symbol: true, side: true, pnlPct: true, stakeAmt: true, exitKind: true, entryTime: true, exitTime: true, entryPrice: true } });
  const dClosed = await db.liquidBook.findMany({ where: { status: "closed" }, orderBy: { exitTime: "asc" }, select: { id: true, symbol: true, side: true, pnlPct: true, stakeAmt: true, exitKind: true, entryTime: true, exitTime: true, entryPrice: true } });
  const mapRow = (r: any, interval: string, pnl: number | null): ClosedRow => ({ symbol: r.symbol, interval, side: r.side, pnlPct: pnl, exitKind: r.exitKind ?? null, entryTime: r.entryTime, exitTime: r.exitTime, stakeAmt: r.stakeAmt ?? null });
  const aRows = aClosed.map((r) => mapRow(r, "15m", r.roePct));
  const bRows: Array<ClosedRow> = closedMain.map((r) => ({ symbol: r.symbol, interval: r.interval, side: r.side, pnlPct: r.pnlPct, exitKind: r.exitKind, entryTime: r.entryTime, exitTime: r.exitTime, stakeAmt: r.stakeAmt ?? null }));
  const cRows = cClosed.map((r) => mapRow(r, "1d", r.pnlPct));
  const dRows = dClosed.map((r) => mapRow(r, "1d", r.pnlPct));
  const anaA = analyticsFromClosed(aRows, null);
  const anaB = analyticsFromClosed(bRows, wallet.capital);
  const anaC = analyticsFromClosed(cRows, null);
  const anaD = analyticsFromClosed(dRows, null);
  const allRows = [...aRows, ...bRows, ...cRows, ...dRows].sort((x, y) => (x.exitTime ?? x.entryTime).getTime() - (y.exitTime ?? y.entryTime).getTime());
  const anaAllStart = wallet.capital ?? 1000; // single wallet, not sum of 4 books (was 4000)
  const anaAll = analyticsFromClosed(allRows, null, anaAllStart > 0 ? anaAllStart : null);
  const allEvents = [...aClosed.map((r) => ({ book: "A" as BookKey, exitTime: r.exitTime, entryTime: r.entryTime, stakeAmt: (r as any).stakeAmt ?? null, pnlPct: r.roePct ?? null, symbol: r.symbol, side: r.side, exitKind: r.exitKind })), ...closedMain.map((r) => ({ book: "B" as BookKey, exitTime: r.exitTime, entryTime: r.entryTime, stakeAmt: (r as any).stakeAmt ?? null, pnlPct: r.pnlPct, symbol: r.symbol, side: r.side, exitKind: r.exitKind })), ...cClosed.map((r) => ({ book: "C" as BookKey, exitTime: r.exitTime, entryTime: r.entryTime, stakeAmt: (r as any).stakeAmt ?? null, pnlPct: r.pnlPct, symbol: r.symbol, side: r.side, exitKind: r.exitKind })), ...dClosed.map((r) => ({ book: "D" as BookKey, exitTime: r.exitTime, entryTime: r.entryTime, stakeAmt: (r as any).stakeAmt ?? null, pnlPct: r.pnlPct, symbol: r.symbol, side: r.side, exitKind: r.exitKind }))];
  // Single-wallet equity curve: start once at wallet capital, not 4x1000.
  const seeds: Array<{ book: BookKey; t: Date; capital: number }> = [];
  if (allRows.length) seeds.push({ book: "B", t: (allRows[0] as any).entryTime, capital: (wallet.capital ?? 1000) });
  anaAll.equity = equityAll(allEvents, seeds);
  const byBook = { ALL: anaAll, A: anaA, B: anaB, C: anaC, D: anaD };
  const recentByBook = {
    ALL: [...aClosed.map((r) => toRecent("A", r)), ...rows.filter((r) => r.status === "closed" && !isFlashMethod((r as any).methodId)).map((r) => toRecent("B", { ...r, pnlPct: r.pnlPct, interval: r.interval })), ...cClosed.map((r) => toRecent("C", r)), ...dClosed.map((r) => toRecent("D", r))].sort((x, y) => (y.exitTime ?? y.entryTime).localeCompare(x.exitTime ?? x.entryTime)).slice(0, 12),
    A: aClosed.map((r) => toRecent("A", r)).sort((x, y) => (y.exitTime ?? y.entryTime).localeCompare(x.exitTime ?? x.entryTime)).slice(0, 12),
    B: rows.filter((r) => r.status === "closed" && !isFlashMethod((r as any).methodId)).map((r) => toRecent("B", { ...r, pnlPct: r.pnlPct, interval: r.interval })).sort((x, y) => (y.exitTime ?? y.entryTime).localeCompare(x.exitTime ?? x.entryTime)).slice(0, 12),
    C: cClosed.map((r) => toRecent("C", r)).sort((x, y) => (y.exitTime ?? y.entryTime).localeCompare(x.exitTime ?? x.entryTime)).slice(0, 12),
    D: dClosed.map((r) => toRecent("D", r)).sort((x, y) => (y.exitTime ?? y.entryTime).localeCompare(x.exitTime ?? x.entryTime)).slice(0, 12),
  };
  const trades = rows.map(serialize);
  const opens = trades.filter((t) => t.status === "open");
  const pendings = trades.filter((t) => t.status === "pending");
  const open = opens[0] ?? null;
  // equity = base capital vi (after Reset capital most recent — 0.2.86) + Σ delta EVERY trade
  // already close in lich su (not tran 200). Base hardcode 1000 already is BO: no
  // made reset_capital cosmetic - Telegram reported "capital reset to X" but engine opened
  // trade ke voi capitalBefore=1000. Σ delta must fetch tu closedAsc (TOAN BO
  // lich su) chu not must `closed` (take 200) — book >200 trade then thieu.
  // Single wallet: settled is the only capital. Old code used Book B chain only
  // (1000 + sum B = 1601.74), ignoring Vulcan loss, so UI showed 1601.74
  // while Telegram showed settled 1590.20.
  const _settled = await readUnifiedSettled().catch(() => null);
  const capital = _settled ? _settled.balance : (wallet.capital ?? 1000) + closedMain.reduce(
    (s, r) => s + (((r as any).stakeAmt ?? 0) * (r.pnlPct ?? 0)) / 100,
    0,
  );
  const wins = closedMain.filter((r) => (r.pnlPct ?? 0) > 0).length;
  return {
    trades,
    open,
    opens,
    pendings,
    capital,
    balance: capital, // LOCK 1 capital - frontend doc balance truoc
    resetAt: wallet.resetAt,
    walletCapital: capital, // LOCK 1 von
    byCombo: comboStats(allClosed.filter((r: any) => !isFlashMethod(r.methodId))),
    analytics: anaB,
    analyticsByBook: byBook,
    recentByBook,
    stats: {
      // TOAN BO lich su close (closedAsc) — before here `closed` cat o take 200
      // khien "Track record" above Telegram tran 200 trade in when website dem
      // take 2000 (lech dan when book dai). closedAsc day du + has capital cb/ca.
      closed: closedMain.length,
      wins,
      winRate: closedMain.length ? (wins / closedMain.length) * 100 : 0,
      netPnlPct: (() => { const usdt = closedMain.reduce((sum, r) => sum + (((r as any).stakeAmt ?? 0) * (r.pnlPct ?? 0)) / 100, 0); const start = wallet.capital ?? null; return start != null && start > 0 ? Math.round((usdt / start) * 100 * 100) / 100 : 0; })(),
    },
  };
}

/** Lightweight version of readAutoState for the home-page open-position strip:
 * reads only the open row + most recent closed capital — does not pull 200 historical
 * trades or the combo table. */
export async function readOpenPosition(): Promise<{ open: TradeRow | null; opens: TradeRow[]; pendings?: TradeRow[]; capital: number | null }> {
  const pendings = (await db.autoTrade.findMany({ where: { status: "pending" }, orderBy: { createdAt: "desc" } })).map(serialize);
  // Wallet = settled (single source). Never return capitalBefore of an open trade (was 1001.88).
  const _s = await readUnifiedSettled().catch(() => null);
  const settledCap = _s ? _s.balance : null;
  const row = await db.autoTrade.findFirst({ where: { status: "open", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] }, orderBy: { createdAt: "desc" } });
  if (row) {
    const all = await db.autoTrade.findMany({ where: { status: "open", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] }, orderBy: { createdAt: "desc" } });
    return { open: serialize(row), opens: all.map(serialize), pendings, capital: settledCap ?? 1000 };
  }
  // stake/unstake only: never fallback to capitalAfter
  const wallet = await readWallet();
  return { open: null, opens: [], pendings, capital: settledCap ?? wallet.capital };
}
