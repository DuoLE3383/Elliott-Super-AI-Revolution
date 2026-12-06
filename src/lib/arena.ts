// ─── ARENA (0.2.94 → 0.2.97 ba chieu + live) — book A (Vulcan/Donchian) vs book B
// (Elliott) vs book C (Wyckoff goc) + trang thai book LIVE (mirror that of B).
// Mot nguon so lieu cho GET /api/arena and trang /arena. So A = bang
// VulcanBook, book B = bang AutoTrade, book C = book WyckoffBook (0.2.97). ROI
// ca ba book same cong thuc (move×lev − feeRoi) should so sanh truc tiep is.

import { existsSync, readFileSync } from "fs";
import { db } from "./db";
import { dataFile } from "./data-dir";

export interface BookStats {
  nClosed: number;
  nOpen: number;
  wins: number;
  wr: number; // %
  netRoi: number;
  avgWin: number;
  avgLoss: number;
  payoff: number; // |avgWin / avgLoss|
  startCapital: number | null;
  finalCapital: number | null;
  bySide: Array<{ side: string; n: number; wr: number; net: number }>;
}

export interface EquityPoint {
  t: string; // ISO
  capital: number;
}

export interface SymbolRow {
  symbol: string;
  aN: number;
  aNet: number;
  bN: number;
  bNet: number;
  cN: number;
  cNet: number;
  dN: number;
  dNet: number;
}

export interface LiveStats {
  on: boolean;
  nClosed: number;
  nOpen: number;
  wins: number;
  wr: number;
  netRoi: number;
  balanceBefore: number | null;
  balanceAfter: number | null;
}

export interface ArenaSnapshot {
  a: BookStats;
  b: BookStats;
  /** 0.2.97 — book C Wyckoff goc (long-only klines ngay) */
  c: BookStats;
  /** D — book Liquid (Wyckoff Distribution SHORT) */
  d: BookStats;
  /** 0.2.97 — book LIVE mirror book B (bang LiveBook, von = balance that) */
  live: LiveStats;
  aEquity: EquityPoint[];
  bEquity: EquityPoint[];
  cEquity: EquityPoint[];
  dEquity: EquityPoint[];
  bySymbol: SymbolRow[];
  generatedAt: string;
}

/** Stats thuan tu danh sach (side, roi, stakeAmt) of trade DA DONG — test is doc lap.
 *  H8 — startCapital/finalCapital theo single ledger: moi book dung chung MOT vi,
 *  delta USDT each trade = stakeAmt × roi/100; chuoi capitalAfter already dead. */
export function statsFromRois(
  rows: Array<{ side: string; roi: number | null; stakeAmt?: number | null; capitalBefore?: number | null; capitalAfter?: number | null }>,
  baseCapital?: number | null,
): BookStats {
  const rois = rows.map((r) => r.roi ?? 0);
  const closed = rois.length;
  const wins = rois.filter((x) => x > 0).length;
  const winSum = rois.filter((x) => x > 0).reduce((s, x) => s + x, 0);
  const lossSum = rois.filter((x) => x <= 0).reduce((s, x) => s + x, 0);
  const nWin = rois.filter((x) => x > 0).length;
  const nLoss = closed - nWin;
  const avgWin = nWin ? Math.round((winSum / nWin) * 100) / 100 : 0;
  const avgLoss = nLoss ? Math.round((lossSum / nLoss) * 100) / 100 : 0;
  const bySide = (["LONG", "SHORT"] as const).map((side) => {
    const ts = rows.filter((r) => r.side === side);
    const rs = ts.map((r) => r.roi ?? 0);
    const w = rs.filter((x) => x > 0).length;
    return { side, n: rs.length, wr: rs.length ? Math.round((w / rs.length) * 1000) / 10 : 0, net: Math.round(rs.reduce((s, x) => s + x, 0) * 100) / 100 };
  });
  // delta USDT theo stakeAmt (legacy rows thieu stakeAmt → delta 0, not bia)
  const netUsd = rows.reduce((sum, r) => sum + ((r.stakeAmt ?? 0) * (r.roi ?? 0)) / 100, 0);
  return {
    nClosed: closed,
    nOpen: 0, // engine goi dem rieng (below here)
    wins,
    wr: closed ? Math.round((wins / closed) * 1000) / 10 : 0,
    netRoi: Math.round(rois.reduce((s, x) => s + x, 0) * 100) / 100,
    avgWin,
    avgLoss,
    payoff: avgLoss !== 0 ? Math.round(Math.abs(avgWin / avgLoss) * 100) / 100 : 0,
    // H8 — single ledger: start = vi goc chung (if has), final = start + Σ delta USDT book this
    startCapital: baseCapital ?? null,
    finalCapital: baseCapital != null ? Math.round((baseCapital + netUsd) * 100) / 100 : null,
    bySide,
  };
}

/** Co LIVE read truc tiep engine.json — tranh import engine.ts (nang) enter
 *  trang /arena server component; engine.json is nguon persist of co this. */
function liveOnFlag(): boolean {
  try {
    const f = dataFile("engine.json");
    if (!existsSync(f)) return false;
    const raw = JSON.parse(readFileSync(f, "utf8")) as { live?: { on?: boolean } };
    return raw.live?.on === true;
  } catch {
    return false;
  }
}

/** Snapshot day du — read ca ba book dry-run + book live, ghep theo symbol. */
export async function arenaSnapshot(): Promise<ArenaSnapshot> {
  const [aRows, aOpen, bRows, bOpen, cRows, cOpen, dRows, dOpen, lRows, lOpen] = await Promise.all([
    db.vulcanBook.findMany({ where: { status: "closed" }, orderBy: { exitTime: "asc" } }),
    db.vulcanBook.count({ where: { status: "open" } }),
    // TACH FLASH — book B stats khong tinh lenh flash (vi flash rieng).
    db.autoTrade.findMany({ where: { status: "closed", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] }, orderBy: { exitTime: "asc" } }),
    db.autoTrade.count({ where: { status: "open", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } }),
    db.wyckoffBook.findMany({ where: { status: "closed" }, orderBy: { exitTime: "asc" } }),
    db.wyckoffBook.count({ where: { status: "open" } }),
    db.liquidBook.findMany({ where: { status: "closed" }, orderBy: { exitTime: "asc" } }),
    db.liquidBook.count({ where: { status: "open" } }),
    db.liveBook.findMany({ where: { status: "closed" }, orderBy: { exitTime: "asc" } }),
    db.liveBook.count({ where: { status: "open" } }),
  ]);

  const baseCap = (await db.dryRunState.findUnique({ where: { id: "wallet" } }).catch(() => null))?.capital ?? null;
  const a = statsFromRois(aRows.map((r) => ({ side: r.side, roi: r.roePct, stakeAmt: (r as any).stakeAmt })), baseCap);
  const b = statsFromRois(bRows.map((r) => ({ side: r.side, roi: r.pnlPct, stakeAmt: (r as any).stakeAmt })), baseCap);
  const c = statsFromRois(cRows.map((r) => ({ side: r.side, roi: r.pnlPct, stakeAmt: (r as any).stakeAmt })), baseCap);
  const d = statsFromRois(dRows.map((r) => ({ side: r.side, roi: r.pnlPct, stakeAmt: (r as any).stakeAmt })), baseCap);
  a.nOpen = aOpen;
  b.nOpen = bOpen;
  c.nOpen = cOpen;
  d.nOpen = dOpen;

  // Equity THAT (H8) = vi goc + cong don stakeAmt × pnlPct/100 theo exitTime.
  // Chuoi capitalAfter already dead after migration — dung no is duong von dung yen.
  const equityFromRows = (rows: Array<{ stakeAmt?: number | null; pnlPct?: number | null; roePct?: number | null; exitTime: Date | null; createdAt: Date }>): EquityPoint[] => {
    if (!rows.length || baseCap == null) return [];
    let cum = baseCap;
    const first = rows[0];
    const pts: EquityPoint[] = [{ t: (first.exitTime ?? first.createdAt).toISOString(), capital: Math.round(cum * 100) / 100 }];
    for (const r of rows) {
      const roi = (r as any).pnlPct ?? (r as any).roePct ?? null;
      cum += ((r.stakeAmt ?? 0) * (roi ?? 0)) / 100;
      pts.push({ t: (r.exitTime ?? r.createdAt).toISOString(), capital: Math.round(cum * 100) / 100 });
    }
    return pts;
  };
  const aEquity = equityFromRows(aRows);
  const bEquity = equityFromRows(bRows);
  const dEquity = equityFromRows(dRows);
  const cEquity = equityFromRows(cRows);

  // book live — von is balance that before/after, ROI nhu cac book giay
  const lRois = lRows.map((r) => r.roePct ?? 0);
  const live: LiveStats = {
    on: liveOnFlag(),
    nClosed: lRois.length,
    nOpen: lOpen,
    wins: lRois.filter((x) => x > 0).length,
    wr: lRois.length ? Math.round((lRois.filter((x) => x > 0).length / lRois.length) * 1000) / 10 : 0,
    netRoi: Math.round(lRois.reduce((s, x) => s + x, 0) * 100) / 100,
    balanceBefore: lRows.length ? lRows[0].balanceBefore : null,
    balanceAfter: lRows.length ? lRows[lRows.length - 1].balanceAfter : null,
  };

  const symMap = new Map<string, SymbolRow>();
  for (const r of aRows) {
    const e = symMap.get(r.symbol) ?? { symbol: r.symbol, aN: 0, aNet: 0, bN: 0, bNet: 0, cN: 0, cNet: 0, dN: 0, dNet: 0 };
    e.aN += 1;
    e.aNet = Math.round((e.aNet + (r.roePct ?? 0)) * 100) / 100;
    symMap.set(r.symbol, e);
  }
  for (const r of bRows) {
    const e = symMap.get(r.symbol) ?? { symbol: r.symbol, aN: 0, aNet: 0, bN: 0, bNet: 0, cN: 0, cNet: 0, dN: 0, dNet: 0 };
    e.bN += 1;
    e.bNet = Math.round((e.bNet + (r.pnlPct ?? 0)) * 100) / 100;
    symMap.set(r.symbol, e);
  }
  for (const r of cRows) {
    const e = symMap.get(r.symbol) ?? { symbol: r.symbol, aN: 0, aNet: 0, bN: 0, bNet: 0, cN: 0, cNet: 0, dN: 0, dNet: 0 };
    e.cN += 1;
    e.cNet = Math.round((e.cNet + (r.pnlPct ?? 0)) * 100) / 100;
    symMap.set(r.symbol, e);
  }
  for (const r of dRows) {
    const e = symMap.get(r.symbol) ?? { symbol: r.symbol, aN: 0, aNet: 0, bN: 0, bNet: 0, cN: 0, cNet: 0, dN: 0, dNet: 0 };
    e.dN += 1;
    e.dNet = Math.round((e.dNet + (r.pnlPct ?? 0)) * 100) / 100;
    symMap.set(r.symbol, e);
  }
  const bySymbol = [...symMap.values()].sort((x, y) => y.aN + y.bN + y.cN + y.dN - (x.aN + x.bN + x.cN + x.dN));

  return { a, b, c, d, live, aEquity, bEquity, cEquity, dEquity, bySymbol, generatedAt: new Date().toISOString() };
}