#!/usr/bin/env python3
# patch_desklive.py - /desk chay du lieu FLASH THAT (bo sim tien ao)
# 1) use-desk-live.ts: GHI DE TOAN BO FILE — positions = lenh flash that
#    (GET /api/flash openRows), mark = gia perp that (/api/ticker poll 5s
#    no-store), balance = vi flash that (GET /api/flash/wallet). DeskEngine
#    con lai chi de giu layout (pipeline/flow/chart/tape) — khong sinh tien ao.
# 2) right-rail.tsx + desk/page.tsx: nhan "SIM POSITIONS"/"DESK SIM BALANCE"/
#    badge SIM -> "FLASH POSITIONS"/"FLASH BALANCE"/badge FLASH.
# Idempotent. Backup .bak_desklive.
import os, shutil, sys

UDL = os.path.join("src", "hooks", "use-desk-live.ts")
RR = os.path.join("src", "components", "desk", "right-rail.tsx")
PG = os.path.join("src", "app", "desk", "page.tsx")

NEW_UDL = r"""
"use client";
// ─── useDeskLive — dữ liệu /desk lấy từ FLASH engine THẬT ──────────────────
// Positions = lệnh methodId=flash đang mở (DB AutoTrade qua GET /api/flash),
// Mark = giá perp thật (/api/ticker, poll 5s, no-store), Balance = ví flash
// thật (GET /api/flash/wallet: settled/locked/available + stats closed/wins).
// DeskEngine (client sim) CHỈ còn giữ vai trò visual: pipeline agents, flow,
// fills/tape, events, regime, drawdown — không còn sinh tiền ảo nữa.
import { useEffect, useRef, useState } from "react";
import { DeskEngine, type Candle, type UniverseRow } from "@/lib/desk/engine";
import { deskGatePass } from "@/lib/desk/gate";
export type DeskTF = "1m" | "5m";
const DESK_UNIVERSE_SYMBOLS = "BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,DOGEUSDT,ADAUSDT,LINKUSDT".split(",");
const FLASH_START_CAP = 100000;

type FlashRow = {
  symbol?: string;
  side?: string;
  entryPrice?: number;
  leverage?: number;
  stakeAmt?: number;
  slPct?: number;
  tpPct?: number;
  entryTime?: string | null;
};
type WalletSnap = {
  settled?: number;
  locked?: number;
  available?: number;
  stats?: { closed?: number; wins?: number; winRate?: number; netPnlPct?: number } | null;
};
type MarksSnap = { rows: FlashRow[]; marks: Record<string, number>; wallet: WalletSnap | null };

function normSym(s: string): string {
  const up = s.toUpperCase().trim();
  if (up.endsWith("USDT")) return up;
  if (up.endsWith("USD")) return up + "T";
  return up + "USDT";
}
function decOf(price: number): number {
  if (!(price > 0)) return 4;
  if (price >= 1000) return 1;
  if (price >= 100) return 2;
  if (price >= 1) return 4;
  return 6;
}
async function fetchCandles(symbol: string, tf: DeskTF): Promise<Array<Candle>> {
  const sym = normSym(symbol);
  const res = await fetch("/api/klines?symbol=" + sym + "&interval=" + tf + "&limit=200", { cache: "no-store" });
  if (res.ok === false) return new Array<Candle>();
  const j: any = await res.json().catch(() => null);
  if (j === null) return new Array<Candle>();
  const d: any = j.data;
  const raw: any = j.klines ?? (d ? d.klines : null) ?? (Array.isArray(d) ? d : null);
  if (Array.isArray(raw) === false) return new Array<Candle>();
  const mapped = raw.map((k: any) => ({ t: Number(k.t), o: Number(k.o), h: Number(k.h), l: Number(k.l), c: Number(k.c), v: Number(k.v ?? 0) }));
  let maxV = 0;
  for (const c of mapped) { if (c.v > maxV) maxV = c.v; }
  for (const c of mapped) { if (maxV > 0) c.v = c.v / maxV; }
  return mapped.filter((c) => isFinite(c.c)) as Array<Candle>;
}
async function fetchFlashState(): Promise<{ openRows?: FlashRow[] } | null> {
  const res = await fetch("/api/flash", { cache: "no-store" });
  if (res.ok === false) return null;
  return (await res.json().catch(() => null)) as { openRows?: FlashRow[] } | null;
}
async function fetchWallet(): Promise<WalletSnap | null> {
  const res = await fetch("/api/flash/wallet", { cache: "no-store" });
  if (res.ok === false) return null;
  return (await res.json().catch(() => null)) as WalletSnap | null;
}
async function fetchMarks(symbols: string[]): Promise<Record<string, number>> {
  if (symbols.length === 0) return {};
  const res = await fetch("/api/ticker?symbols=" + encodeURIComponent(symbols.join(",")), { cache: "no-store" });
  if (res.ok === false) return {};
  const j: any = await res.json().catch(() => null);
  const map: Record<string, number> = {};
  for (const tk of (j?.tickers ?? []) as Array<{ symbol: string; price: number }>) {
    const p = Number(tk.price);
    if (Number.isFinite(p) && p > 0) map[tk.symbol] = p;
  }
  return map;
}
function toUniverseRow(sym: string, candles: Array<Candle>, rank: number): UniverseRow {
  const last = candles.at(-1);
  const first = candles.at(0);
  const price = last ? last.c : 0;
  const chg = first && first.o && price ? (price - first.o) / first.o * 100 : 0;
  let hi = 0;
  let lo = 0;
  let started = false;
  for (const c of candles) {
    if (started === false) { hi = c.h; lo = c.l; started = true; }
    else { if (c.h > hi) hi = c.h; if (c.l < lo) lo = c.l; }
  }
  const atrPct = price && hi > 0 ? (hi - lo) / price * 100 : 0;
  const trend = first && first.o && price ? Math.max(-1, Math.min(1, (price - first.o) / first.o * 20)) : 0;
  return { rank: rank, sym: sym, staple: sym === "BTCUSDT" || sym === "ETHUSDT", price: price, dec: price >= 1000 ? 1 : price >= 100 ? 2 : 4, chg24h: chg, atrPct: atrPct, trend: trend };
}
// Lệnh flash thật → position shape mà RightRail/agent card hiển thị.
function realPosition(r: FlashRow, marks: Record<string, number>) {
  const sym = normSym(String(r.symbol ?? ""));
  const side = String(r.side ?? "").toUpperCase() === "SHORT" ? "SHORT" : "LONG";
  const entry = Number(r.entryPrice ?? 0);
  const lev = Number(r.leverage ?? 1) || 1;
  const margin = Number(r.stakeAmt ?? 0);
  const mark = marks[sym] ?? entry;
  const mv = entry > 0 && mark > 0 ? (side === "SHORT" ? (entry - mark) / entry : (mark - entry) / entry) : 0;
  const roi = mv * 100 * lev;
  return {
    coin: sym.replace(/USDT$/, ""),
    dir: side,
    entry: entry,
    mark: mark,
    dec: decOf(mark || entry),
    lev: lev,
    sizeUsd: margin * lev,
    marginUsd: margin,
    uPnlUsd: (margin * roi) / 100,
    uPnlPct: roi,
  };
}
function derive(base: any, m: MarksSnap): any {
  const rows = m.rows ?? [];
  const marks = m.marks ?? {};
  const positions = rows.map((r) => realPosition(r, marks));
  const agents = Array.isArray(base.agents) ? base.agents : [];
  base.agents = agents.map((a: any, i: number) => ({ ...a, position: i < positions.length ? positions[i] : null }));
  base.positions = positions;
  base.openPositions = positions;
  const unrealized = positions.reduce((s, p) => s + p.uPnlUsd, 0);
  const settled = Number(m.wallet?.settled ?? FLASH_START_CAP);
  const locked = Number(m.wallet?.locked ?? 0);
  const available = Math.max(0, settled - locked);
  const realized = settled - FLASH_START_CAP;
  const equity = settled + unrealized;
  base.account = {
    settled: settled, locked: locked, available: available, equity: equity,
    positions: positions.length, pnl: unrealized, totalPnl: unrealized,
    realized: realized, unrealized: unrealized,
  };
  base.equity = equity;
  base.settled = settled;
  base.locked = locked;
  base.available = available;
  base.sessionPnl = realized;
  base.realizedPnl = realized;
  base.unrealizedPnl = unrealized;
  base.unrealized = unrealized;
  base.totalPnl = unrealized;
  base.positionCount = positions.length;
  base.openPositionCount = positions.length;
  base.trades = Number(m.wallet?.stats?.closed ?? 0);
  base.wins = Number(m.wallet?.stats?.wins ?? 0);
  return base;
}
export function useDeskLive(tf: DeskTF, symbol?: string) {
  const engineRef = useRef<any>(null);
  const baseRef = useRef<any>(null);
  const marksRef = useRef<MarksSnap>({ rows: [], marks: {}, wallet: null });
  const state = useState<any>(null);
  const snap = state.at(0);
  const setSnap = state.at(1);
  const symArg = symbol ?? "BTCUSDT";
  useEffect(() => {
    let dead = false;
    let syncing = false;
    let universeSyncing = false;
    const engine = new DeskEngine();
    engine.seed();
    engineRef.current = engine;
    void deskGatePass();
    const publish = () => {
      if (dead || !baseRef.current) return;
      setSnap(derive(baseRef.current, marksRef.current));
    };
    const refreshMarks = async () => {
      try {
        const [flash, wallet] = await Promise.all([fetchFlashState().catch(() => null), fetchWallet().catch(() => null)]);
        const rows = (flash?.openRows ?? []) as FlashRow[];
        const syms = Array.from(new Set(rows.map((r) => normSym(String(r.symbol ?? ""))).filter((s) => /^[A-Z0-9]{5,20}$/.test(s))));
        const marks = await fetchMarks(syms).catch(() => ({}));
        if (dead) return;
        marksRef.current = { rows: rows, marks: marks, wallet: wallet };
      } catch { /* giữ snapshot cũ */ }
    };
    const sync = async () => {
      if (dead || syncing) return;
      syncing = true;
      try {
        const base: any = engine.tick();
        if (Array.isArray(base.agents) === false) base.agents = [];
        if (Array.isArray(base.books) === false) base.books = [];
        if (Array.isArray(base.universe) === false) base.universe = [];
        if (Array.isArray(base.candles) === false) base.candles = [];
        if (Array.isArray(base.positions) === false) base.positions = [];
        if (Array.isArray(base.events) === false) base.events = [];
        const focus = normSym(base.flow ? base.flow.focusCoin : symArg);
        const [candles] = await Promise.all([fetchCandles(focus, tf).catch(() => [])]);
        if (dead) return;
        base.tf = tf;
        base.isLive = candles.length > 0;
        base.mode = "live";
        base.feed = candles.length > 0 ? "binance-candles" : "unavailable";
        if (candles.length) base.candles = candles;
        baseRef.current = base;
        await refreshMarks();
        publish();
        if (!universeSyncing) {
          universeSyncing = true;
          void Promise.all(DESK_UNIVERSE_SYMBOLS.map(async (s, i) => {
            const cs = s === focus && candles.length ? candles : await fetchCandles(s, tf).catch(() => []);
            return toUniverseRow(s, cs, i + 1);
          }))
            .then((batch) => {
              const validRows = batch.filter((row) => Number.isFinite(row.price) && row.price > 0);
              if (!dead) setSnap((current: any) => current ? { ...current, universe: validRows } : current);
            })
            .catch((error) => {
              console.error("[desk] universe refresh failed:", error);
            })
            .finally(() => {
              universeSyncing = false;
            });
        }
      } finally {
        syncing = false;
      }
    };
    sync();
    const pollId = setInterval(() => void sync(), 15000);
    const markId = setInterval(() => void (async () => { await refreshMarks(); publish(); })(), 5000);
    return () => { dead = true; clearInterval(pollId); clearInterval(markId); };
  }, [tf, symbol ?? "BTCUSDT"]);
  return snap;
}
"""

MARKER_UDL = r"""dữ liệu /desk lấy từ FLASH engine THẬT"""

OLD_PG = r"""<span className="h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
              SIM
            </span>"""
NEW_PG = r"""<span className="h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
              FLASH
            </span>"""

OLD_RR_LINE = r"""      <Panel title="SIM POSITIONS · OPEN" right={`${positions.length} simulated · ${fmtUsd(uPnl)}`} grow>"""
NEW_RR_LINE = r"""      <Panel title="FLASH POSITIONS · OPEN" right={`${positions.length} live · ${fmtUsd(uPnl)}`} grow>"""

def full_rewrite(path, new, marker, tag):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    src = open(path, encoding="utf-8").read()
    if marker in src:
        print(f"da patch ({tag}) - bo qua."); return
    bak = path + ".bak_desklive"
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f"  backup: {bak}")
    open(path, "w", encoding="utf-8").write(new)
    print(f"+ ghi de {path} ({tag})")

def edit(path, pairs, marker, label):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    src = open(path, encoding="utf-8").read()
    if marker in src:
        print(f"da patch ({label}) - bo qua."); return
    for old, new in pairs:
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {label}] grep -nF {old[:50]!r} {path} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    bak = path + ".bak_desklive"
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f"  backup: {bak}")
    open(path, "w", encoding="utf-8").write(src)
    print(f"+ sua {path} ({label})")

def main():
    full_rewrite(UDL, NEW_UDL, MARKER_UDL, "use-desk-live: real flash data")
    edit(RR, [
        ("          DESK SIM BALANCE", "          FLASH BALANCE"),
        (OLD_RR_LINE, NEW_RR_LINE),
    ], "FLASH POSITIONS", "right-rail labels")
    edit(PG, [(OLD_PG, NEW_PG)], "FLASH", "desk badge")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
