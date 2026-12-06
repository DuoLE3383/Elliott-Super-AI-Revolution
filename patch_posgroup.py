#!/usr/bin/env python3
# patch_posgroup.py - tag nhom (FLASH/A/B/C/D) o dau moi position +
# tach flash KHOI tong margin/PnL/EQUITY book chinh ben /auto +
# flash engine rule moi: probToward > 0.80 VA score > 60 (FLASH_MINPROB/FLASH_MINSCORE).
#
# Vấn đề: lệnh flash (methodId=flash) đang được đếm vào book B trên /auto:
#   Total Open Positions, Open Margin, EQUITY/Settled/Locked, breakdown
#   PnL theo book — trong khi flash có ví riêng (flash-settled). Và mỗi
#   position không phân biệt được thuộc nhóm nào.
#
# Fix:
#   1) auto-panel.tsx — launcher thêm group tag; Total/Margin/PnL/breakdown
#      CHỈ tính lệnh main, flash ra bucket F hiển thị riêng '... · $xF FLASH'.
#   2) auto-panel-positions.tsx — summary card (donut/LONG/SHORT/WR/uPnL)
#      chỉ tính main; badge từng row: FLASH (fuchsia) / A / C / D / B.
#   3) open-positions-modal.tsx — field group + badge đầu mỗi card
#      (FLASH = amber viền, book = sky), cả 2 render path.
#   4) flashEngine.ts — rule vào lệnh: probToward > FLASH_MINPROB (0.80)
#      VA score > FLASH_MINSCORE (60); bỏ floor 0.60 cũ.
#
# Idempotent (marker skip). Backup .bak_posgroup.
import os, shutil, sys

AP = os.path.join('src', 'components', 'auto-panel.tsx')
APP = os.path.join('src', 'components', 'auto-panel-positions.tsx')
OPM = os.path.join('src', 'components', 'open-positions-modal.tsx')
FL = os.path.join('src', 'lib', 'flashEngine.ts')

def edit(path, pairs, marker, label):
    if not os.path.exists(path):
        print(f'KHONG THAY FILE: {path}'); sys.exit(1)
    src = open(path, encoding='utf-8').read()
    if marker in src:
        print(f'da patch ({label}) - bo qua.'); return
    for old, new in pairs:
        n = src.count(old)
        if n != 1:
            print(f'  [anchor fail {label}] grep -nF ' + repr(old[:60]) + f' {path} (x{n})'); sys.exit(2)
        src = src.replace(old, new)
    bak = path + '.bak_posgroup'
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f'  backup: {bak}')
    open(path, 'w', encoding='utf-8').write(src)
    print(f'+ sua {path} ({label})')

def rewrite(path, new, marker, label):
    if not os.path.exists(path):
        print(f'KHONG THAY FILE: {path}'); sys.exit(1)
    src = open(path, encoding='utf-8').read()
    if marker in src:
        print(f'da patch ({label}) - bo qua.'); return
    bak = path + '.bak_posgroup'
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f'  backup: {bak}')
    open(path, 'w', encoding='utf-8').write(new)
    print(f'+ rewrite {path} ({label})')

NEW_FLASH = r'''// ─── FLASH engine — lab song song, KHONG dong ma engine chinh ───────────────
// methodId="flash" tren moi row AutoTrade. Mac dinh OFF: bat bang
//   curl -X POST localhost:3000/api/flash -H 'content-type: application/json' -d '{"on":true}'
// ─── SIGNAL: XGB DUNG CHUNG TU ENGINE CHINH ─────────────────────────────────
// Doc scan-state.json (loadScanState) — ket qua scan XGB cua engine chinh,
// khong tu quet EMA nua. Moi chu ky 30s: loc row fresh (<= FLASH_SCAN_TTL_MIN,
// mac dinh 15'), chi QUAT row co probToward > FLASH_MINPROB (mac dinh 0.80)
// VA score > FLASH_MINSCORE (mac dinh 60) — quy tac chu: prob > 80 + score > 60
// la vao het, sort giam dan den khi full MAX_OPEN.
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
const MIN_PROB = Number(process.env.FLASH_MINPROB || 0.8);
const MIN_SCORE = Number(process.env.FLASH_MINSCORE || 60);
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
      .filter((r) => probToward(r) > MIN_PROB)
      .filter((r) => Number(r.score) > MIN_SCORE)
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
  if (enabled()) console.log("[flash] booted ON(xgb-shared) — floor " + MIN_PROB + ", score " + MIN_SCORE + ", stake " + STAKE_PCT + "% vi flash, maxOpen " + MAX_OPEN + ", ttl " + (SCAN_TTL_MS / 60_000) + "p");
}
'''

AP_PAIRS = [
  (r'''    return {
      id: o.id,
      book: (o as any).book ?? (String(o.id ?? "").startsWith("A-") ? "A" : String(o.id ?? "").startsWith("C-") ? "C" : String(o.id ?? "").startsWith("D-") ? "D" : "B"),''',
   r'''    const groupTag = String((o as any).methodId ?? "") === "flash" ? "FLASH" : ((o as any).book ?? (String(o.id ?? "").startsWith("A-") ? "A" : String(o.id ?? "").startsWith("C-") ? "C" : String(o.id ?? "").startsWith("D-") ? "D" : "B"));
    return {
      id: o.id,
      group: groupTag,
      book: (o as any).book ?? (String(o.id ?? "").startsWith("A-") ? "A" : String(o.id ?? "").startsWith("C-") ? "C" : String(o.id ?? "").startsWith("D-") ? "D" : "B"),'''),
  (r'''                {(() => {
                  const tot = (opens ?? []).reduce((acc: any, o: any) => {''',
   r'''                {(() => {
                  // flash (methodId=flash) la vi flash wallet rieng — khong cong vao
                  // tong margin/PnL book chinh, hien rieng tag FLASH o dau moi the.
                  const flashOpens = (opens ?? []).filter((o: any) => String((o as any).methodId ?? "") === "flash");
                  const mainOpens = (opens ?? []).filter((o: any) => String((o as any).methodId ?? "") !== "flash");
                  const tot = mainOpens.reduce((acc: any, o: any) => {'''),
  (r'''                        <span className="text-xs font-semibold text-zinc-300">Total Open Positions ({(opens ?? []).length})</span>''',
   r'''                        <span className="text-xs font-semibold text-zinc-300">Total Open Positions ({mainOpens.length}){flashOpens.length > 0 && <span className="ml-1.5 rounded border border-amber-400/40 bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">{flashOpens.length} FLASH</span>}</span>'''),
  (r'''                          const by: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
                          for (const o of (opens ?? [])) {
                            const bk = String((o as any).book ?? (o as any).bookId ?? "B").toUpperCase().replace("BOOK", "").trim() || "B";
                            const key = ["A","B","C","D"].includes(bk) ? bk : "B";''',
   r'''                          const by: Record<string, number> = { A: 0, B: 0, C: 0, D: 0, F: 0 };
                          for (const o of (opens ?? [])) {
                            const bk = String((o as any).book ?? (o as any).bookId ?? "B").toUpperCase().replace("BOOK", "").trim() || "B";
                            const isFlash = String((o as any).methodId ?? "") === "flash";
                            const key = isFlash ? "F" : (["A","B","C","D"].includes(bk) ? bk : "B");'''),
  (r'''{fmt2(by.D)}D<span className="text-zinc-500">)</span>''',
   r'''{fmt2(by.D)}D{flashOpens.length > 0 && (<><span className="text-zinc-500"> · </span><span className="text-amber-300">{fmt2(by.F)} FLASH</span></>)}<span className="text-zinc-500">)</span>'''),
]

APP_PAIRS = [
  (r'''        {(() => {
          const nOpen = opens.length;
          const longs = opens.filter((o: any) => o.side === "LONG");
          const shorts = opens.filter((o: any) => o.side !== "LONG");
          const marginOf = (o: any) => marginAmtOf(o, capitalNow);
          let upnl = 0, marginSum = 0, roiWeighted = 0;
          for (const o of opens) {''',
   r'''        {(() => {
          // flash (methodId=flash) la vi flash wallet rieng — khong cong vao
          // tom tat hieu suat book chinh (Open/LONG/SHORT/uPnL/donut).
          const mainOpens = opens.filter((o: any) => String((o as any).methodId ?? "") !== "flash");
          const nOpen = mainOpens.length;
          const longs = mainOpens.filter((o: any) => o.side === "LONG");
          const shorts = mainOpens.filter((o: any) => o.side !== "LONG");
          const marginOf = (o: any) => marginAmtOf(o, capitalNow);
          let upnl = 0, marginSum = 0, roiWeighted = 0;
          for (const o of mainOpens) {'''),
  (r'''                  const book = open.book ?? "B";''',
   r'''                  const book = String((open as any).methodId ?? "") === "flash" ? "FLASH" : (open.book ?? "B");'''),
  (r'''                        <span className={`rounded px-1.5 py-0.5 font-mono text-xs font-bold ${book === "A" ? "bg-violet-950/70 text-violet-300" : book === "C" ? "bg-amber-950/70 text-amber-300" : book === "D" ? "bg-emerald-950/70 text-emerald-300" : "bg-sky-950/70 text-sky-300"}`}>{book}</span>''',
   r'''                        <span className={`rounded px-1.5 py-0.5 font-mono text-xs font-bold ${book === "FLASH" ? "bg-fuchsia-950/70 text-fuchsia-300" : book === "A" ? "bg-violet-950/70 text-violet-300" : book === "C" ? "bg-amber-950/70 text-amber-300" : book === "D" ? "bg-emerald-950/70 text-emerald-300" : "bg-sky-950/70 text-sky-300"}`}>{book}</span>'''),
]

OPM_PAIRS = [
  (r'''export interface OpenPositionItem {
  id?: string;
  book?: string;''',
   r'''export interface OpenPositionItem {
  id?: string;
  book?: string;
  /** nhom vi the — FLASH | A | B | C | D (tag hien o dau moi the) */
  group?: string;'''),
  (r'''                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-white">{pos.symbol}</span>''',
   r'''                    <div className="flex items-center gap-2">
                      {pos.group && <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${pos.group === "FLASH" ? "border-amber-400/40 bg-amber-400/15 text-amber-300" : "border-sky-400/30 bg-sky-400/10 text-sky-300"}`}>{pos.group}</span>}
                      <span className="font-mono text-sm font-bold text-white">{pos.symbol}</span>'''),
  (r'''                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-white">
                        {pos.symbol}
                      </span>''',
   r'''                    <div className="flex items-center gap-2">
                      {pos.group && <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${pos.group === "FLASH" ? "border-amber-400/40 bg-amber-400/15 text-amber-300" : "border-sky-400/30 bg-sky-400/10 text-sky-300"}`}>{pos.group}</span>}
                      <span className="font-mono text-sm font-bold text-white">
                        {pos.symbol}
                      </span>'''),
]

def main():
    edit(AP, AP_PAIRS, 'groupTag', 'auto-panel: group tag + tach flash khoi tong')
    edit(APP, APP_PAIRS, 'bg-fuchsia-950/70', 'positions summary + badge FLASH')
    edit(OPM, OPM_PAIRS, 'group?: string', 'modal: badge nhom dau moi card')
    rewrite(FL, NEW_FLASH, 'FLASH_MINSCORE', 'flashEngine: prob>0.80 & score>60')
    print('  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott')

if __name__ == "__main__":
    main()
