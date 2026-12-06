// ─── /api/capital — nguon duy most cho Balance · PnL · ROI · Win rate ─────────
// dry  → pool giay ABCD (DryRunState "wallet" + ledger noi bo).
// live → Binance Futures: TAT CA so lieu fetch tu san (xem liveAccount/liveIncomeSince).
//        Moc START (DryRunState "live"): wallet + unrealized luc bam START, luu in note (JSON).
// POST {action:"reset-live"} → dat lai moc START.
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
  const snap = await buildStatsSnapshot();
  const L = snap.flow?.ledger;
  if (!L) return { mode: "dry", equity: null, startEquity: start, pnlUsd: null, roiPct: null, winRate: null, closed: 0, books: NONE, note: "Stats are not ready yet." };
  const book = (k: "A" | "B" | "C" | "D"): Book => {
    const b = L.perBook[k];
    if (!b) return EMPTY;
    return { pnlUsd: r2(b.pnlClosed), closed: b.closed, wr: b.closed ? (b.wins / b.closed) * 100 : null };
  };
  const settled = await readUnifiedSettled().catch(() => null);
  const pnl = r2(L.pnlClosed + L.pnlOpen);
  // capeq: settled.balance = Free (da tru stake lenh open); pnlOpen tinh tren margin
  // day du -> phai cong lai Locked de equity khong thieu von bi khoa.
  const lockedOpen = settled ? await getLockedMargin().catch(() => 0) : 0;
  const equityBase = (settled ? settled.balance + lockedOpen : start + L.pnlClosed);
  return {
    mode: "dry",
    equity: r2(equityBase + L.pnlOpen),
    startEquity: start,
    pnlUsd: pnl,
    roiPct: start > 0 ? (pnl / start) * 100 : null,
    winRate: L.closed ? (L.wins / L.closed) * 100 : null,
    closed: L.closed,
    books: { A: book("A"), B: book("B"), C: book("C"), D: book("D") },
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
