#!/usr/bin/env python3
# patch_flashbookb.py - flash entry THEO LOGIC BOOK B:
#   - TF 1m, tat ca pair (FLASH_TFS env, mac dinh '1m'; FLASH_SYMBOLS van chap nhan)
#   - prob > 0.80 (FLASH_MINPROB) & score > 60 (FLASH_MINSCORE) — bo moi filter khac + officer
#   - LEV + SL/TP mirror pipeline book B (engine.ts 2.2-2.3): tpMode manual->cfg,
#     dyn->dynLevelsAtEntry(klines, atrCoef, RR_TP_RATIO) fail-open row levels;
#     tradeLev = clampLev(dynLeverage(score, minScore, ATR)); levAdjSlTp (liq-cap);
#     SL-noise guard >= 0.8x ATR. Stake giu 1% vi flash. hardGate fee/liq cua flash giu lai.
# Full-rewrite src/lib/flashEngine.ts. Idempotent (marker skip). Backup .bak_flashbookb.
import os, shutil, sys

FL = os.path.join('src', 'lib', 'flashEngine.ts')

def rewrite(path, new, marker, label):
    if not os.path.exists(path):
        print(f'KHONG THAY FILE: {path}'); sys.exit(1)
    src = open(path, encoding='utf-8').read()
    if marker in src:
        print(f'da patch ({label}) - bo qua.'); return
    bak = path + '.bak_flashbookb'
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f'  backup: {bak}')
    open(path, 'w', encoding='utf-8').write(new)
    print(f'+ rewrite {path} ({label})')

NEW_FLASH = r"""// ─── FLASH engine — lab song song, KHONG dong ma engine chinh ───────────────
// methodId="flash" tren moi row AutoTrade. Mac dinh OFF: bat bang
//   curl -X POST localhost:3000/api/flash -H 'content-type: application/json' -d '{"on":true}'
// ─── SIGNAL: XGB DUNG CHUNG TU ENGINE CHINH ────────────────────────────────
// Doc scan-state.json (loadScanState) — ket qua scan XGB cua engine chinh,
// khong tu quet EMA nua. Moi chu ky 30s: loc row fresh (<= FLASH_SCAN_TTL_MIN,
// mac dinh 15'), TF FLASH_TFS (mac dinh "1m"), chi QUAT row co probToward >
// FLASH_MINPROB (mac dinh 0.80) VA score > FLASH_MINSCORE (mac dinh 60) —
// quy tac chu: prob > 80 + score > 60 la vao het, tat ca pair, sort giam dan
// den khi full MAX_OPEN.
// ─── ENTRY: LEV + SL/TP THEO LOGIC BOOK B (engine chinh) ───────────────────
// Mirror dung pipeline entry book B (engine.ts 2.2-2.3, BO filter + officer):
//   tpMode manual -> cfg.slPct/tpPct; dyn -> dynLevelsAtEntry(klines, atrCoef,
//   RR_TP_RATIO) fail-open ve row.slPct/tpPct; tradeLev = clampLev(dynLeverage(
//   score, minScore, ATR)); levAdjSlTp (liq-cap) + SL-noise guard >= 0.8x ATR.
// KHONG officer, KHONG wyckoff/whale/memory gate. Giu: kill-switch expectancy
// 20 lenh, cooldown 60m sau lenh thua cung symbol|tf, hardGate vi-trong
// (fee inversion + liq vs SL).
// ─── VON: stake tu VI FLASH (getWallet("flash") = flash-settled - locked) ──
// Mac dinh 1% vi flash 100K = 1000 USDT/lenh, max 3 lenh mo (FLASH_MAX_OPEN).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "./db";
import { closeTradeDirect } from "./engine";
import { clampLev, clampStake, pval, RR_TP_RATIO } from "./params";
import { getWallet } from "./staking";
import { loadScanState } from "./scan-state";
import type { ScanRow } from "./autotrade";
import { getMarkPrice } from "./mark-price";
import { engineSnapshot, dynLeverage } from "./engine";
import { levNormScale, levAdjSlTp } from "./autotrade";
import { dynLevelsAtEntry } from "./indicators";
import { fetchKlinesDirect } from "./klines-direct";

const STATE_FILE = process.env.FLASH_STATE_FILE || path.join(os.homedir(), ".elliott-flash-state.json");
const SYMBOLS = (process.env.FLASH_SYMBOLS || "").split(",").map((s) => s.trim()).filter(Boolean);
const TFS = (process.env.FLASH_TFS || "1m").split(",").map((s) => s.trim()).filter(Boolean);
const SCAN_TTL_MS = Number(process.env.FLASH_SCAN_TTL_MIN || 15) * 60_000;
const MIN_PROB = Number(process.env.FLASH_MINPROB || 0.8);
const MIN_SCORE = Number(process.env.FLASH_MINSCORE || 60);
const STAKE_PCT = Number(process.env.FLASH_STAKE || 1);
const MAX_OPEN = Number(process.env.FLASH_MAX_OPEN || 3);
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
let lastEmptyLog = 0;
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
      .filter((r) => TFS.length === 0 || TFS.includes(r.interval))
      .filter((r) => probToward(r) > MIN_PROB)
      .filter((r) => Number(r.score) > MIN_SCORE)
      .sort((a, b) => probToward(b) - probToward(a));
    if (cands.length === 0) {
      if (rows.length > 0 && Date.now() - lastEmptyLog > 600_000) {
        lastEmptyLog = Date.now();
        const tfRows = rows.filter((r) => TFS.length === 0 || TFS.includes(r.interval)).length;
        console.log("[flash] 0 cand — rows " + rows.length + ", TF-match " + tfRows + " (TFS " + (TFS.join("/") || "all") + "), prob>" + MIN_PROB + " & score>" + MIN_SCORE);
      }
      return;
    }
    for (const cand of cands) {
      if (open.length >= MAX_OPEN) return;
      if (open.some((t) => t.symbol === cand.symbol && t.interval === cand.interval)) continue;
      const lastLoss = cool.get(cand.symbol + "|" + cand.interval);
      if (lastLoss && Date.now() - lastLoss < COOLDOWN_MIN * 60_000) continue;
      const price = await lastPrice(cand.symbol).catch(() => 0);
      if (!(price > 0)) continue;
      // LEV + SL/TP THEO BOOK B — mirror pipeline entry engine chinh (2.2-2.3)
      let slPct = Math.max(0.3, Number(cand.slPct) || 1);
      let tpPct = Math.max(slPct * 1.2, Number(cand.tpPct) || slPct * 2);
      let lev = clampLev(10);
      try {
        const c: any = engineSnapshot().cfg;
        const coef = cand.atrCoef > 0 ? cand.atrCoef : Number(c.atrCoef) || 0;
        let live: { slPct: number; tpPct: number; atrPct: number } | null = null;
        if (c.tpMode === "dyn") {
          try {
            live = dynLevelsAtEntry(await fetchKlinesDirect(cand.symbol, cand.interval), coef, pval("RR_TP_RATIO", RR_TP_RATIO)) as any;
          } catch { live = null; }
        }
        slPct = c.tpMode === "manual" ? Number(c.slPct) : c.tpMode === "dyn" && live ? live.slPct : Number(cand.slPct);
        tpPct = c.tpMode === "manual" ? Number(c.tpPct) : c.tpMode === "dyn" && live ? live.tpPct : Number(cand.tpPct);
        lev = clampLev(dynLeverage(cand.score, Number(c.minScore) || 0, live?.atrPct ?? slPct));
        const levScale = c.tpMode === "manual" ? 1 : levNormScale(lev);
        const adj = levAdjSlTp(slPct, tpPct, levScale, lev);
        let finalSl = adj.slPct;
        let finalTp = adj.tpPct;
        if (cand.interval === "5m") {
          const atrNow5 = live?.atrPct ?? slPct;
          const slFloor = Math.max(atrNow5 * 2.5, Math.max(0.6, 4 / lev));
          if (finalSl < slFloor) { const k = slFloor / finalSl; finalSl = slFloor; finalTp = finalTp * k; }
        }
        const atrNow = live?.atrPct ?? slPct;
        if (finalSl < atrNow * 0.8) {
          console.log("[flash] noise_block " + cand.symbol + " " + cand.interval + " — SL " + finalSl.toFixed(2) + "% < 0.8x ATR " + atrNow.toFixed(2) + "% -> skip");
          continue;
        }
        slPct = finalSl;
        tpPct = finalTp;
      } catch { /* fail-open ve row levels + lev 10 */ }
      const stake = clampStake(STAKE_PCT);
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
  if (enabled()) console.log("[flash] booted ON(bookb) — floor " + MIN_PROB + ", score " + MIN_SCORE + ", TF " + (TFS.join("/") || "all") + ", lev+SL/TP bookB, stake " + STAKE_PCT + "% vi flash, maxOpen " + MAX_OPEN + ", ttl " + (SCAN_TTL_MS / 60_000) + "p");
}
"""

def main():
    rewrite(FL, NEW_FLASH, 'FLASH_TFS', 'flashEngine: TF 1m + lev/SL/TP book B')
    print('  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott')

if __name__ == "__main__":
    main()
