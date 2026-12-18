// ─── FLASH engine — lab song song, KHONG dong ma engine chinh ───────────────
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
// KHONG officer, KHONG wyckoff/whale/memory gate. KHONG kill-switch (da xoa).
// Giu: cooldown 60m sau lenh thua cung symbol|tf, hardGate vi-trong
// (fee inversion + liq vs SL).
// ─── CAPITAL: stake from FLASH wallet (getWallet("flash") = flash-settled - locked) ──
// Mac dinh 1% flash wallet 100K = 1000 USDT/lenh, max 3 lenh mo (FLASH_MAX_OPEN).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "./db";
import { closeTradeDirect } from "./engine";
import { venueListed } from "./venue-universe";
import { clampLev, clampStake, feeRoi, pval, RR_TP_RATIO, SL_ROI_MAX } from "./params";
import { hardLev, hardRiskVeto } from "./hard-limits";
import { getWallet } from "./staking";
import { loadScanState } from "./scan-state";
import type { ScanRow } from "./autotrade";
import { getMarkPrice } from "./mark-price";
import { engineSnapshot, dynLeverage } from "./engine";
import { levNormScale, levAdjSlTp } from "./autotrade";
import { dynLevelsAtEntry } from "./indicators";
import { fetchKlinesDirect } from "./klines-direct";
import { dataFile } from "./data-dir";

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
const METHOD = "flash";
// FLASH-TTL — exit gate 4 (time-stop): lenh 1m-scalp khong duoc om qua TTL phut.
// 0 = tat. Cap so close moi watch tick de tran luot khi co nhung lenh kiet quy.
const TTL_MIN = Number(process.env.FLASH_TTL_MIN ?? 30);
const TTL_MS = TTL_MIN > 0 ? TTL_MIN * 60_000 : 0;
const TTL_MAX_PER_TICK = Number(process.env.FLASH_TTL_MAX_TICK || 5);
// --- FLASH AUTODEV - tu tinh chinh slPct/tpPct/lev theo lich su close ---
// Khong LLM, khong sua code: moi FLASH_TUNE_INTERVAL_MIN phut (mac dinh 120)
// va it nhat FLASH_TUNE_MIN_NEW lenh close moi (mac dinh 10), doc cac lenh
// flash closed keo tu lan tune truoc, R = pnlPct/(slPct*lev):
//   winR < 1.3R & WR < 50%  -> tp nho x0.85 (TP gan hon, de cham hon)
//   lossR < -1.4R           -> SL rong x1.15 + lev giam x0.85 (fee/gap)
//   PF >= 1.3 & WR >= 55% & winR >= 1.5R -> tp rong x1.1 (winner chay)
// He so ghi ~/.elliott-flash-tune.json; flashScan ap truoc hardGate:
//   sl chi RONG [1.0..1.6], tp hai chieu [0.6..1.6], lev chi GIAM [0.6..1.0].
// Tat: FLASH_TUNE=0. Xoa file tune = reset ve 1/1/1.
const TUNE_ON = process.env.FLASH_TUNE !== "0";
const TUNE_FILE = process.env.FLASH_TUNE_FILE || path.join(os.homedir(), ".elliott-flash-tune.json");
const TUNE_MIN_NEW = Number(process.env.FLASH_TUNE_MIN_NEW || 10);
const TUNE_INTERVAL_MS = Number(process.env.FLASH_TUNE_INTERVAL_MIN || 120) * 60_000;
type Tune = { sl: number; tp: number; lev: number };
type TuneFile = Tune & { ts: number; lastTs: number; n: number; wr: number; winR: number; lossR: number; pf: number };
const tuneClamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
function readTune(): Tune {
  if (!TUNE_ON) return { sl: 1, tp: 1, lev: 1 };
  try {
    const f = JSON.parse(fs.readFileSync(TUNE_FILE, "utf8")) as Partial<TuneFile>;
    return { sl: tuneClamp(Number(f.sl) || 1, 1, 1.6), tp: tuneClamp(Number(f.tp) || 1, 0.6, 1.6), lev: tuneClamp(Number(f.lev) || 1, 0.6, 1) };
  } catch { return { sl: 1, tp: 1, lev: 1 }; }
}
let tuning = false;
async function flashTune(): Promise<void> {
  if (!TUNE_ON || tuning) return;
  tuning = true;
  try {
    let prev: TuneFile = { ...readTune(), ts: 0, lastTs: 0, n: 0, wr: 0, winR: 0, lossR: 0, pf: 0 };
    try { prev = { ...prev, ...(JSON.parse(fs.readFileSync(TUNE_FILE, "utf8")) as Partial<TuneFile>) }; } catch { /* file moi */ }
    if (Date.now() - prev.ts < TUNE_INTERVAL_MS) return;
    const rows = await db.autoTrade.findMany({
      where: { methodId: METHOD, status: "closed", exitTime: { gt: new Date(prev.lastTs || 0) } },
      select: { pnlPct: true, slPct: true, leverage: true, exitTime: true },
    });
    if (rows.length < TUNE_MIN_NEW) return;
    const R = (t: { pnlPct: number | null; slPct: number; leverage: number }): number => {
      const d = (Number(t.slPct) || 1) * (Number(t.leverage) || 1);
      return d > 0 ? (Number(t.pnlPct) || 0) / d : 0;
    };
    const wins = rows.filter((t) => (Number(t.pnlPct) || 0) > 0).map(R);
    const losses = rows.filter((t) => (Number(t.pnlPct) || 0) <= 0).map(R);
    const avg = (a: number[]): number => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
    const winR = avg(wins);
    const lossR = avg(losses);
    const wr = wins.length / rows.length;
    const gp = wins.reduce((s, x) => s + Math.max(0, x), 0);
    const gl = losses.reduce((s, x) => s + Math.abs(Math.min(0, x)), 0);
    const pf = gl > 0 ? gp / gl : gp > 0 ? 9.99 : 0;
    let { sl, tp, lev } = prev;
    const acts: string[] = [];
    if (winR > 0 && winR < 1.3 && wr < 0.5) {
      const o = tp; tp = tuneClamp(tp * 0.85, 0.6, 1.6);
      if (tp !== o) acts.push("tp " + o.toFixed(2) + "->" + tp.toFixed(2));
    }
    if (lossR < -1.4) {
      const o = sl; sl = tuneClamp(sl * 1.15, 1, 1.6);
      if (sl !== o) acts.push("sl " + o.toFixed(2) + "->" + sl.toFixed(2));
      const ol = lev; lev = tuneClamp(lev * 0.85, 0.6, 1);
      if (lev !== ol) acts.push("lev " + ol.toFixed(2) + "->" + lev.toFixed(2));
    }
    if (pf >= 1.3 && wr >= 0.55 && winR >= 1.5) {
      const o = tp; tp = tuneClamp(tp * 1.1, 0.6, 1.6);
      if (tp !== o) acts.push("tp " + o.toFixed(2) + "->" + tp.toFixed(2));
    }
    const lastTs = rows.reduce((m, t) => Math.max(m, t.exitTime ? +new Date(t.exitTime) : 0), prev.lastTs);
    const next: TuneFile = { ts: Date.now(), lastTs, n: rows.length, wr: Math.round(wr * 100), winR: Math.round(winR * 100) / 100, lossR: Math.round(lossR * 100) / 100, pf: Math.round(pf * 100) / 100, sl, tp, lev };
    fs.writeFileSync(TUNE_FILE, JSON.stringify(next));
    console.log("[flash-tune] n=" + rows.length + " wr=" + next.wr + "% winR=" + next.winR + "R lossR=" + next.lossR + "R pf=" + next.pf + (acts.length ? " -> " + acts.join(", ") : " -> giu nguyen"));
  } catch (e) {
    console.error("[flash-tune] error: " + (e instanceof Error ? e.message : e));
  } finally { tuning = false; }
}

type FlashState = { on: boolean; autoOff?: string | null; ts?: string };
export function flashState(): FlashState {
  // FLASH DEFAULT ON - state file thieu/hong -> ON (yeu cau "bat chap").
  // FLASH_DEFAULT_ON=0 neu muon quay lai mac dinh OFF.
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as FlashState; } catch { return { on: process.env.FLASH_DEFAULT_ON !== "0" }; }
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

// ─── ENTRY-WAIT queue — candidates wait for their proposed price ─────────────
// A candidate no longer opens at market: it enters a persisted wait queue at
// its proposed price (ScanRow.scanPrice) and opens only when lastPrice touches
// that level (LONG: price <= proposal, SHORT: price >= proposal). Entries not
// touched within FLASH_ENTRY_WAIT_MIN (default 15m) are dropped; the queue is
// capped at FLASH_WAIT_MAX (default 10) and survives restarts via dataFile.
type PendingEntry = { row: ScanRow; price: number; at: number };
const PENDING_FILE = process.env.FLASH_PENDING_FILE || dataFile("flash-pending.json");
const WAIT_MS = Number(process.env.FLASH_ENTRY_WAIT_MIN || 15) * 60_000;
const PENDING_MAX = Number(process.env.FLASH_WAIT_MAX || 10);
function loadPending(): PendingEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(PENDING_FILE, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return (raw as PendingEntry[]).filter((p) => p && p.row && typeof p.row.symbol === "string" && p.price > 0);
  } catch { return []; }
}
function savePending(list: PendingEntry[]): void {
  try {
    fs.mkdirSync(path.dirname(PENDING_FILE), { recursive: true });
    fs.writeFileSync(PENDING_FILE, JSON.stringify(list));
  } catch { /* read-only FS — queue stays in-memory for this boot */ }
}

// ─── open one flash trade at the fill price ───────────────────────────────
// Returns the created row, or null when cooldown / noise-block / hardGate
// rejects (the pending entry is dropped, not retried).
async function openFlash(cand: ScanRow, price: number, cool: Map<string, number>) {
  const lastLoss = cool.get(cand.symbol + "|" + cand.interval);
  if (lastLoss && Date.now() - lastLoss < COOLDOWN_MIN * 60_000) return null;
  const lv = engineSnapshot().live?.venue ?? null;
  if (lv && lv !== "binance" && !venueListed(lv, cand.symbol)) {
    console.log(`[universe] flash skip ${cand.symbol} ${cand.interval} — not listed on ${lv}`);
    return null;
  }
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
      return null;
    }
    slPct = finalSl;
    tpPct = finalTp;
  } catch { /* fail-open ve row levels + lev 10 */ }
  // FLASH AUTODEV - ap he so tune: sl chi rong, tp hai chieu, lev chi giam.
  // FLASH-PANEL: with FLASH_TP_MODE=panel + panel tpMode=manual, user-pinned
  // SL/TP from the panel are authority - skip tune rescale (hardGate still applies).
  const cfgNow = engineSnapshot().cfg as any;
  const panelManual = cfgNow?.tpMode === "manual" && pval<string>("FLASH_TP_MODE", "bookb") === "panel";
  if (!panelManual) {
    const tune = readTune();
    slPct = Math.max(0.3, slPct * tune.sl);
    tpPct = Math.max(slPct * 1.2, tpPct * tune.tp);
    lev = clampLev(lev * tune.lev);
  }
  // HARD-LIMITS — final leverage/stake can never exceed HARD_MAX_LEV / HARD_MAX_STAKE_PCT
  // (whatever floor, env FLASH_STAKE or tune factor was applied above).
  lev = hardLev(lev);
  const stake = clampStake(STAKE_PCT);
  const why = hardGate(slPct, tpPct, lev);
  if (why) { console.log("[flash] gate " + cand.symbol + " " + cand.interval + " " + cand.bias + ": " + why); return null; }
  const hardWhy = hardRiskVeto({ slPct, tpPct, leverage: lev, stakePct: stake }, feeRoi(lev, 2), pval("SL_ROI_MAX", SL_ROI_MAX));
  if (hardWhy.length) { console.log("[flash] HARD-LIMITS veto " + cand.symbol + " " + cand.interval + " " + cand.bias + ": " + hardWhy.join("; ")); return null; }
  const eq = await equity();
  const created = await db.autoTrade.create({ data: {
    id: "flash-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
    symbol: cand.symbol, interval: cand.interval, side: cand.bias,
    entryPrice: price, slPct, tpPct,
    leverage: lev, stakePct: stake, stakeAmt: (eq * stake) / 100,
    capitalBefore: eq, methodId: METHOD, status: "open",
  } as any });
  console.log("[flash] OPEN(xgb " + probToward(cand).toFixed(3) + ") " + cand.bias + " " + cand.symbol + " " + cand.interval + " @ " + price + " SL " + slPct + "% TP " + tpPct + "% x" + lev + " stake " + stake + "%");
  return created;
}

let scanning = false;
let lastEmptyLog = 0;
async function flashScan(): Promise<void> {
  if (scanning || !enabled()) return;
  scanning = true;
  try {
    await flashTune();
    const open = await db.autoTrade.findMany({ where: { methodId: METHOD, status: "open" } });
    const closed = await db.autoTrade.findMany({ where: { methodId: METHOD, status: "closed" } });
    // KILL-SWITCH DA XOA (yeu cau) - flash khong tu OFF theo expectancy nua.
    const cool = new Map<string, number>();
    for (const t of closed) {
      if ((t.pnlPct ?? 0) <= 0 && t.exitTime) cool.set(t.symbol + "|" + t.interval, +new Date(t.exitTime));
    }
    const st = loadScanState();
    const rows = st.scan && Date.now() - st.scan.at <= SCAN_TTL_MS ? st.scan.rows : [];

    // ENTRY-WAIT — process the wait queue first: a touch of the proposed price
    // opens (one fill per scan tick, oldest first); expired entries drop.
    const queue = loadPending();
    const still: PendingEntry[] = [];
    const filled: PendingEntry[] = [];
    for (const p of queue) {
      if (Date.now() - p.at > WAIT_MS) {
        console.log("[flash] wait timeout " + p.row.symbol + " " + p.row.interval + " — proposed " + p.price + " untouched " + Math.round(WAIT_MS / 60000) + "m — dropped");
        continue;
      }
      still.push(p);
    }
    for (const p of still) {
      if (open.length >= MAX_OPEN || filled.length > 0) break;
      if (open.some((t) => t.symbol === p.row.symbol && t.interval === p.row.interval)) { filled.push(p); continue; }
      const price = await lastPrice(p.row.symbol).catch(() => 0);
      if (!(price > 0)) continue;
      const touched = p.row.bias === "SHORT" ? price >= p.price : price <= p.price;
      if (!touched) continue;
      const made = await openFlash(p.row, price, cool);
      filled.push(p);
      if (made) open.push(made as any);
    }
    savePending(still.filter((p) => !filled.includes(p)));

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
      if (still.length >= PENDING_MAX) break;
      if (open.some((t) => t.symbol === cand.symbol && t.interval === cand.interval)) continue;
      if (still.some((p) => p.row.symbol === cand.symbol && p.row.interval === cand.interval)) continue;
      const lastLoss = cool.get(cand.symbol + "|" + cand.interval);
      if (lastLoss && Date.now() - lastLoss < COOLDOWN_MIN * 60_000) continue;
      const proposed = Number(cand.scanPrice) > 0 ? Number(cand.scanPrice) : await lastPrice(cand.symbol).catch(() => 0);
      if (!(proposed > 0)) continue;
      still.push({ row: cand, price: proposed, at: Date.now() });
      console.log("[flash] WAIT " + cand.bias + " " + cand.symbol + " " + cand.interval + " @ " + proposed + " (queue " + still.length + "/" + PENDING_MAX + ")");
    }
    savePending(still);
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
    let ttlClosed = 0;
    // FLASH-WATCH-ISOLATE — try/catch PER-TRADE: mot lenh loi (VD crash .p trong
    // close) chi bo qua lenh do, KHONG chet ca vong watch (truoc day mot exception
    // giua loop lam SL/TP/trail cua tat ca lenh con lai khong bao gio chay).
    for (const t of open) {
      try {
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
            continue;
          }
        }
        // FLASH-TTL — exit gate 4: giu qua TTL phut ma chua cham SL/TP/trail thi
        // dong theo thoi gian (thesis 1m da het hieu luc). Tat bang FLASH_TTL_MIN=0.
        if (TTL_MS > 0 && ttlClosed < TTL_MAX_PER_TICK) {
          const heldMs = Date.now() - +new Date(t.entryTime);
          if (heldMs > TTL_MS) {
            peak.delete(t.id);
            await closeTradeDirect(t.id, price, "ttl", price);
            ttlClosed++;
            console.log("[flash] TTL " + t.symbol + " " + t.interval + " held " + Math.round(heldMs / 60_000) + "m " + move.toFixed(2) + "%");
          }
        }
      } catch (te) {
        console.error("[flash] watch skip " + t.symbol + " " + t.id + ": " + (te instanceof Error ? te.message : te));
        continue;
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
  if (enabled()) console.log("[flash] booted ON(bookb) — floor " + MIN_PROB + ", score " + MIN_SCORE + ", TF " + (TFS.join("/") || "all") + ", lev+SL/TP bookB, stake " + STAKE_PCT + "% flash wallet, maxOpen " + MAX_OPEN + ", ttl " + (SCAN_TTL_MS / 60_000) + "p");
}
