
"use client";
import { useEffect, useRef, useState } from "react";
import { DeskEngine, type Candle, type UniverseRow } from "@/lib/desk/engine";
import { deskGatePass } from "@/lib/desk/gate";
export type DeskTF = "1m" | "5m";
const DESK_UNIVERSE_SYMBOLS = "BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,DOGEUSDT,ADAUSDT,LINKUSDT".split(",");

function normSym(s: string): string {
  const up = s.toUpperCase().trim();
  if (up.endsWith("USDT")) return up;
  if (up.endsWith("USD")) return up + "T";
  return up + "USDT";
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
async function fetchDeskWallet() {
  const res = await fetch("/api/desk/wallet", { cache: "no-store" });
  if (res.ok === false) return null;
  return await res.json().catch(() => null);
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
export async function placeDeskOrder(sym: string, side: string, sizeUsd: number) {
  const body = JSON.stringify({ symbol: normSym(sym), side: side, sizeUsd: sizeUsd });
  let res = await fetch("/api/desk/order", { method: "POST", headers: { "Content-Type": "application/json" }, body: body }).catch(() => null);
  if (res && res.ok) return await res.json().catch(() => null);
  res = await fetch("/api/autotrade", { method: "POST", headers: { "Content-Type": "application/json" }, body: body }).catch(() => null);
  if (res && res.ok) return await res.json().catch(() => null);
  return null;
}
export function useDeskLive(tf: DeskTF, symbol?: string) {
  const engineRef = useRef<any>(null);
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
        const [candles, wallet] = await Promise.all([
          fetchCandles(focus, tf).catch(() => []),
          fetchDeskWallet().catch(() => null),
        ]);
        if (dead) return;
        base.tf = tf;
        base.isLive = candles.length > 0;
        base.mode = "simulation";
        base.feed = candles.length > 0 ? "binance-candles" : "unavailable";
        if (candles.length) base.candles = candles;
        let settled = 100000;
        if (wallet) settled = wallet.settled ?? 100000;
        if (base.positions.length === 0) {
          const built: any[] = [];
          for (const a of base.agents) {
            if (a.position) { built.push(a.position); }
            else if (Array.isArray(a.positions)) {
              for (const p of a.positions) built.push(p);
            }
          }
          base.positions = built;
          base.openPositions = built;
        }
        let locked = 0;
        let unrealized = 0;
        for (const p of base.positions) {
          let sz = Number(p.sizeUsd ?? p.notional ?? p.margin ?? 0);
          if (sz === 0) {
            const q = Number(p.qty ?? p.quantity ?? p.size ?? 0);
            const px = Number(p.mark ?? p.price ?? p.entry ?? 0);
            sz = q * px;
          }
          locked = locked + sz;
          unrealized = unrealized + Number(p.uPnlUsd ?? p.pnl ?? p.upnl ?? p.unrealized ?? p.pnlUsd ?? 0);
        }
        let realized = 0;
        if (base.sessionPnl) realized = Number(base.sessionPnl);
        else if (base.realizedPnl) realized = Number(base.realizedPnl);
        else if (base.realized) realized = Number(base.realized);
        let totalPnl = realized + unrealized;
        let equity = settled + totalPnl;
        let available = equity - locked;
        if (available < 0) available = 0;
        base.account = { settled: settled, locked: locked, available: available, equity: equity, positions: base.positions.length, pnl: totalPnl, totalPnl: totalPnl, realized: realized, unrealized: unrealized };
        base.equity = equity;
        base.settled = settled;
        base.locked = locked;
        base.available = available;
        base.sessionPnl = realized;
        base.realizedPnl = realized;
        base.unrealizedPnl = unrealized;
        base.unrealized = unrealized;
        base.totalPnl = totalPnl;
        base.positionCount = base.positions.length;
        base.openPositionCount = base.positions.length;
        base.universe = [];
        setSnap(base);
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
    const pollId = setInterval(sync, tf === "1m" ? 15000 : 15000);
    return () => { dead = true; clearInterval(pollId); };
  }, [tf, symArg]);
  return snap;
}
