export const runtime = "nodejs";
// ─── /api/capital — single source cho Balance · PnL · ROI · Win rate ─────────
// dry  → paper pool ABCD (DryRunState "wallet" + internal ledger).
// live → Binance Futures: ALL data fetched from exchange (xem liveAccount/liveIncomeSince).
//        START baseline (DryRunState "live"): wallet + unrealized at START click, stored in note (JSON).
// POST {action:"reset-live"} → reset START baseline.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { buildStatsSnapshot } from "@/lib/stats";
import { liveAccount, liveIncomeSince, resetLiveBaseline } from "@/lib/binance-live";
import { getLockedMargin, readUnifiedSettled } from "@/lib/unified-balance";

export const dynamic = "force-dynamic";

type Book = { pnlUsd: number | null; closed: number; wr: number | null };
type Body = {
  mode: "dry" | "live";
  equity: number | null;
  startEquity: number | null;
  pnlUsd: number | null;
  roiPct: number | null;
  winRate: number | null;
  closed: number;
  books: Record<"A" | "B" | "C" | "D", Book>;
  note?: string;
};

const r2 = (x: number): number => Math.round(x * 100) / 100;
const EMPTY: Book = { pnlUsd: null, closed: 0, wr: null };
const NONE = { A: EMPTY, B: EMPTY, C: EMPTY, D: EMPTY };

async function dryStats(): Promise<Body> {
  const wallet = await db.dryRunState.findUnique({ where: { id: "wallet" } });
  const start = wallet?.capital ?? 1000;
  
  const settledRow = await db.dryRunState.findUnique({ where: { id: "wallet-settled" } });
  const available = settledRow?.capital ?? start;

  // 1. Compute Locked (Open Trade Value)
  let locked = 0;
  const models = ["autoTrade", "vulcanBook", "wyckoffBook", "liquidBook"] as const;
  for (const model of models) {
    // CAPITAL FLASH FIX - flash* orders belong to separate flash wallet, not main margin.
    const rows: any[] = await (db as any)[model].findMany({ where: model === "autoTrade" ? { status: "open", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } : { status: "open" }, select: { stakeAmt: true } });
    for (const r of rows) {
      const s = Number(r.stakeAmt ?? 0);
      if (Number.isFinite(s) && s > 0) locked += s;
    }
  }
  locked = Math.round(locked * 100) / 100;

  // 2. Total Balance = settled (Total)
  const total = available;
  const free = Math.round((total - locked) * 100) / 100;
  const equity = total; // Total already includes locked, do NOT add locked again
  
  // 3. PnL = Equity - Start
  const pnl = Math.round((equity - start) * 100) / 100;
  const roi = start > 0 ? (pnl / start) * 100 : null;

  // 4. Compute win rate và PnL từng sổ từ Database
  let totalClosed = 0;
  let totalWins = 0;
  const books = { A: { pnl: 0, closed: 0, wins: 0 }, B: { pnl: 0, closed: 0, wins: 0 }, C: { pnl: 0, closed: 0, wins: 0 }, D: { pnl: 0, closed: 0, wins: 0 } };
  
  const bookMap: Record<string, keyof typeof books> = {
    "vulcanBook": "A", "autoTrade": "B", "wyckoffBook": "C", "liquidBook": "D"
  };
  const pnlCols: Record<string, string> = {
    "vulcanBook": "roePct", "autoTrade": "pnlPct", "wyckoffBook": "pnlPct", "liquidBook": "pnlPct"
  };

  for (const model of models) {
    const col = pnlCols[model];
    const key = bookMap[model];
    // CAPITAL FLASH FIX - main realized excludes realized flash.
    const rows: any[] = await (db as any)[model].findMany({ where: model === "autoTrade" ? { status: "closed", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } : { status: "closed" }, select: { stakeAmt: true, [col]: true } });
    for (const r of rows) {
      const s = Number(r.stakeAmt ?? 0);
      const pct = Number(r[col] ?? 0);
      if (s > 0) {
        const pnlVal = (s * pct) / 100;
        books[key].pnl += pnlVal;
        books[key].closed++;
        totalClosed++;
        if (pct > 0) {
          books[key].wins++;
          totalWins++;
        }
      }
    }
  }

  const formatBook = (k: keyof typeof books): Book => {
    const b = books[k];
    return { 
      pnlUsd: Math.round(b.pnl * 100) / 100, 
      closed: b.closed, 
      wr: b.closed > 0 ? (b.wins / b.closed) * 100 : null 
    };
  };

  return {
    mode: "dry",
    equity: equity,
    startEquity: start,
    pnlUsd: pnl,
    roiPct: roi,
    winRate: totalClosed > 0 ? (totalWins / totalClosed) * 100 : null,
    closed: totalClosed,
    books: { A: formatBook("A"), B: formatBook("B"), C: formatBook("C"), D: formatBook("D") },
  };
}

type LiveMeta = { u: number | null; src: string };
const parseMeta = (note: string): LiveMeta => {
  try {
    const m = JSON.parse(note) as { u?: unknown; src?: unknown };
    return { u: typeof m.u === "number" ? m.u : null, src: String(m.src ?? "") };
  } catch {
    return { u: null, src: note };
  }
};

async function liveStats(): Promise<Body> {
  const acc = await liveAccount();
  if (!acc.ok || acc.walletBalance == null || acc.marginBalance == null) {
    return { mode: "live", equity: null, startEquity: null, pnlUsd: null, roiPct: null, winRate: null, closed: 0, books: NONE, note: acc.note ?? "Unable to read the Binance account." };
  }

  const base = await db.dryRunState.findUnique({ where: { id: "live" } });
  if (!base) {
    return { mode: "live", equity: r2(acc.marginBalance), startEquity: null, pnlUsd: null, roiPct: null, winRate: null, closed: 0, books: NONE, note: "Live trading has not started; PnL is measured from the time START was pressed." };
  }
  const meta = parseMeta(base.note);
  const inc = await liveIncomeSince(base.resetAt.getTime());
  if (!inc.ok) {
    return { mode: "live", equity: r2(acc.marginBalance), startEquity: r2(base.capital), pnlUsd: null, roiPct: null, winRate: null, closed: 0, books: NONE, note: inc.note };
  }

  const dUnreal = acc.unrealizedPnl != null && meta.u != null ? acc.unrealizedPnl - meta.u : 0;
  const pnl = r2(inc.realized + inc.commission + inc.funding + dUnreal);
  const denom = base.capital + inc.transfer;
  const wr = inc.fills ? (inc.wins / inc.fills) * 100 : null;

  return {
    mode: "live",
    equity: r2(acc.marginBalance),
    startEquity: r2(base.capital),
    pnlUsd: pnl,
    roiPct: denom > 0 ? (pnl / denom) * 100 : null,
    winRate: wr,
    closed: inc.fills,
    // Live current only mirror book B: toan bo PnL san gan cho B; A/C/D to trong
    books: { A: EMPTY, B: { pnlUsd: pnl, closed: inc.fills, wr }, C: EMPTY, D: EMPTY },
    note: meta.src === "start" ? "PnL since START (exchange)" : "PnL since the automatic baseline (exchange)",
  };
}

// Cache 30 giay cho live: tranh goi income many lan when many tab same open (tranh exceed weight)
let liveCache: { at: number; body: Body } | null = null;
const LIVE_TTL = 30_000;

export async function GET(req: Request) {
  const live = new URL(req.url).searchParams.get("mode") === "live";
  try {
    if (!live) return NextResponse.json(await dryStats());
    if (liveCache && Date.now() - liveCache.at < LIVE_TTL) return NextResponse.json(liveCache.body);
    const body = await liveStats();
    liveCache = { at: Date.now(), body };
    return NextResponse.json(body);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  if (body.action !== "reset-live") return NextResponse.json({ error: "unknown action" }, { status: 400 });
  try {
    const b = await resetLiveBaseline();
    liveCache = null;
    if (!b.ok) return NextResponse.json({ ok: false, note: b.note }, { status: 502 });
    return NextResponse.json({ ok: true, startEquity: b.startWallet });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "error" }, { status: 500 });
  }
}
