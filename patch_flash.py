#!/usr/bin/env python3
import os, shutil, sys

BASE = os.path.expanduser("~/Elliot")
ENG = os.path.join(BASE, "src/lib/flashEngine.ts")
ROUTE = os.path.join(BASE, "src/app/api/flash/route.ts")
INST = os.path.join(BASE, "src/instrumentation.ts")

FLASH_TS = r'''// ─── FLASH engine — lab song song, KHONG dong ma engine chinh ──────────────
// methodId="flash" tren moi row AutoTrade. Mac dinh OFF: bat bang
//   curl -X POST localhost:3000/api/flash -H 'content-type: application/json' -d '{"on":true}'
// Signal EMA 9/21 cross + EMA50 filter (3m/15m) — KHONG dung XGB: data 05/12
// cho thay prob khong co slope o TF nhanh, nen day la ho chien luoc khac.
// Stake 1% (FLASH_STAKE), max 3 lenh mo, cooldown 60m sau lenh thua,
// kill-switch: rolling 20 lenh expectancy <= 0 -> tu OFF. Officer qua
// /api/llm/review fail-closed (loi/400/khong-go = veto).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "./db";
import { closeTradeDirect } from "./engine";
import { clampLev, clampStake } from "./params";

const STATE_FILE = process.env.FLASH_STATE_FILE || path.join(os.homedir(), ".elliott-flash-state.json");
const SYMBOLS = (process.env.FLASH_SYMBOLS || "ETHUSDT,BNBUSDT,SOLUSDT,XRPUSDT,DOGEUSDT,LTCUSDT,ATOMUSDT,TRXUSDT").split(",").map((s) => s.trim()).filter(Boolean);
const TFS = (process.env.FLASH_TFS || "3m,15m").split(",").map((s) => s.trim()).filter(Boolean);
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

function ema(vals: number[], period: number): number {
  if (vals.length < period) return NaN;
  const k = 2 / (period + 1);
  let e = vals.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < vals.length; i++) e = vals[i] * k + e * (1 - k);
  return e;
}
function atr14(c: { h: number; l: number; c: number }[]): number {
  const a = c.slice(-15);
  const trs = a.map((x, i) => (i === 0 ? x.h - x.l : Math.max(x.h - x.l, Math.abs(x.h - a[i - 1].c), Math.abs(x.l - a[i - 1].c))));
  return trs.reduce((s, v) => s + v, 0) / trs.length;
}
async function klines(symbol: string, tf: string, limit = 120) {
  const r = await fetch("https://fapi.binance.com/fapi/v1/klines?symbol=" + symbol + "&interval=" + tf + "&limit=" + limit);
  if (!r.ok) throw new Error("klines " + symbol + " " + tf + " HTTP " + r.status);
  return (await r.json() as any[]).map((k) => ({ o: +k[1], h: +k[2], l: +k[3], c: +k[4] }));
}
async function lastPrice(symbol: string): Promise<number> {
  const r = await fetch("https://fapi.binance.com/fapi/v1/ticker/price?symbol=" + symbol);
  if (!r.ok) throw new Error("price " + symbol + " HTTP " + r.status);
  return +(await r.json() as any).price;
}
type Sig = { side: "LONG" | "SHORT"; atr: number; close: number };
function signal(cs: { c: number }[]): Sig | null {
  if (cs.length < 60) return null;
  const closes = cs.map((c) => c.c);
  const e9 = ema(closes, 9), e21 = ema(closes, 21), e50 = ema(closes, 50);
  const p9 = ema(closes.slice(0, -1), 9), p21 = ema(closes.slice(0, -1), 21);
  if (![e9, e21, e50, p9, p21].every(isFinite)) return null;
  const a = atr14(cs as any);
  if (!(a > 0)) return null;
  if (p9 <= p21 && e9 > e21 && e21 > e50) return { side: "LONG", atr: a, close: closes[closes.length - 1] };
  if (p9 >= p21 && e9 < e21 && e21 < e50) return { side: "SHORT", atr: a, close: closes[closes.length - 1] };
  return null;
}
function hardGate(slPct: number, tpPct: number, lev: number, stake: number): string | null {
  if (tpPct * lev - 2 * FEE_PCT * lev <= 0) return "fee inversion";
  if (100 / lev / slPct < 2) return "liq " + (100 / lev / slPct).toFixed(2) + "x beyond SL";
  if (tpPct / slPct < 1.5) return "rr < 1.5";
  if (stake > 5) return "stake > 5 cap";
  return null;
}
async function officer(sig: Sig, c: { sym: string; tf: string; slPct: number; tpPct: number; lev: number; stake: number }): Promise<boolean> {
  if (process.env.FLASH_OFFICER === "0") return true;
  try {
    const r = await fetch("http://127.0.0.1:3000/api/llm/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ symbol: c.sym, interval: c.tf, side: sig.side, prob: null, score: null, slPct: c.slPct, tpPct: c.tpPct, leverage: c.lev, stakePct: c.stake }),
    });
    if (!r.ok) { console.log("[flash] officer " + c.sym + " " + c.tf + ": HTTP " + r.status + " -> fail-closed veto"); return false; }
    const v = await r.json() as any;
    if (v?.verdict !== "go") { console.log("[flash] officer " + c.sym + " " + c.tf + ": " + (v?.verdict ?? "?") + " -> veto"); return false; }
    return true;
  } catch (e) {
    console.log("[flash] officer error -> fail-closed veto: " + (e instanceof Error ? e.message : e));
    return false;
  }
}
async function equity(): Promise<number> {
  const cs = await db.capitalState.findMany({ orderBy: { updatedAt: "desc" }, take: 1 });
  return cs[0]?.equity ?? 1000;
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
    for (const tf of TFS) {
      for (const sym of SYMBOLS) {
        if (open.length >= MAX_OPEN) return;
        if (open.some((t) => t.symbol === sym && t.interval === tf)) continue;
        const lastLoss = cool.get(sym + "|" + tf);
        if (lastLoss && Date.now() - lastLoss < COOLDOWN_MIN * 60_000) continue;
        const cs = await klines(sym, tf, 120).catch(() => null);
        if (!cs) continue;
        const sig = signal(cs);
        if (!sig) continue;
        const slPct = Math.round(1.2 * (sig.atr / sig.close) * 100 * 100) / 100;
        const tpPct = Math.round(slPct * 2 * 100) / 100;
        const stake = clampStake(Math.min(STAKE_PCT, 5));
        const lev = clampLev(LEV);
        const why = hardGate(slPct, tpPct, lev, stake);
        if (why) { console.log("[flash] gate " + sym + " " + tf + " " + sig.side + ": " + why); continue; }
        if (!(await officer(sig, { sym, tf, slPct, tpPct, lev, stake }))) continue;
        const eq = await equity();
        const created = await db.autoTrade.create({ data: {
          id: "flash-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
          symbol: sym, interval: tf, side: sig.side,
          entryPrice: sig.close, slPct, tpPct,
          leverage: lev, stakePct: stake, stakeAmt: (eq * stake) / 100,
          capitalBefore: eq, methodId: METHOD, status: "open",
        } as any });
        open.push(created as any);
        console.log("[flash] OPEN " + sig.side + " " + sym + " " + tf + " @ " + sig.close + " SL " + slPct + "% TP " + tpPct + "% x" + lev + " stake " + stake + "%");
      }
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
  if (enabled()) console.log("[flash] booted ON — " + SYMBOLS.length + " symbols, tf " + TFS.join("/") + ", stake " + STAKE_PCT + "%, maxOpen " + MAX_OPEN);
}
'''

ROUTE_TS = r'''import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { flashBoot, flashState, setFlashState } from "@/lib/flashEngine";

export async function GET() {
  const st = flashState();
  const open = await db.autoTrade.findMany({ where: { methodId: "flash", status: "open" } });
  const recent = await db.autoTrade.findMany({ where: { methodId: "flash", status: "closed" }, orderBy: { exitTime: "desc" }, take: 20 });
  const exp = recent.length ? recent.reduce((s, t) => s + (t.pnlPct ?? 0), 0) / recent.length : null;
  return NextResponse.json({ ...st, open: open.length, openRows: open.map((t) => ({ symbol: t.symbol, interval: t.interval, side: t.side, pnlMove: t.exitPrice })), recentClosed: recent.length, recent20Expectancy: exp });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as any;
  const st = setFlashState(!!b.on);
  flashBoot();
  return NextResponse.json({ ok: true, ...st });
}
'''

def die(m): print("PATCH FAILED:", m); sys.exit(1)

for p, content, tag in [(ENG, FLASH_TS, "flashEngine"), (ROUTE, ROUTE_TS, "flashRoute")]:
    if os.path.exists(p):
        print("da ton tai, bo qua: " + os.path.relpath(p, BASE))
    else:
        open(p, "w", encoding="utf-8").write(content)
        print("+ tao moi: " + os.path.relpath(p, BASE))

src = open(INST, encoding="utf-8").read()
if "flashEngine" in src:
    print("instrumentation da dang ky flash, bo qua")
else:
    bak = INST + ".bak_flash"
    if not os.path.exists(bak): shutil.copy(INST, bak)
    add = '\n// FLASH engine (lab, methodId="flash") — additive, default OFF, bat qua POST /api/flash\nimport("./lib/flashEngine").then((m) => m.flashBoot()).catch(() => {});\n'
    open(INST, "w", encoding="utf-8").write(src.rstrip() + "\n" + add)
    print("+ dang ky vao instrumentation.ts (backup .bak_flash)")

print("\nTiep: npx tsc --noEmit && npm run build && pm2 restart elliott")
print("Bat:  curl -X POST http://localhost:3000/api/flash -H 'content-type: application/json' -d '{\"on\":true}'")
print("Xem:  curl -s http://localhost:3000/api/flash | python3 -m json.tool")
print("Tat:  curl -X POST http://localhost:3000/api/flash -H 'content-type: application/json' -d '{\"on\":false}'")
