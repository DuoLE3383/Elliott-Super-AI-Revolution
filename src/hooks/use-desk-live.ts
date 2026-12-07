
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
// Nguon positions: /api/autotrade?part=open (rows day du entryPrice/leverage/
// stakeAmt, filter methodId=flash) — /api/flash o mot so host tra openRows
// rut gon thieu field -> the vi the hien E 0.000000 / 1x / $0.0K.
async function fetchFlashOpens(): Promise<FlashRow[]> {
  // Nguon chinh: /api/flash -> openFull. Du phong: sổ autotrade.
  const res = await fetch("/api/flash", { cache: "no-store" });
  if (res.ok) {
    const j: any = await res.json().catch(() => null);
    if (Array.isArray(j?.openFull)) return j.openFull as FlashRow[];
  }
  const r2 = await fetch("/api/autotrade?part=open", { cache: "no-store" });
  if (r2.ok === false) return [];
  const j2: any = await r2.json().catch(() => null);
  const opens: any[] = Array.isArray(j2?.opens) ? j2.opens : j2?.open ? [j2.open] : [];
  return opens.filter((r) => String(r?.methodId ?? "") === "flash") as FlashRow[];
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
  const slPct = Number(r.slPct ?? 0);
  const tpPct = Number(r.tpPct ?? 0);
  const slPrice = entry > 0 && slPct > 0 ? (side === "SHORT" ? entry * (1 + slPct / 100) : entry * (1 - slPct / 100)) : null;
  const tpPrice = entry > 0 && tpPct > 0 ? (side === "SHORT" ? entry * (1 - tpPct / 100) : entry * (1 + tpPct / 100)) : null;
  return {
    coin: sym.replace(/USDT$/, ""),
    dir: side,
    entry: entry,
    mark: mark,
    dec: decOf(mark || entry),
    slPrice,
    tpPrice,
    lev: lev,
    sizeUsd: margin * lev,
    marginUsd: margin,
    uPnlUsd: (margin * roi) / 100,
    uPnlPct: roi,
  };
}
function flashKey(r: FlashRow): string {
  return `${normSym(String(r.symbol ?? ""))}|${String(r.side ?? "").toUpperCase()}|${String(r.entryTime ?? r.entryPrice ?? "")}`;
}
function flashLabel(r: FlashRow): string {
  const coin = normSym(String(r.symbol ?? "")).replace(/USDT$/, "");
  const side = String(r.side ?? "").toUpperCase();
  const px = Number(r.entryPrice ?? 0);
  return `${side} ${coin}${px > 0 ? ` @ ${px}` : ""}`;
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
  // /api/flash/wallet tra {ok, wallet:{settled,locked,available}, stats:{...}} —
  // doc sai cap truoc day (m.wallet.settled = undefined) -> FLASH BALANCE luon
  // 100000, LOCKED $0, AVAILABLE 100000, REALIZED PNL $0 du lenh flash that.
  const wj: any = (m.wallet ?? {}) as any;
  const ws: any = wj?.wallet ?? wj;
  const wstats: any = wj?.stats ?? null;
  const settled = Number(ws?.settled ?? FLASH_START_CAP);
  const locked = Number(ws?.locked ?? 0);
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
  base.trades = Number(wstats?.closed ?? 0);
  base.wins = Number(wstats?.wins ?? 0);
  return base;
}
export function useDeskLive(tf: DeskTF, symbol?: string) {
  const engineRef = useRef<any>(null);
  const baseRef = useRef<any>(null);
  const marksRef = useRef<MarksSnap>({ rows: [], marks: {}, wallet: null });
  // DESK-EVENTS — mirror lenh flash that vao events feed: diff theo key
  // symbol|side|entryTime giua 2 lan poll; bo qua lan load dau de khong spam
  // toan bo position open cu.
  const flashFeedRef = useRef<Array<{ text: string; ts: number }>>([]);
  const seenFlashRef = useRef<Map<string, FlashRow> | null>(null);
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
    const recordFlashFeed = (rows: FlashRow[]) => {
      const now = Date.now();
      const next = new Map<string, FlashRow>();
      for (const r of rows) {
        const k = flashKey(r);
        if (k) next.set(k, r);
      }
      const prev = seenFlashRef.current;
      if (prev) {
        const feed = flashFeedRef.current;
        for (const [k, r] of next) {
          if (!prev.has(k)) feed.unshift({ text: `FLASH OPEN ${flashLabel(r)}`, ts: now });
        }
        for (const [k, r] of prev) {
          if (!next.has(k)) feed.unshift({ text: `FLASH CLOSE ${flashLabel(r)}`, ts: now });
        }
        flashFeedRef.current = feed.slice(0, 60);
      }
      seenFlashRef.current = next;
    };
    const refreshMarks = async () => {
      try {
        const [rows, wallet] = await Promise.all([fetchFlashOpens().catch(() => []), fetchWallet().catch(() => null)]);
        const syms = Array.from(new Set(rows.map((r) => normSym(String(r.symbol ?? ""))).filter((s) => /^[A-Z0-9]{5,20}$/.test(s))));
        const marks = await fetchMarks(syms).catch(() => ({}));
        if (dead) return;
        marksRef.current = { rows: rows, marks: marks, wallet: wallet };
        recordFlashFeed(rows);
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
        const agoMinOf = (ts: number) => Math.max(0, Math.round((Date.now() - ts) / 60000));
        const flashEvts = flashFeedRef.current.map((fe) => ({ text: fe.text, agoMin: agoMinOf(fe.ts) }));
        base.events = [...flashEvts, ...base.events].slice(0, 60);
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
