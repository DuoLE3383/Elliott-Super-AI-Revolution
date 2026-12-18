// ─── engine-state — the engine's global state (persisted + volatile) ────────
// Extracted verbatim from engine.ts (pure refactor). The state itself lives on
// globalThis.__elliottEngine (one instance per process, survives hot-reload);
// this module owns its shape, defaults, load/persist (engine.json) and the
// per-trade accessors, plus applyAgentPreset (used by load + sync).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { dataFile } from "./data-dir";
import {
  AUTO_DEFAULTS,
  sanitizeTpMode,
  sanitizeRunTf,
  sanitizeFloors,
  type AutoConfig,
  type ScanRow,
} from "./autotrade";
import { type EngineSettings, type Ticker } from "./types";
import { DEFAULT_SETTINGS } from "./types";
import { setBooksFlags } from "./books-flags";
import { UNIVERSE, type UniverseRow } from "./universe";
import { loadScanState } from "./scan-state";
import { clampLev } from "./params";
import { type SlPending } from "./trade-mgmt";
import { AGENT_PRESETS, type AgentId } from "./agent-presets";

export interface EnginePersisted {
  cfg: AutoConfig;
  settings: EngineSettings;
  pairs: string[];
  leverage: number;
  syncedAt: number | null;
  /** next paper-trade cycle due at (epoch ms) */
  nextCycleAt: number;
  /** near-hit one-shot flags for the current position (legacy 1 slot - chi de doc file cu) */
  warned: { id: string; tp: boolean; sl: boolean };
  /** per-trade: warned[tradeId] = {tp, sl} - multi-position khong write de nhau */
  warnedById: Record<string, { tp: boolean; sl: boolean }>;
  /** per-trade: dca[tradeId] = {count, stake0, prices} */
  dcaById: Record<string, { count: number; stake0: number; prices: number[]; entryOrig?: number; slOrigPct?: number }>;
  /** DCA bookkeeping for the current position — tranche prices give the exact
   *  notional-weighted average entry; survives restarts via engine.json */
  dca: { id: string; count: number; stake0: number; prices: number[]; entryOrig?: number; slOrigPct?: number };
  /** TRAILING STOP — dinh/gay gia tot most seen since entry of vi the in progress open
   *  (LONG = dinh high most, SHORT = bottom low most; khoi tao = entryPrice).
   *  Song qua restart nho engine.json; change trade then reset (xem updateTrail).
   *  0.2.63: kem bo thong so trailing DA KHOA cho trade that — act/dist (de xuat
   *  tu dong tu ATR(cap×khung)×don bay when trailAuto, or so thu cong when
   *  tat/error du lieu), atrPct/lev is dau enter of phep de xuat, src write nguon
   *  ("atr" | "cfg"), auto = already thu de xuat cho trade this not yet (only thu 1 lan). */
  trail: { id: string; peak: number; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg"; auto: boolean };
  /** per-trade trail - multi-position khong write de peak nhau */
  trailById: Record<string, { peak: number; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg"; auto: boolean }>;
  llmLast: { symbol: string; interval: string; side: string; verdict: string; reason: string; ms: number; at: number } | null;
  /** 0.3.3 — SL confirm: lan do dau thay gia exceeded SL (doi nhip ke tiep xac nhan
   *  to wick mot nhip not quet sach stop); null = not has gi in progress cho */
  slPending: SlPending | null;
  /** per-trade SL-confirm - moi lenh cho confirm rieng */
  slPendingById: Record<string, SlPending>;
  /** 0.2.97 — co bat/tat tung book chien luoc (book B di theo cfg.on nhu old).
   *  Off = not open trade MOI; vi the in progress open still is exit binh thuong. */
  books: { a: boolean; c: boolean; d: boolean };
  /** 0.2.97 — LIVE mirror: true = moi trade giay open/close of book B is gui
   *  MARKET order that qua Binance (bang LiveBook). Chi bat bang liveStart
   *  (yeu cau key hop le + test OK + xac nhan tu UI); restart giu nguyen. */
  live: { on: boolean; confirmedAt: number | null; venue: string | null }; // VENUE-ROUTE — venue của mirror hiện hành
}

export interface EngineVolatile {
  scan: { rows: ScanRow[]; at: number } | null;
  universe: { rows: UniverseRow[]; at: number } | null;
  tickers: Record<string, Ticker>;
  tickersAt: number;
  lastCycleStatus: string;
  statusLog: { at: number; status: string; kind: "blocked" | "status" }[];
  lastGatePass: { symbol: string; interval: string; side: string; score: number; gate: string; gateName: string; at: number } | null;
  lastGateBlock: { symbol: string; interval: string; side: string; score: number; gate: string; gateName: string; reason: string; at: number } | null;
  lastCycleAt: number;
}

interface EngineGlobal {
  __elliottEngine?: {
    p: EnginePersisted;
    v: EngineVolatile;
    loaded: boolean;
  };
}

const g = globalThis as EngineGlobal;

/** ENGINE-P SAFE — doc engine state qua loadEngine() + fallback: khong bao gio
 *  tra undefined (crash "reading 'p'" lam chet vong flashWatch/close). */
function engP(): EnginePersisted {
  loadEngine();
  if (!g.__elliottEngine) g.__elliottEngine = { ...defaults(), loaded: true };
  return g.__elliottEngine.p;
}
/** per-trade warned: lay/tape entry theo tradeId - khong bao gio write de lenh khac */
export function warnedOf(id: string): { tp: boolean; sl: boolean } {
  const p = engP();
  if (!p.warnedById) p.warnedById = {};
  return (p.warnedById[id] ??= { tp: false, sl: false });
}
/** per-trade DCA: lay/tape entry theo tradeId */
export function dcaOf(id: string, stake0 = 0, entryPrice = 0, slOrigPct = 0): { count: number; stake0: number; prices: number[]; entryOrig?: number; slOrigPct?: number } {
  const p = engP();
  if (!p.dcaById) p.dcaById = {};
  return (p.dcaById[id] ??= { count: 0, stake0, prices: entryPrice > 0 ? [entryPrice] : [], entryOrig: entryPrice, slOrigPct });
}
/** lenh da dong -> xoa entry per-trade de map khong ro */
export function dropTradeState(id: string): void {
  const p = engP();
  if (p.warnedById) delete p.warnedById[id];
  if (p.dcaById) delete p.dcaById[id];
  if ((p as any).trailById) delete (p as any).trailById[id];
  if ((p as any).slPendingById) delete (p as any).slPendingById[id];
}
/** per-trade trail: lay/tape entry theo tradeId - migrate slot cu neu trung id */
export function trailOf(id: string, entryPrice = 0): { peak: number; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg"; auto: boolean } {
  const p = engP() as any;
  if (!p.trailById) p.trailById = {};
  if (!p.trailById[id]) {
    if (p.trail?.id === id) p.trailById[id] = { peak: p.trail.peak, act: p.trail.act, dist: p.trail.dist, atrPct: p.trail.atrPct, lev: p.trail.lev, src: p.trail.src, auto: p.trail.auto };
    else p.trailById[id] = { peak: entryPrice, act: 0, dist: 0, atrPct: 0, lev: 0, src: "cfg", auto: false };
  }
  return p.trailById[id];
}
export function slPendingGet(id: string): SlPending | null {
  const p = engP() as any;
  if (p.slPendingById?.[id]) return p.slPendingById[id];
  if (p.slPending?.id === id) { if (!p.slPendingById) p.slPendingById = {}; p.slPendingById[id] = p.slPending; return p.slPending; }
  return null;
}
export function slPendingSet(id: string, v: SlPending | null): void {
  const p = engP() as any;
  if (!p.slPendingById) p.slPendingById = {};
  if (v) p.slPendingById[id] = v; else delete p.slPendingById[id];
}
function defaults(): { p: EnginePersisted; v: EngineVolatile } {
  return {
    p: {
      cfg: { ...AUTO_DEFAULTS },
      settings: { ...DEFAULT_SETTINGS },
      pairs: [],
      leverage: 1,
      syncedAt: null,
      nextCycleAt: 0,
      warned: { id: "", tp: false, sl: false },
      warnedById: {},
      dca: { id: "", count: 0, stake0: 0, prices: [] },
      dcaById: {},
      trail: { id: "", peak: 0, act: 0, dist: 0, atrPct: 0, lev: 0, src: "cfg", auto: false },
      trailById: {},
      llmLast: null,
      slPending: null,
      slPendingById: {},
      books: { a: true, c: true, d: true },
      live: { on: false, confirmedAt: null, venue: null },
    },
    v: {
      scan: null,
      universe: null,
      tickers: {},
      tickersAt: 0,
      lastCycleStatus: "",
      statusLog: [],
      lastGatePass: null,
      lastGateBlock: null,
      lastCycleAt: 0,
    },
  };
}

export function loadEngine(): void {
  if (g.__elliottEngine?.loaded) {
    // global live sot qua hot-reload (module old tao before when has field new) —
    // bu not cac phan thieu to p.trail/p.dca/... not bao gio is undefined
    const p0 = g.__elliottEngine.p;
    if (!p0.trail) p0.trail = { id: "", peak: 0, act: 0, dist: 0, atrPct: 0, lev: 0, src: "cfg", auto: false };
    else {
      // ban 0.2.62 only has {id, peak} — bu not cac field de xuat 0.2.63
      p0.trail.act = typeof p0.trail.act === "number" ? p0.trail.act : 0;
      p0.trail.dist = typeof p0.trail.dist === "number" ? p0.trail.dist : 0;
      p0.trail.atrPct = typeof p0.trail.atrPct === "number" ? p0.trail.atrPct : 0;
      p0.trail.lev = typeof p0.trail.lev === "number" ? p0.trail.lev : 0;
      if (p0.trail.src !== "atr" && p0.trail.src !== "cfg") p0.trail.src = "cfg";
      p0.trail.auto = p0.trail.auto === true;
    }
    if (!p0.warned) p0.warned = { id: "", tp: false, sl: false };
    if (!p0.warnedById) p0.warnedById = {};
    if (p0.warned?.id && !p0.warnedById[p0.warned.id]) p0.warnedById[p0.warned.id] = { tp: p0.warned.tp, sl: p0.warned.sl };
    if (!p0.dca) p0.dca = { id: "", count: 0, stake0: 0, prices: [] };
    if (!p0.dcaById) p0.dcaById = {};
    if (p0.dca?.id && !p0.dcaById[p0.dca.id]) p0.dcaById[p0.dca.id] = { count: p0.dca.count, stake0: p0.dca.stake0, prices: [...p0.dca.prices], entryOrig: p0.dca.entryOrig ?? p0.dca.prices[0], slOrigPct: p0.dca.slOrigPct };
    if (!p0.books) p0.books = { a: true, c: true, d: true };
    if (!p0.live) p0.live = { on: false, confirmedAt: null, venue: null };
    if (!p0.slPending) p0.slPending = null;
    const v0 = g.__elliottEngine.v;
    if (!Array.isArray(v0.statusLog)) v0.statusLog = [];
    setBooksFlags(p0.books);
    return;
  }
  const d = defaults();
  g.__elliottEngine = { ...d, loaded: true };
  // last scan/universe snapshots from disk — a pm2 restart no longer blanks
  // the panel with "No scan data yet" until the next 5-min bucket re-scans
  Object.assign(g.__elliottEngine.v, loadScanState());
  try {
    const file = dataFile("engine.json");
    if (existsSync(file)) {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<EnginePersisted>;
      const p = g.__elliottEngine.p;
      if (raw.cfg) {
        p.cfg = { ...AUTO_DEFAULTS, ...raw.cfg };
        // AGENTS — Agent is nguon duy most, panel so old vo hieu
        p.cfg = applyAgentPreset(p.cfg);
        // 0.2.74: "atr" (ATR thuan) → "dyn" (pair × time × volume) — mot nguon
        // voi loadAutoConfig/syncEngine, engine.json old map thang
        p.cfg.tpMode = sanitizeTpMode(p.cfg.tpMode);
        // floors chung — kep + migration legacy 0.55/55 (thoi "no UI") in mot nguon
        Object.assign(p.cfg, sanitizeFloors(p.cfg.minAuc, p.cfg.minAcc, p.cfg.minScore));
        p.cfg = applyAgentPreset(p.cfg); // LOCK preset-last
        p.cfg.runTf = sanitizeRunTf(p.cfg.runTf);
      }
      if (raw.settings) p.settings = { ...DEFAULT_SETTINGS, ...raw.settings };
      if (Array.isArray(raw.pairs)) p.pairs = raw.pairs.filter((x) => typeof x === "string").slice(0, 200);
      const minPairsLoad = Number(process.env.UNIVERSE_MIN_PAIRS || 60);
      if (minPairsLoad > 0 && p.pairs.length < minPairsLoad) p.pairs = [...new Set([...p.pairs, ...UNIVERSE])];
      // RISK ENVELOPE (0.2.79) — tran don bay: kep TAI DOC should p.leverage luon
      // nam in tran bat ke engine.json/browser day gi up (0 = tat).
      if (typeof raw.leverage === "number" && raw.leverage >= 1) p.leverage = clampLev(raw.leverage);
      if (typeof raw.syncedAt === "number") p.syncedAt = raw.syncedAt;
      if (typeof raw.nextCycleAt === "number") p.nextCycleAt = raw.nextCycleAt;
      if (raw.warned && typeof raw.warned === "object") p.warned = raw.warned;
      if ((raw as any).warnedById && typeof (raw as any).warnedById === "object") p.warnedById = (raw as any).warnedById;
      if (p.warned?.id && !p.warnedById[p.warned.id]) p.warnedById[p.warned.id] = { tp: p.warned.tp, sl: p.warned.sl };
      if ((raw as any).dcaById && typeof (raw as any).dcaById === "object") p.dcaById = (raw as any).dcaById;
      if (raw.dca && typeof raw.dca === "object" && typeof raw.dca.id === "string") {
        p.dca = {
          id: raw.dca.id,
          count: typeof raw.dca.count === "number" ? Math.max(0, raw.dca.count) : 0,
          stake0: typeof raw.dca.stake0 === "number" && raw.dca.stake0 > 0 ? raw.dca.stake0 : 0,
          prices: Array.isArray(raw.dca.prices) ? raw.dca.prices.filter((x) => typeof x === "number" && x > 0) : [],
          entryOrig: typeof raw.dca.entryOrig === "number" && raw.dca.entryOrig > 0 ? raw.dca.entryOrig : undefined,
          slOrigPct: typeof raw.dca.slOrigPct === "number" && raw.dca.slOrigPct > 0 ? raw.dca.slOrigPct : undefined,
        };
        if (!p.dcaById[p.dca.id]) p.dcaById[p.dca.id] = { count: p.dca.count, stake0: p.dca.stake0, prices: [...p.dca.prices], entryOrig: p.dca.entryOrig ?? p.dca.prices[0], slOrigPct: p.dca.slOrigPct };
      }
      if (raw.llmLast) p.llmLast = raw.llmLast;
      // 0.3.3 — SL confirm state (live qua restart same engine.json)
      if (raw.slPending && typeof raw.slPending === "object" && typeof raw.slPending.id === "string") {
        p.slPending = { id: raw.slPending.id, since: Number(raw.slPending.since) || Date.now(), price: Number(raw.slPending.price) || 0 };
      }
      if (raw.books && typeof raw.books === "object") {
        p.books = { a: raw.books.a !== false, c: raw.books.c !== false, d: raw.books.d !== false };
        setBooksFlags(p.books);
      }
      if (raw.live && typeof raw.live === "object") {
        const rawLive = raw.live as { on?: unknown; confirmedAt?: unknown; venue?: unknown };
        p.live = { on: rawLive.on === true, confirmedAt: typeof rawLive.confirmedAt === "number" ? rawLive.confirmedAt : null, venue: typeof rawLive.venue === "string" ? rawLive.venue : null };
      }
      if ((raw as any).trailById && typeof (raw as any).trailById === "object") (p as any).trailById = (raw as any).trailById;
      if ((raw as any).slPendingById && typeof (raw as any).slPendingById === "object") (p as any).slPendingById = (raw as any).slPendingById;
      if (raw.trail && typeof raw.trail === "object" && typeof raw.trail.id === "string") {
        p.trail = {
          id: raw.trail.id,
          peak: typeof raw.trail.peak === "number" && raw.trail.peak > 0 ? raw.trail.peak : 0,
          act: typeof raw.trail.act === "number" && raw.trail.act > 0 ? raw.trail.act : 0,
          dist: typeof raw.trail.dist === "number" && raw.trail.dist > 0 ? raw.trail.dist : 0,
          atrPct: typeof raw.trail.atrPct === "number" && raw.trail.atrPct > 0 ? raw.trail.atrPct : 0,
          lev: typeof raw.trail.lev === "number" && raw.trail.lev > 0 ? raw.trail.lev : 0,
          src: raw.trail.src === "atr" ? "atr" : "cfg",
          auto: raw.trail.auto === true,
        };
      }
    }
  } catch {
    // corrupt state — start from defaults, the next sync rewrites it
  }
}

export function persistEngine(): void {
  try {
    const file = dataFile("engine.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(g.__elliottEngine!.p, null, 2) + "\n", "utf8");
  } catch {
    // unwritable DATA_DIR — engine config lives for this process only
  }
}

export const eng = (): { p: EnginePersisted; v: EngineVolatile } => {
  loadEngine();
  return g.__elliottEngine ?? (g.__elliottEngine = { ...defaults(), loaded: true });
};

// ─── AGENTS — nguon duy most: ./agent-presets (UI + engine + digest same so) ──
export function applyAgentPreset(cfg: any): any {
  const id = (cfg?.agent || "HERCULES") as AgentId;
  if (id === "OLYMPUS") return cfg; // OLYMPUS locked — not yet map, giu cfg current
  const pr = AGENT_PRESETS[id] || AGENT_PRESETS.HERCULES;
  // 0.6.152 — preset locks ONLY agent-identity fields (risk + gates + cooldown).
  // The trade-management knobs (runnerSharePct/runnerTpMult/runnerTrailLock/
  // slConfirmTicks) are applied client-side when the user SWITCHES agent
  // (auto-panel onCfgChange({agent, ...pr})) and must stay user-overridable
  // afterwards. Preset-last used to re-pin them on EVERY sync + boot, so
  // "Runner bank 70%" silently reverted to the preset 50% in the engine and
  // TP1 banked 50% (SOLUSDT 09/12) while the panel kept showing 70%.
  const identity = {
    riskPct: pr.riskPct,
    minAuc: pr.minAuc,
    minAcc: pr.minAcc,
    minScore: pr.minScore,
    cooldownMin: pr.cooldownMin,
  };
  // Giu runTf user enabled/tat — preset Agent not is write de TF
  return { ...cfg, ...identity, runTf: cfg?.runTf?.length ? cfg.runTf : [...pr.runTf] };
}
