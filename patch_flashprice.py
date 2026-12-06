#!/usr/bin/env python3
# patch_flashprice.py - noi 2 duong gia vao fallback co san (Bybit)
#
# Bug 1: src/app/api/ticker/route.ts tu raw-fetch fapi.binance.com truc tiep.
#   Khi fapi bi chan/ban (IP 418), binanceHosts() tra [] -> route 502 ->
#   client giu map rong -> Mark /auto + /desk STALE vinh vien.
#   Fix: dung fetchBoard24h() (hosts failover + Bybit board fallback,
#   ban-aware) + board cache in-process 4s; map du 24h change/high/low/vol.
#
# Bug 2: flashEngine.lastPrice() hardcode fapi/v1/ticker/price — khong
#   fallback -> khi fapi hong, flashWatch skip mark -> lenh flash KHONG BAO
#   GIO dong SL/TP. Fix: lastPrice = getMarkPrice() (mark-price.ts, cung
#   nguon SL/TP cua engine chinh: Binance premiumIndex -> Bybit mark).
#
# Full-rewrite 2 file. Idempotent (marker skip). Backup .bak_flashprice.
import os, shutil, sys

FLASH = os.path.join('src', 'lib', 'flashEngine.ts')
TICKER = os.path.join('src', 'app', 'api', 'ticker', 'route.ts')

def rewrite(path, new, marker, label):
    if not os.path.exists(path):
        print(f'KHONG THAY FILE: {path}'); sys.exit(1)
    src = open(path, encoding='utf-8').read()
    if marker in src:
        print(f'da patch ({label}) - bo qua.'); return
    bak = path + '.bak_flashprice'
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f'  backup: {bak}')
    open(path, 'w', encoding='utf-8').write(new)
    print(f'+ rewrite {path} ({label})')

NEW_FLASH = r"""// ─── FLASH engine — lab song song, KHONG dong ma engine chinh ───────────────
// methodId="flash" tren moi row AutoTrade. Mac dinh OFF: bat bang
//   curl -X POST localhost:3000/api/flash -H 'content-type: application/json' -d '{"on":true}'
// ─── SIGNAL: XGB DUNG CHUNG TU ENGINE CHINH ─────────────────────────────────
// Doc scan-state.json (loadScanState) — ket qua scan XGB cua engine chinh,
// khong tu quet EMA nua. Moi chu ky 30s: loc row fresh (<= FLASH_SCAN_TTL_MIN,
// mac dinh 15'), floor probToward >= FLASH_MINPROB (mac dinh 0.60 — data law:
// bucket 0.55-0.59 am), sort giam dan, QUAT lan luot theo thu hang den khi full MAX_OPEN.
// KHONG officer, KHONG wyckoff/whale/memory gate. Giu: kill-switch expectancy
// 20 lenh, cooldown 60m sau lenh thua cung symbol|tf, hardGate vi-trong
// (fee inversion + liq vs SL).
// ─── VON: stake tu VI FLASH (getWallet("flash") = flash-settled - locked) ───
// Mac dinh 1% vi flash 100K = 1000 USDT/lenh, max 3 lenh mo (FLASH_MAX_OPEN).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "./db";
import { closeTradeDirect } from "./engine";
import { clampLev, clampStake } from "./params";
import { getWallet } from "./staking";
import { loadScanState } from "./scan-state";
import type { ScanRow } from "./autotrade";
import { getMarkPrice } from "./mark-price";

const STATE_FILE = process.env.FLASH_STATE_FILE || path.join(os.homedir(), ".elliott-flash-state.json");
const SYMBOLS = (process.env.FLASH_SYMBOLS || "").split(",").map((s) => s.trim()).filter(Boolean);
const SCAN_TTL_MS = Number(process.env.FLASH_SCAN_TTL_MIN || 15) * 60_000;
const MIN_PROB = Number(process.env.FLASH_MINPROB || 0.6);
const STAKE_PCT = Number(process.env.FLASH_STAKE || 1);
const MAX_OPEN = Number(process.env.FLASH_MAX_OPEN || 3);
const LEV = Number(process.env.FLASH_LEV || 10);
const FEE_PCT = 0.05;
const COOLDOWN_MIN = 60;
const KILL_N = 20;
const METHOD = "flash";

type FlashState = { on: boolean; autoOff?: string | null; ts?: string };
export function flashState(): FlashState {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as FlashState; } catch { return { on: false }; }
}
export function setFlashState(on: boolean, autoOff?: string): FlashState {
  const st: FlashState = { on, autoOff: autoOff ?? null, ts: new Date().toISOString() };
  fs.writeFileSync(STATE_FILE, JSON.stringify(st));
  return st;
}
const enabled = () => flashState().on === true;

async function lastPrice(symbol: string): Promise<number> {
  return getMarkPrice(symbol);
}
function probToward(r: ScanRow): number {
  const p = Number(r.prob ?? 0.5);
  return r.bias === "LONG" ? p : 1 - p;
}
function hardGate(slPct: number, tpPct: number, lev: number): string | null {
  if (tpPct * lev - 2 * FEE_PCT * lev <= 0) return "fee inversion";
  if (100 / lev / slPct < 2) return "liq " + (100 / lev / slPct).toFixed(2) + "x beyond SL";
  return null;
}
async function equity(): Promise<number> {
  const w = await getWallet("flash").catch(() => 0);
  return w > 0 ? w : 100000;
}

let scanning = false;
async function flashScan(): Promise<void> {
  if (scanning || !enabled()) return;
  scanning = true;
  try {
    const open = await db.autoTrade.findMany({ where: { methodId: METHOD, status: "open" } });
    if (open.length >= MAX_OPEN) return;
    const closed = await db.autoTrade.findMany({ where: { methodId: METHOD, status: "closed" } });
    const recent = closed
      .sort((a, b) => (b.exitTime ? +new Date(b.exitTime) : 0) - (a.exitTime ? +new Date(a.exitTime) : 0))
      .slice(0, KILL_N);
    if (recent.length >= KILL_N) {
      const exp = recent.reduce((s, t) => s + (t.pnlPct ?? 0), 0) / recent.length;
      if (exp <= 0) {
        setFlashState(false, "expectancy " + exp.toFixed(2) + "% qua " + recent.length + " lenh");
        console.log("[flash] KILL-SWITCH: expectancy " + exp.toFixed(2) + "% -> engine OFF");
        return;
      }
    }
    const cool = new Map<string, number>();
    for (const t of closed) {
      if ((t.pnlPct ?? 0) <= 0 && t.exitTime) cool.set(t.symbol + "|" + t.interval, +new Date(t.exitTime));
    }
    const st = loadScanState();
    const rows = st.scan && Date.now() - st.scan.at <= SCAN_TTL_MS ? st.scan.rows : [];
    const cands = rows
      .filter((r) => SYMBOLS.length === 0 || SYMBOLS.includes(r.symbol))
      .filter((r) => probToward(r) >= MIN_PROB)
      .sort((a, b) => probToward(b) - probToward(a));
    if (cands.length === 0) return;
    for (const cand of cands) {
      if (open.length >= MAX_OPEN) return;
      if (open.some((t) => t.symbol === cand.symbol && t.interval === cand.interval)) continue;
      const lastLoss = cool.get(cand.symbol + "|" + cand.interval);
      if (lastLoss && Date.now() - lastLoss < COOLDOWN_MIN * 60_000) continue;
      const price = await lastPrice(cand.symbol).catch(() => 0);
      if (!(price > 0)) continue;
      const slPct = Math.max(0.3, Number(cand.slPct) || 1);
      const tpPct = Math.max(slPct * 1.2, Number(cand.tpPct) || slPct * 2);
      const stake = clampStake(STAKE_PCT);
      const lev = clampLev(LEV);
      const why = hardGate(slPct, tpPct, lev);
      if (why) { console.log("[flash] gate " + cand.symbol + " " + cand.interval + " " + cand.bias + ": " + why); continue; }
      const eq = await equity();
      const created = await db.autoTrade.create({ data: {
        id: "flash-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
        symbol: cand.symbol, interval: cand.interval, side: cand.bias,
        entryPrice: price, slPct, tpPct,
        leverage: lev, stakePct: stake, stakeAmt: (eq * stake) / 100,
        capitalBefore: eq, methodId: METHOD, status: "open",
      } as any });
      open.push(created as any);
      console.log("[flash] OPEN(xgb " + probToward(cand).toFixed(3) + ") " + cand.bias + " " + cand.symbol + " " + cand.interval + " @ " + price + " SL " + slPct + "% TP " + tpPct + "% x" + lev + " stake " + stake + "%");
    }
  } catch (e) {
    console.error("[flash] scan error: " + (e instanceof Error ? e.message : e));
  } finally { scanning = false; }
}

const peak = new Map<string, number>();
let watching = false;
async function flashWatch(): Promise<void> {
  if (watching || !enabled()) return;
  watching = true;
  try {
    const open = await db.autoTrade.findMany({ where: { methodId: METHOD, status: "open" } });
    for (const t of open) {
      const price = await lastPrice(t.symbol).catch(() => 0);
      if (!(price > 0)) continue;
      const move = t.side === "SHORT" ? ((t.entryPrice - price) / t.entryPrice) * 100 : ((price - t.entryPrice) / t.entryPrice) * 100;
      const pk = Math.max(peak.get(t.id) ?? 0, move);
      peak.set(t.id, pk);
      const r = t.slPct;
      if (move <= -r) {
        peak.delete(t.id);
        await closeTradeDirect(t.id, price, "sl", price);
        console.log("[flash] SL " + t.symbol + " " + t.interval + " " + move.toFixed(2) + "%");
        continue;
      }
      if (move >= t.tpPct) {
        peak.delete(t.id);
        await closeTradeDirect(t.id, price, "tp", price);
        console.log("[flash] TP " + t.symbol + " " + t.interval + " +" + move.toFixed(2) + "%");
        continue;
      }
      if (pk >= r) {
        const stop = Math.max(0, pk - r);
        if (move <= stop) {
          peak.delete(t.id);
          await closeTradeDirect(t.id, price, move > 0 ? "trail" : "sl", price);
          console.log("[flash] EXIT " + (move > 0 ? "trail" : "sl") + " " + t.symbol + " " + t.interval + " " + move.toFixed(2) + "%");
        }
      }
    }
  } catch (e) {
    console.error("[flash] watch error: " + (e instanceof Error ? e.message : e));
  } finally { watching = false; }
}

let booted = false;
export function flashBoot(): void {
  if (booted) return;
  booted = true;
  setInterval(() => void flashScan(), 30_000);
  setInterval(() => void flashWatch(), 10_000);
  if (enabled()) console.log("[flash] booted ON(xgb-shared) — floor " + MIN_PROB + ", stake " + STAKE_PCT + "% vi flash, maxOpen " + MAX_OPEN + ", ttl " + (SCAN_TTL_MS / 60_000) + "p");
}
"""
NEW_TICKER = r"""import { NextRequest, NextResponse } from "next/server";
import type { Ticker } from "@/lib/types";
import { aliasFuturesSymbol } from "@/lib/types";
import { fetchBoard24h, type TickerRow } from "@/lib/klines-direct";

/**
 * Binance USDT-M Futures 24hr ticker for a symbol list — powers the live price
 * strip and the watchlist. `?symbols=BTCUSDT,ETHUSDT` (validated, capped 500).
 * The futures `/fapi/v1/ticker/24hr` endpoint IGNORES the `symbols` array
 * param and always answers with the whole board, so we fetch the board once
 * (in-process 4s cache) and filter to the requested symbols here.
 * Board fetch goes through fetchBoard24h — binance hosts with failover AND a
 * Bybit linear board fallback, so an fapi outage/ban no longer blanks every
 * Mark price on /auto (STALE) and /desk.
 */

let boardCache: { at: number; map: Map<string, TickerRow> } | null = null;
async function board(): Promise<Map<string, TickerRow>> {
  if (boardCache && Date.now() - boardCache.at < 4000) return boardCache.map;
  const map = await fetchBoard24h();
  boardCache = { at: Date.now(), map };
  return map;
}

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("symbols") ?? "";
  const symbols = Array.from(
    new Set(
      raw
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z0-9]{5,20}$/.test(s))
        // legacy spot names resolve to their perp listing (PEPEUSDT→1000PEPEUSDT);
        // pairs with no perp (DAIUSDT, TONUSDT) are dropped silently here —
        // the watchlist polls every 5s and must not break on one stale entry
        .flatMap((s) => {
          const alias = aliasFuturesSymbol(s);
          return alias == null ? [] : [alias];
        }),
    ),
  ).slice(0, 500);

  if (symbols.length === 0) {
    return NextResponse.json({ error: "no valid symbols" }, { status: 400 });
  }

  let lastErr: string | null = null;
  try {
    const byS = await board();
    // board fetched fine but none of the requested pairs trade on futures →
    // same 400 "invalid symbol" semantics the custom-pair form relies on
    if (!symbols.some((s) => byS.has(s))) {
      return NextResponse.json({ error: "invalid symbol" }, { status: 400 });
    }
    // keep the caller's order, silently drop pairs not on the perp board
    const tickers: Ticker[] = symbols.flatMap((s) => {
      const r = byS.get(s);
      return r
        ? [
            {
              symbol: r.symbol,
              price: Number(r.price) || 0,
              changePct: Number(r.changePct) || 0,
              high: Number(r.high) || 0,
              low: Number(r.low) || 0,
              quoteVolume: Number(r.quoteVolume) || 0,
            },
          ]
        : [];
    });
    return NextResponse.json(
      { tickers, serverTime: Date.now() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    lastErr = e instanceof Error ? e.message : "fetch failed";
  }
  return NextResponse.json({ error: "binance_unreachable", detail: lastErr }, { status: 502 });
}
"""

def main():
    rewrite(FLASH, NEW_FLASH, './mark-price', 'flashEngine lastPrice -> getMarkPrice')
    rewrite(TICKER, NEW_TICKER, 'fetchBoard24h', 'ticker route -> fetchBoard24h + Bybit fallback')
    print('  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott')

if __name__ == "__main__":
    main()
