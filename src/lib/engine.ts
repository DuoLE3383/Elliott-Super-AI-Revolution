import { trailRoiDecide } from "./trail-roi";
// ─── engine — the backend auto engine (scan · train · universe · broadcast ·
// cycle · digests · resolve) ──────────────────────────────────────────────────
// Everything heavy that used to live in the BROWSER (auto-panel metronomes,
// the XGB worker pool, the paper-trade cycle runner) now runs HERE, in the
// standalone Node process, 24/7 with no tab open:
//
//   • every 20s  — watcher: SL/TP/liquidation of the open paper position +
//                  one-shot "sat TP/SL" warnings (was the intra-cycle interval)
//   • every 60s  — main tick:
//       · hourly/daily Telegram digests (marker-guarded, cfg-gated)
//       · 5-min bucket → refresh scan if stale + TOP-coin broadcast
//       · 8h bucket   → universe re-rank + broadcast
//       · cycle due   → paper-trade cycle (manage open position / enter best)
//       · every 5 min → resolve pending suggestions against live prices
//
// Heavy combos (scan/train) run through XgbPoolNode — worker_threads, real
// parallelism on the VPS. Job lanes (engine-jobs) give the "many nguoi bam →
// bat cho" semantics: one lane per kind, FIFO, identical queued jobs coalesce.
//
// Config (cfg/settings/pairs/leverage) is SYNCED from the browser (localStorage
// stays the editing surface) via POST /api/engine {action:"sync"} and persisted
// to $DATA_DIR/engine.json — so a reboot resumes the exact same engine. Until
// the first sync the scheduler stays idle (a fresh deploy must not start
// scanning the whole universe uninvited).
//
// Never throws from ticks — a failed pass logs and waits for the next one.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { getScanSymbolsSync } from "./venue-whitelist"; // WHITELIST
import path from "path";
import { db } from "./db";
import { dataFile } from "./data-dir";
import { dqfTick, dqfEffectiveSync } from "./dqf";
import { syncVenueUniverse, venueListed } from "./venue-universe";
import {
  AUTO_DEFAULTS,
  bestTradeableAvoid,
  comboMemoryOf,
  comboMemoryReason,
  flipDecision,
  feeRoi,
  levAdjSlTp,
  levNormScale,
  liquidationHit,
  lvOfRunParams,
  nearHit,
  passesChaseGuard,
  rankRows,
  roiOf,
  rollingChampions,
  rowOf,
  scoreOf,
  sanitizeTpMode,
  slCooldownLeft,
  flipCooldownLeft,
  slTpHit,
  trailNextPeak,
  trailMovePct,
  trailRoiStopPrice,
  trailAutoLevels,
  withChampion,
  confluenceBlend,
  sanitizeRunTf,
  sanitizeFloors,
  type AutoConfig,
  type AutoTradeRow,
  type ChampRun,
  type ScanRow,
} from "./autotrade";
import { sessionOf, sessionOverlap, sessionStats, sessionAge, nextSessionOpen } from "./market";
import { getAllFromDB } from "./db-balance";
import { readAutoState, serialize } from "./autostate";
import { autopsyBackfill, autopsyClosedTrade, autopsyGate, computeRegime, recentAutopsyLessons, recentFlipLessons } from "./autopsy";
import { aliasFuturesSymbol, type EngineSettings, type Ticker } from "./types";
import { DEFAULT_SETTINGS } from "./types";
import { atrLevelsAtEntry, dynLevelsAtEntry } from "./indicators";
import { llmReview, LLM_VERDICT_TIMEOUT_MS, resolveLlmEndpoint, TF_MINUTES, type LlmVerdict } from "./llm";
import { methodIdOf, methodSnapshot } from "./method";
import { runAgentTick } from "./self-improve";
import { fetchKlinesDirect, fetchBoard24h } from "./klines-direct";
import { getLiveTail } from "./live-stream";
import { wyckoffLongGate, breadthPct } from "./wyckoff-gate";
import { liquidShortGate, liquidXorDecision } from "./liquid-gate";
import { startVulcanEngine } from "./vulcan-engine";
import { startWyckoffEngine, wyckoffEngineStatus } from "./wyckoff-engine";
import { startLiquidEngine } from "./liquid-engine";
import { getBooksFlags, setBooksFlags } from "./books-flags";
import { liveClose, liveOpen } from "./binance-live";
import { setOfficerMinScore } from "./llm";
import { binanceStatus, effectiveKeys, testBinanceKeys } from "./binance-keys";
import { resolveVenue, venueClose, venueOpen, type LiveVenue } from "./venue-live"; // VENUE-ROUTE
import { persistVenueTest, venueKeys } from "./exchanges/keys"; // VENUE-ROUTE
import { testExchangeKeys } from "./exchange-keys"; // VENUE-ROUTE
import { XgbPoolNode, xgbPoolAvailable, xgbPoolSize } from "./xgb-pool-node";
import { labCfgOf, maybeAutoLab } from "./strategy-lab";
import { evolveInfo, evolveRound, evolveSetEvent, evolveWatch, type EvolveBridge } from "./evolve";
import {
  UNIVERSE,
  UNIVERSE_INTERVAL,
  UNIVERSE_LOOKBACK_CANDLES,
  UNIVERSE_SCAN_MS,
  rankUniverse,
  scorePair,
  universeBroadcastText,
  universeFingerprint,
  type UniverseRow,
} from "./universe";
import { buildTopCoinsMessage, buildScanTop10Message, loadBcastState, saveBcastState } from "./scan-broadcast";
import { loadScanState, saveScanState } from "./scan-state";
import { effectiveChatId, effectiveToken, tgSendMessage } from "./telegram-store";
import { pushAutoDigests } from "./autodigest";
import { msgDca, msgLlmVeto, msgNear, msgOpen, msgTp1 } from "./tg-msgs";
import { bumpSettledWallet, getLockedMargin, getWalletSnapshot, readUnifiedSettled, isFlashMethod } from "./unified-balance";
// TACH FLASH — flash la vi lab rieng (flashEngine tu watch); book B khong manage/flip/DCA
// lenh flash, khong de flash chan entry, khong de flash dot cooldown/memory book B.
import { settle as settleToWallet, getWallet, stake as stakeFromWallet } from "./staking";
import { notifyClosed, tgMuted } from "./tg-alerts";
import { enqueueJob, jobViews } from "./engine-jobs";
import { directionalPnl, outcomeOf } from "./history";
import {
  AUTOPSY_BACKFILL_MS,
  AUTOPSY_ON,
  CHAMP_WINDOW,
  MEM_LOSE_STREAK,
  MEM_LOOKBACK,
  MEM_NET_FLOOR,
  NOISE_BAND,
  NEAR_FRAC,
  RR_TP_RATIO,
  RISK_TIER_MIN,
  RISK_TIER_SCORE,
  SCAN_DIGEST_EVERY_MS,
  SCAN_DIGEST_OFFSET_MS,
  SCAN_FRESH_MS,
  SCAN_TTL,
  TICKERS_TTL,
  TP_LIQ_SAFE,
  UNIVERSE_MIN_CANDLES,
  RISK_MAX_STAKE,
  SL_ROI_MAX,
  allowDcaAdd,
  clampLev,
  clampStake,
  pval,
  UNIVERSE_TOP,
} from "./params";
import { hydrateParams } from "./params-store";
import { HARD_MAX_LEV, hardLev, hardRiskVeto } from "./hard-limits";
import { type TradeLesson, type XgbResult } from "./xgb";
import {
  SL_DEEP_FRAC,
  TRAIL_KIND,
  combineClosePnl,
  movePct1x,
  runnerTp2,
  slConfirmStep,
  trailHit,
  trailRatchet,
  runnerTrailPct,
  runnerTrailFloor,
  tp1Plan,
  TRAIL_ROI_ARM,
  TRAIL_ROI_GIVEBACK,
  TRAIL_ROI_GIVEBACK_AFTER_TP1,
  type SlPending,
} from "./trade-mgmt";
import { AGENT_PRESETS, type AgentId } from "./agent-presets";
import { applyLongEntryPenalties, entryPriceDecision, leverageAtrPct, pendingSettleFloors, ScanGateSkip, slParamForEntry } from "./entry-funnel";
import { createCycleCoordinator } from "./cycle-coordinator";
import { liquidationClampPnl } from "./liquidation";
import { holdEngineLease } from "./engine-lease";
import { getLastPrice, getMarkPrice } from "./mark-price";
import { lastReconcileView } from "./reconcile";

// ─── engine state (global + persisted) ───────────────────────────────────────

interface EnginePersisted {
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

interface EngineVolatile {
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
let scanPriceWatchAt = 0;
const attemptedScanPriceCombos = new Set<string>();

// M2 — in-flight guard cho duong close: same process, hai luong (watcher/cycle/
// setTimeout flip) not bao gio same enter phan settle of MOT trade. Cross-
// process block bang claim UPDATE WHERE status="open" ben below.
const closingInFlight = new Set<string>();

/** ENGINE-P SAFE — doc engine state qua loadEngine() + fallback: khong bao gio
 *  tra undefined (crash "reading 'p'" lam chet vong flashWatch/close). */
function engP(): EnginePersisted {
  loadEngine();
  if (!g.__elliottEngine) g.__elliottEngine = { ...defaults(), loaded: true };
  return g.__elliottEngine.p;
}
/** per-trade warned: lay/tape entry theo tradeId - khong bao gio write de lenh khac */
function warnedOf(id: string): { tp: boolean; sl: boolean } {
  const p = engP();
  if (!p.warnedById) p.warnedById = {};
  return (p.warnedById[id] ??= { tp: false, sl: false });
}
/** per-trade DCA: lay/tape entry theo tradeId */
function dcaOf(id: string, stake0 = 0, entryPrice = 0, slOrigPct = 0): { count: number; stake0: number; prices: number[]; entryOrig?: number; slOrigPct?: number } {
  const p = engP();
  if (!p.dcaById) p.dcaById = {};
  return (p.dcaById[id] ??= { count: 0, stake0, prices: entryPrice > 0 ? [entryPrice] : [], entryOrig: entryPrice, slOrigPct });
}
/** lenh da dong -> xoa entry per-trade de map khong ro */
function dropTradeState(id: string): void {
  const p = engP();
  if (p.warnedById) delete p.warnedById[id];
  if (p.dcaById) delete p.dcaById[id];
  if ((p as any).trailById) delete (p as any).trailById[id];
  if ((p as any).slPendingById) delete (p as any).slPendingById[id];
}
/** per-trade trail: lay/tape entry theo tradeId - migrate slot cu neu trung id */
function trailOf(id: string, entryPrice = 0): { peak: number; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg"; auto: boolean } {
  const p = engP() as any;
  if (!p.trailById) p.trailById = {};
  if (!p.trailById[id]) {
    if (p.trail?.id === id) p.trailById[id] = { peak: p.trail.peak, act: p.trail.act, dist: p.trail.dist, atrPct: p.trail.atrPct, lev: p.trail.lev, src: p.trail.src, auto: p.trail.auto };
    else p.trailById[id] = { peak: entryPrice, act: 0, dist: 0, atrPct: 0, lev: 0, src: "cfg", auto: false };
  }
  return p.trailById[id];
}
function slPendingGet(id: string): SlPending | null {
  const p = engP() as any;
  if (p.slPendingById?.[id]) return p.slPendingById[id];
  if (p.slPending?.id === id) { if (!p.slPendingById) p.slPendingById = {}; p.slPendingById[id] = p.slPending; return p.slPending; }
  return null;
}
function slPendingSet(id: string, v: SlPending | null): void {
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

function loadEngine(): void {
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

function persistEngine(): void {
  try {
    const file = dataFile("engine.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(g.__elliottEngine!.p, null, 2) + "\n", "utf8");
  } catch {
    // unwritable DATA_DIR — engine config lives for this process only
  }
}

const eng = (): { p: EnginePersisted; v: EngineVolatile } => {
  loadEngine();
  return g.__elliottEngine ?? (g.__elliottEngine = { ...defaults(), loaded: true });
};

const logTgOpen = (symbol: string, side: string, p: Promise<{ ok: boolean; deduped?: boolean; detail?: string }>) =>
  p.then((r) =>
    console.log(`[tg] OPEN ${symbol} ${side} → ${r.ok ? (r.deduped ? "DEDUPED" : "SENT") : "NOT SENT " + (r.detail ?? "")}`),
  ).catch((e) => console.log(`[tg] OPEN ${symbol} ${side} → THREW ${e instanceof Error ? e.message : e}`));
const tgReady = (): boolean => Boolean(effectiveToken().token && effectiveChatId().id);

// ─── tickers (whole futures board, aliased to watchlist names) ───────────────

async function getTickers(): Promise<Record<string, Ticker>> {
  const { p, v } = eng();
  // FAIL-CLOSED: cache qua han TTL*2 thi coi nhu khong co gia, khong tra gia ket 118.
  // Board bi ban (-1003) thi throw de caller tu choi mo/dong, khong dung gia cu.
  if (Date.now() - v.tickersAt < TICKERS_TTL && Object.keys(v.tickers).length > 0) return v.tickers;
  if (Date.now() - v.tickersAt > TICKERS_TTL * 2) v.tickers = {}; // xoa cache ket, bat buoc fetch moi hoac fail
  const board = await fetchBoard24h();
  const map: Record<string, Ticker> = {};
  const want = new Set<string>([...p.pairs, ...(p.cfg.broadcast ? UNIVERSE : [])]);
  for (const name of want) {
    const perp = aliasFuturesSymbol(name) ?? (/^[A-Z0-9]{5,20}$/.test(name) ? name : null);
    if (!perp) continue;
    const row = board.get(perp);
    if (row) {
      map[name] = { symbol: name, price: row.price, changePct: row.changePct, high: row.high, low: row.low, quoteVolume: row.quoteVolume };
      map[perp] = map[name]; // alias both ways — scan rows may carry either
    }
  }
  v.tickers = map;
  v.tickersAt = Date.now();
  return map;
}


// ─── MARK PRICE — use the fresh mark feed, never a cached board/candle price.
function assertTpValid(entry: number, tpPct: number): void {
  if (!(tpPct > 0) || Math.abs(entry * (1 + tpPct / 100) - entry) < 1e-9) throw new Error(`TP invalid: tpPct=${tpPct} entry=${entry} -> TP==entry, refuse to open`);
}

async function markPriceOf(symbol: string): Promise<number> {
  const startedAt = Date.now();
  const price = await getMarkPrice(aliasFuturesSymbol(symbol) ?? symbol);
  const elapsedMs = Date.now() - startedAt;
  if (price <= 0) {
    console.warn(`[engine] fresh mark unavailable for ${symbol}; candidate skipped after ${elapsedMs}ms`);
  } else if (elapsedMs >= 1000) {
    console.warn(`[engine] fresh mark lookup slow for ${symbol}: ${elapsedMs}ms`);
  }
  return price;
}

// EXIT PRICE — lastPrice (Binance Futures market fill).
// FIX entry-exit lastPrice 08/12: Entry = lastPriceOf. Exit = lastPriceOf.
// Trigger (TP/SL/liq) is checked on mark, fill is at lastPrice at close moment.
// Fallback to last closed candle close only if ticker fails.
// triggerLast: last price da chup tai tick lam dieu kien thoa (WS/ticker cache) —
// chi la FALLBACK; uu tien fetch fresh don-symbol (exitfresh) tai giay dong.
async function lastPriceOf(symbol: string): Promise<number> {
  const tickers = await getTickers();
  const alias = (() => { try { return aliasFuturesSymbol(symbol); } catch { return undefined; } })();
  const candidates = [symbol, alias, symbol.replace(/^(1000|10000|100000)/, ""), symbol.toUpperCase()].filter(Boolean) as string[];
  for (const c of candidates) {
    const tk = (tickers as any)[c];
    if (tk && tk.price > 0) return tk.price;
  }
  console.warn(`[engine] lastPriceOf: no ticker for ${symbol} candidates=${candidates.join(",")}`);
  return 0;
}

async function exitPriceOf(symbol: string, interval: string, triggerLast?: number): Promise<number> {
  // exitfresh: fill theo last THAT tai giay dong — fetch don-symbol bypass cache board 30s;
  // triggerLast / board cache chi con la fallback khi fetch fresh loi.
  try {
    const fresh = await getLastPrice(aliasFuturesSymbol(symbol) ?? symbol);
    if (fresh > 0) return fresh;
  } catch {}
  if (triggerLast && triggerLast > 0) return triggerLast;
  try {
    const last = await lastPriceOf(symbol);
    if (last > 0) return last;
  } catch {}
  return closePriceOf(symbol, interval); // fallback hiem when ticker fail
}

async function closePriceOf(symbol: string, interval: string): Promise<number> {
  try {
    const kl = await fetchKlinesDirect(symbol, interval, 3);
    if (kl.length === 0) return 0;
    let tfMin = 15;
    if (interval === "1m") tfMin = 1;
    if (interval === "5m") tfMin = 5;
    if (interval === "15m") tfMin = 15;
    if (interval === "30m") tfMin = 30;
    if (interval === "1h") tfMin = 60;
    if (interval === "4h") tfMin = 240;
    if (interval === "1d") tfMin = 1440;
    if (interval === "1w") tfMin = 10080;
    const last = kl.at(-1);
    if (!last) return 0;
    const lastIsClosed = last.t + tfMin * 60000 <= Date.now();
    const closed = lastIsClosed ? last : kl.at(-2);
    if (!closed) return last.c;
    return closed.c;
  } catch {
    return 0;
  }
}

// ─── DB helpers (mirror the /api/autotrade + /api/finetune routes) ───────────

async function runCount(symbol: string, interval: string): Promise<number> {
  try {
    return await db.finetuneRun.count({ where: { symbol, interval } });
  } catch {
    return 0;
  }
}

/** Persist one train result — Suggestion + FinetuneRun (kind auto train/finetune). */
async function persistTrainResult(
  sym: string,
  itv: string,
  res: XgbResult,
  entryPrice: number,
  lv: number,
): Promise<{ suggestionId: string | null; runId: string | null }> {
  const count = await runCount(sym, itv);
  const sug = await db.suggestion.create({
    data: {
      symbol: sym,
      interval: itv,
      bias: res.suggestion.bias,
      prob: res.suggestion.prob,
      confidence: res.suggestion.confidence,
      slPct: res.suggestion.slPct,
      tpPct: res.suggestion.tpPct,
      atrKey: res.suggestion.atrKey,
      atrPeriod: res.suggestion.atrPeriod,
      smaFilter: res.suggestion.smaFilter,
      smaPeriod: res.suggestion.smaPeriod,
      acc: res.acc,
      auc: res.auc,
      horizonBars: res.horizon,
      entryPrice,
    },
  });
  const run = await db.finetuneRun.create({
    data: {
      symbol: sym,
      interval: itv,
      kind: count > 0 ? "finetune" : "train",
      samples: res.samples,
      valSamples: res.valSamples,
      acc: res.acc,
      auc: res.auc,
      logloss: res.logloss,
      trees: res.trees,
      horizon: res.horizon,
      importance: JSON.stringify(res.importance ?? []),
      params: JSON.stringify({
        ...res.params,
        lv,
        marginAtr: Number(res.marginAtr.toFixed(2)),
        ...(res.platt ? { platt: { a: res.platt.a, b: res.platt.b, eceRaw: Number(res.platt.eceRaw.toFixed(2)), eceCal: Number(res.platt.eceCal.toFixed(2)) } } : {}),
        ...(res.reliability ? { reliability: res.reliability.map((r) => ({ ...r, avgP: Number(r.avgP.toFixed(2)), win: Number(r.win.toFixed(2)) })) } : {}),
        ...(res.lessons ? { lessons: res.lessons } : {}),
        ...(res.tuned ? { tuned: res.tuned } : {}),
      }),
    },
  });
  return { suggestionId: sug.id, runId: run.id };
}

/** Close the open paper position — same math as PATCH /api/autotrade close.
 *  After TP/SL, order is AUTOPSIED (both wins and losses)
 *  fire-and-forget: does not block cycle/watcher, errors only logged. Lesson stays in DB,
 *  reloaded on next review of same pair. exitKind "flip" = close because
 *  AUTO-FLIP (model dao chieu du tin cay — xem tryFlip). "trail" = trade is
 *  trailing/BE-stop dua ve (0.2.61 trailing · 0.3.3 runner-trail after TP1).
 *  0.3.3 — COMBINE CLOSE: trade already qua TP1 partial (p1Pct != null) then ROI tong
 *  = p1Share × p1Pct (phan banked tai TP1, SAU PHI rieng) + (1−p1Share) × phan
 *  con lai (SAU PHI round-trip rieng) — mot trade still mot dong book, chuoi von
 *  capitalBefore/After not pha vo. */
export async function closeTradeDirect(
  id: string,
  exitPrice: number,
  exitKind: "tp" | "sl" | "manual" | "flip" | "trail" | "ttl",
  triggerLast?: number,
): Promise<AutoTradeRow | null> {
  const row = await db.autoTrade.findUnique({ where: { id } });
  if (!row || row.status !== "open") return null;
  if (closingInFlight.has(id)) return null; // luong different in progress close trade this
  closingInFlight.add(id);
  try {
  // FIX entry-exit lastPrice 08/12: ENTRY + EXIT deu = lastPrice. triggerPrice = mark luc trigger, effExit = last luc fill.
  const triggerPrice = exitPrice;
  const exitLast = await exitPriceOf(row.symbol, row.interval, triggerLast).catch(() => 0); // name kept, value is now lastPrice
  // FIX entry-exit lastPrice: trail cung fill bang lastPrice that, khong fill bang stop/mark gia
  // FILL LIVE: trigger + slippage 0.02%, cap 0.15% — khong fill = lastPrice tran
  const _fill = fillLive({ side: row.side as "LONG" | "SHORT", kind: (exitKind === "tp" ? "TP" : exitKind === "trail" ? "TRAIL" : "SL") as "SL" | "TP" | "TRAIL", trigger: exitPrice, lastPrice: exitLast });
  const effExit = _fill.fill;
  if (_fill.slipped) console.log(`[engine] exit fill SLIPPED: trigger ${exitPrice} -> fill ${effExit} slip ${_fill.slippedPct.toFixed(3)}% (${row.symbol} ${row.interval} ${exitKind})`);
  else console.log(`[engine] exit fill: trigger ${exitPrice} -> fill ${effExit} slip ${_fill.slippedPct.toFixed(3)}% (${row.symbol} ${row.interval} ${exitKind})`);
  exitPrice = effExit;
  const movePct =
    row.side === "SHORT" ? ((row.entryPrice - exitPrice) / row.entryPrice) * 100 : ((exitPrice - row.entryPrice) / row.entryPrice) * 100;
  // ROI SAU PHI (0.2.77) — phi each ben compute above notional should muc an enter ROI
  // = FEE_PCT × lev each ben; trade chot tru correct round-trip 2 ben (entry already
  // tra luc open + exit tra ngay luc this). Thanh ly still −100 (margin already sach —
  // phi chang con gi to tru); phi also not keo ROI down below bottom −100.
  let remPnl = Math.round((movePct * row.leverage - feeRoi(row.leverage)) * 100) / 100;
  // C1 fix — liquidation clamp qua helper chung: movePct already danh dau chieu theo
  // vi the (duong = lai) should thanh ly is movePct <= -100/lev cho CA HAI phia.
  // Code old dao dau cho SHORT (adverse = -movePct) khien SHORT THANG du large
  // is book thanh lo -100% (mot trade win is nuot toan bo stake).
  const liqClamp = liquidationClampPnl(row.side === "SHORT" ? "SHORT" : "LONG", movePct, row.leverage);
  if (liqClamp !== null) remPnl = liqClamp;
  else if (remPnl < -100) remPnl = -100;
  // 0.3.3 — hop most phan already bank tai TP1 (p1Pct already after phi rieng) voi phan runner
  const pnlPct = combineClosePnl(row.p1Pct, row.p1Share, remPnl);
  const stakeAmt = (row as any).stakeAmt ?? 0;
  const stakePct = row.stakePct ?? 100;
  // M2 — CLAIM-FIRST: UPDATE ... WHERE status="open" CHAM TRUOC when settle.
  // Watcher + cycleTick + setTimeout flip has the same goi close mot trade: path
  // nao change is status (count=1) new is settle; path that nhan count=0 and
  // thoat — het risk settle hai lan cong PnL hai lam (H2/M2).
  // 0.6.x - RE-TAG (SL-confirm bounce): caller ghi "sl" nhung exit co lai — gia
  // cham stop roi rut lai truoc khi step.close kip dong (ETH 06/12: +0.81% ROI
  // tag SL; BNB +3.87% tuong tu). movePct sign-correct: duong = lai.
  // FIX 09/12 (CHZUSDT): re-tag CHI khi exit thuc su co LAI RONG (move × lev >
  // phi round-trip). Bounce ve dung entry (move ≈ 0, ROI = −feeRoi = −2% o
  // ×20) van la THUA PHI — giu tag "sl" trung thay vi "trail" lam nguoi doc
  // tuong bot chot loi nhuan cung gia. feeMovePct = % gia tuong duong phi RT.
  const feeMovePct = feeRoi(row.leverage) / Math.max(1, row.leverage);
  if (exitKind === "sl" && movePct > feeMovePct) {
    console.log(`[engine] exit re-tag ${row.symbol} ${row.interval} ${row.side}: sl-tagged but move +${movePct.toFixed(2)}% > fees ${feeMovePct.toFixed(2)}% (SL-confirm bounce, net+) -> trail`);
    exitKind = "trail";
  }
  const claim = await db.autoTrade.updateMany({
    where: { id, status: "open" },
    data: { status: "closed", exitPrice, exitTime: new Date(), pnlPct, exitKind, exitBasis: "last", exitTriggerPrice: triggerPrice, exitFillPrice: effExit },
  });
  if (claim.count === 0) return null; // already close o path different — KHONG settle lan nua
  // SINGLE LEDGER: close lay S tu row.stakeAmt. Settle after claim: if settle
  // fail then trade already closed that wallet short credit → log do + Telegram (thay ngay,
  // sua tay is) thay because nuot lo im lang (H4).
  try {
    const closeScope = isFlashMethod(row.methodId) ? "flash" : "main";
    // FLASH SETTLE FIX - vi flash KHONG qua settleOpen khi mo (flashEngine tao row
    // truc tiep; stake chi bi "locked" qua sumOpenStakeAmt), nen khi dong CHI cong
    // pnl. Cong S+pnl cho flash = hoan stake 2 lan -> flash-settled phinh Σ stake.
    if (closeScope === "flash") await bumpSettledWallet((stakeAmt * pnlPct) / 100, "flash");
    else await settleToWallet(stakeAmt, pnlPct, closeScope); // settleClose -> B (main: co settleOpen khi mo)
  } catch (se) {
    console.error(`[engine] SETTLE FAIL after close ${row.symbol} ${row.side} id=${id} S=${stakeAmt} pnl=${pnlPct}% — wallet short ${stakeAmt + (stakeAmt * pnlPct) / 100} USDT: ${se instanceof Error ? se.message : se}`);
    if (tgReady()) void tgSendMessage(`⚠️ <b>SETTLE FAIL</b> ${row.symbol} ${row.side} (${exitKind}) — trade closed but wallet not credited ${stakeAmt + (stakeAmt * pnlPct) / 100} USDT. Manual repair needed.`, "HTML").catch(() => {});
  }
  const updated = await db.autoTrade.findUnique({ where: { id } });
  if (!updated) return null; // row is xoa between chung (housekeeping) — state don o finally
  const dcaSnapshot = dcaOf(id, updated.stakePct ?? 100, updated.entryPrice, updated.slPct);
  const autopsyContext = {
    entryOrig: dcaSnapshot.entryOrig ?? dcaSnapshot.prices[0] ?? updated.entryPrice,
    entryAvg: updated.entryPrice,
    dcaCount: dcaSnapshot.count,
    dcaPrices: [...dcaSnapshot.prices],
    slOrigPct: dcaSnapshot.slOrigPct ?? updated.slPct,
    slAfterDcaPct: updated.slPct,
    slExceeded: Boolean(slPendingGet(id)),
  };
  // trailing state of trade vua close het gia tri — don ngay to snapshot not
  // hien thi dinh old (new order has id different then updateTrail also tu reset)
  // trail/slPending per-trade cua lenh vua dong - dropTradeState ben duoi xoa
  // per-trade warned/dca cua lenh vua dong het gia tri - xoa de map khong ro
  // (chi goi SAU when DB da closed - dong fail thi state giu lai de nhip after dong tiep)
  // FLASH-CLOSE-ISOLATE — tail nay chay SAU khi claim close thanh cong: bat ky
  // loi o day (state map/persist) CHI log, khong nem ra ngoai lam caller
  // (flashWatch/cycleTick) dung ca vong va bo qua cac lenh con lai.
  try {
    dropTradeState(id);
    persistEngine();
  } catch (ce) {
    console.error(`[engine] post-close cleanup fail ${row.symbol} ${row.interval} id=${id}: ${ce instanceof Error ? ce.message : ce}`);
  }
  // TACH FLASH - flash ko can autopsy/bao cao (GUI LLM + tin TG per-trade).
  if (pval("AUTOPSY_ON", AUTOPSY_ON) && !isFlashMethod(updated.methodId)) {
    const { p } = eng();
    void (() => { const ep = resolveLlmEndpoint({ url: p.cfg.llmUrl, model: p.cfg.llmModel }); void autopsyClosedTrade({ ...updated, ...autopsyContext }, { url: ep.url, model: ep.model }); })();
  }
  // LIVE MIRROR (0.2.97) — trade giay close → MARKET reduceOnly nguoc chieu above
  // san. Fire-and-forget, error only log: live not bao gio giet dry-run.
  try {
    mirrorLiveClose(updated.symbol, updated.side === "SHORT" ? "SHORT" : "LONG", id, exitKind);
  } catch (me) {
    console.error(`[engine] live mirror close dispatch fail id=${id}: ${me instanceof Error ? me.message : me}`);
  }
  return serialize(updated);
  } finally {
    closingInFlight.delete(id);
  }
}

// ─── LIVE MIRROR (0.2.97) — book giay quyet dinh, san that khop theo ───────────
// Hai score goi duy most: liveOpen (each db.autoTrade.create: cycleTick +
// tryFlip) and liveClose (closeTradeDirect — moi duong close deu qua here: tp/sl/
// manual/flip/trail). Dry-run luon chay; live only is lop mirror write bang
// LiveBook. liveStart/liveStop is api cong khai of /api/engine.

function mirrorLiveOpen(symbol: string, side: "LONG" | "SHORT", tradeId: string, leverage: number, stakePct: number): void {
  const { p } = eng();
  if (!p.live.on) return;
  const venue: LiveVenue = resolveVenue(p.live.venue) ?? "binance"; // VENUE-ROUTE — mirror đi theo venue đã chọn lúc bật LIVE
  void venueOpen(venue, symbol, side, tradeId, leverage, stakePct, `mirror ${new Date().toISOString()}`).then((r) => {
    if (!r.ok) console.log(`[engine] live mirror OPEN was not executed — ${r.note}`);
  });
}

function mirrorLiveClose(symbol: string, side: "LONG" | "SHORT", tradeId: string, exitKind: string): void {
  const { p } = eng();
  if (!p.live.on) return;
  const venue: LiveVenue = resolveVenue(p.live.venue) ?? "binance"; // VENUE-ROUTE — đóng trên cùng venue đã mở (match theo venue trong LiveBook)
  void venueClose(venue, symbol, side, tradeId, exitKind).then((r) => {
    if (!r.ok) console.log(`[engine] live mirror CLOSE was not executed — ${r.note}`);
  });
}

/** VENUE-UNIVERSE — gate for the live venue: Binance universe is native;
 * on bybit/okx/mexc only pairs the venue actually lists may tick/open. */
function liveVenueAllows(symbol: string): boolean {
  const venue = eng().p.live.venue;
  if (!venue || venue === "binance") return true;
  return venueListed(venue, symbol);
}

/** On LIVE — VENUE-ROUTE: binance yêu cầu key Binance hợp lệ (đã test OK);
 *  bybit/okx/mexc yêu cầu key của venue đó (Exchange Connect) đã test OK. */
export async function engineLiveStart(venueRaw?: unknown): Promise<{ ok: boolean; note: string }> {
  const { p } = eng();
  const venue: LiveVenue = resolveVenue(venueRaw) ?? "binance";
  if (venue === "binance") {
    if (!effectiveKeys()) return { ok: false, note: "Binance API key is not configured. Save a key in Binance API settings first." };
    const t = await testBinanceKeys();
    if (!t.ok) return { ok: false, note: `API key is not ready: ${t.note}` };
    if (t.canTrade === false) return { ok: false, note: "The API key does not have trading permission (canTrade=false)." };
    p.live = { on: true, confirmedAt: Date.now(), venue: "binance" };
    persistEngine();
    console.warn(`[engine] LIVE MODE ENABLED — Book B paper orders will be mirrored as real Binance market orders (balance ${t.totalWalletBalance ?? "?"} USDT)`);
    return { ok: true, note: `LIVE enabled — balance ${t.totalWalletBalance ?? "?"} USDT · all Book B paper orders will execute as real orders` };
  }
  const k = venueKeys(venue);
  if (!k) return { ok: false, note: `${venue} API key is not configured. Save a key in Exchange Connect first.` };
  const t = await testExchangeKeys(venue);
  persistVenueTest(venue, { at: new Date().toISOString(), ok: t.ok, note: t.note });
  if (!t.ok) return { ok: false, note: `${venue} API key is not ready: ${t.note}` };
  p.live = { on: true, confirmedAt: Date.now(), venue };
  persistEngine();
  void syncVenueUniverse(venue).catch(() => undefined);
  console.warn(`[engine] LIVE MODE ENABLED (${venue}) — Book B paper orders will be mirrored as real ${venue} market orders`);
  return { ok: true, note: `LIVE enabled on ${venue} — ${t.note}` };
}

/** Off LIVE — not dao trade in progress open above san (mirror only bam dry-run). */
export function engineLiveStop(): { ok: boolean; note: string } {
  const { p } = eng();
  p.live = { on: false, confirmedAt: p.live.confirmedAt, venue: null };
  persistEngine();
  console.warn("[engine] LIVE MODE OFF - mirror stopped; open live positions (if any) must be closed manually or matched by next dry-run");
  return { ok: true, note: "LIVE disabled — dry-run continues normally." };
}

// ─── Signal totals — dem TICH LUY tin hieu server already quet thay ──────────────
// Moi luot quet (scanCore), combo nao model bat huong LONG/SHORT (= NEUTRAL)
// is cong 1. KPI "Signals this window" above trang chinh compute so in KHUNG
// klines trinh duyet (signalsFrom) — so this is TONG suot doi server, live qua
// pm2 restart nho bang SignalTotal. Cache module-scope because engineSnapshot is
// ham dong bo; refresh luc boot + after each lan bump.
let signalTotals: Record<string, number> = {};

async function refreshSignalTotals(): Promise<void> {
  try {
    const rows = await db.signalTotal.findMany();
    signalTotals = Object.fromEntries(rows.map((r) => [`${r.symbol}|${r.interval}`, r.total]));
  } catch {
    // DB chop/not san sang — giu cache old, lan quet ke will an lai
  }
}
void refreshSignalTotals(); // boot — fire-and-forget, not block import

async function bumpSignalTotals(rows: ScanRow[]): Promise<void> {
  const dirs = rows.filter((r) => r.bias !== "NEUTRAL");
  if (dirs.length === 0) return;
  try {
    for (const r of dirs) {
      await db.signalTotal.upsert({
        where: { symbol_interval: { symbol: r.symbol, interval: r.interval } },
        create: { symbol: r.symbol, interval: r.interval, total: 1 },
        update: { total: { increment: 1 } },
      });
    }
    await refreshSignalTotals();
  } catch {
    // dem is best-effort — not is anh huong luong quet
  }
}

// ─── scan / train / universe cores (run inside job lanes) ────────────────────

/**
 * Load closed dry-run trades as per-combo TradeLesson lists (newest-first,
 * capped per combo). Shared by scanCore AND trainCore — 0.2.86: before gio only
 * nut Train new loaded bai hoc trade that, con model of vong QUET 5 phut (noi
 * quyet dinh entry) lai train thuan kline → "train/xgb not tac dung enter
 * trade ke tiep". Tu ban this MOI model quet deu hoc tu track record of chinh
 * no: trade win/loss is lap ×LESSON_WEIGHT in TRAIN split (val giu thuan
 * kline → AUC/ACC still so is voi champion — gate not phinh).
 */
async function loadTradeLessons(): Promise<Map<string, TradeLesson[]>> {
  const map = new Map<string, TradeLesson[]>();
  try {
    const closed = await db.autoTrade.findMany({
      where: { status: "closed" }, // lay ca NULL, loc force bang JS o duoi
      orderBy: { exitTime: "desc" },
      take: 500,
    });
    for (const t of closed) {
      if (!t.exitTime) continue;
      if ((t as any).methodId === "force") continue; // chi bo force, giu NULL
      if (isFlashMethod((t as any).methodId)) continue; // TACH FLASH - XGB lessons chi tu so chinh
      const key = `${t.symbol}|${t.interval}`;
      const lst = map.get(key) ?? [];
      if (lst.length < 40) {
        // MFE/MAE from autopsy (patch 4 wiring): autopsy.ev already computed MFE/MAE from real klines at close.
        // No re-fetch: parse autopsy JSON, fallback to no MFE/MAE -> tradeLessonsToSamples falls back to win/lose.
        let mfePct: number | undefined;
        let maePct: number | undefined;
        try {
          const a: any = typeof (t as any).autopsy === "string" ? JSON.parse((t as any).autopsy) : (t as any).autopsy;
          const ev = a?.ev ?? a;
          if (ev && Number.isFinite(Number(ev.mfePct))) mfePct = Number(ev.mfePct);
          if (ev && Number.isFinite(Number(ev.maePct))) maePct = Number(ev.maePct);
        } catch {}
        lst.push({
          t: new Date(t.entryTime).getTime(),
          side: t.side === "SHORT" ? "SHORT" : "LONG",
          pnl: t.pnlPct ?? 0,
          ...(mfePct !== undefined ? { mfePct } : {}),
          ...(maePct !== undefined ? { maePct } : {}),
        });
      }
      map.set(key, lst);
    }
    if (map.size > 0)
      console.log(
        `[engine] trade lessons — ${[...map.values()].reduce((a, x) => a + x.length, 0)} closed trades across ${map.size} combo(s)`,
      );
  } catch {
    // no trade history — trains run on klines only, as before
  }
  return map;
}


// TOP-UNIVERSE ONLY: scan/train chỉ quét TOP theo turnover whitelist, không quét hết p.pairs.
// opts.pairs lẻ (scan 1 pair tay) giữ nguyên, không cắt.
function topScanPairs(pairs: readonly string[], isExplicit: boolean): string[] {
  if (isExplicit && pairs.length <= 5) return [...pairs];
  const top = getScanSymbolsSync(UNIVERSE);
  const rank = new Map(top.map((s, i) => [s, i]));
  const ranked = [...pairs].sort((a, b) => (rank.get(a) ?? 9999) - (rank.get(b) ?? 9999));
  const TOP = 60; // = UNIVERSE_TOP trong params.ts
  const out = ranked.slice(0, TOP);
  if (out.length) console.log(`[engine] scan TOP ${out.length}/${pairs.length} pairs by whitelist turnover`);
  return out.length ? out : [...pairs].slice(0, TOP);
}

async function scanCore(
  report: (patch: { progress?: { done: number; total: number; current: string }; extra?: Record<string, unknown> }) => void,
  opts?: { pairs?: string[]; intervals?: string[] },
  triggerCycle = true,
): Promise<Record<string, unknown>> {
  const { p, v } = eng();
  const pairs = topScanPairs(opts?.pairs ?? p.pairs, !!opts?.pairs);
  const intervals = opts?.intervals ?? p.cfg.runTf;
  const pool = new XgbPoolNode();
  const combos = pairs.length * intervals.length;
  const collected: ScanRow[] = [];
  let done = 0;
  // 0.2.86 — model quet hoc tu book dry-run (best-effort: DB chop → train thuan kline)
  const tradeMap = await loadTradeLessons();
  report({ progress: { done: 0, total: combos, current: "" }, extra: { workers: pool.parallelism } });
  try {
    await pool.runQueue(
      pairs.flatMap((sym) =>
        intervals.map((itv) => ({
          sym,
          itv,
          difficulty: 0, // fair race — difficulty pinned 0
          trades: tradeMap.get(`${sym}|${itv}`),
        })),
      ),
      p.settings,
      {
        onComboStart: (sym, itv) => report({ progress: { done, total: combos, current: `${sym} ${itv}` } }),
        onComboDone: (sym, itv, res, scanPrice) => {
          collected.push(rowOf(res, sym, itv, scanPrice));
          done += 1;
          report({ progress: { done, total: combos, current: "" } });
        },
        onComboFail: () => {
          done += 1;
          report({ progress: { done, total: combos, current: "" } });
        },
      },
    );
  } finally {
    pool.destroy();
  }
  // confluence — cac model same symbol vote chung bang log-odds (autotrade.ts):
  // khung gio dong thuan → prob/score doi up, lech nhau → xa ve 0.5 → NEUTRAL
  const blended = confluenceBlend(collected);
  const nBlend = blended.filter((r, i) => r.prob !== collected[i].prob).length;
  if (nBlend > 0) console.log(`[engine] confluence — ${nBlend}/${blended.length} row merged multi-timeframe votes for same symbol`);
  const ranked = rankRows(blended);
  // champion map — 0.2.86 ROLLING champion: dinh AUC in N run GAN NHAT each
  // combo and CHI run difficulty 0 du tu cach (quet so quet — same thang do;
  // train tay difficulty high has dead-zone/horizon different han, not con nang
  // thanh ngang vinh vien lam combo is khoa suot doi). CHAMP_WINDOW = 0 →
  // legacy all-time. Mot query, compute in JS — not change schema.
  try {
    const runs = await db.finetuneRun.findMany({
      select: { symbol: true, interval: true, acc: true, auc: true, params: true },
      orderBy: { createdAt: "desc" },
      take: 4000,
    });
    const champRuns: ChampRun[] = runs.map((r) => ({
      symbol: r.symbol,
      interval: r.interval,
      acc: r.acc,
      auc: r.auc,
      lv: lvOfRunParams(r.params),
    }));
    const champ = rollingChampions(champRuns, pval("CHAMP_WINDOW", CHAMP_WINDOW));
    for (const row of ranked) {
      const c = champ.get(`${row.symbol}|${row.interval}`);
      if (c) Object.assign(row, withChampion(row, c.auc, c.acc));
    }
    console.log(`[engine] scan enriched — ${ranked.filter((r) => r.regressed).length}/${ranked.length} regressed vs champion (rolling ${pval("CHAMP_WINDOW", CHAMP_WINDOW)} lv0-runs)`);
  } catch {
    // no history yet → rows stay unflagged
  }
  v.scan = { rows: ranked, at: Date.now() };
  saveScanState({ scan: v.scan });
  if (triggerCycle && !opts && p.cfg.on && p.syncedAt) {
    void requestCycleTick().catch((e) =>
      console.error(`[engine] post-scan entry cycle failed: ${e instanceof Error ? e.message : e}`),
    );
  }
  // dem tich luy — nen, not block/not hong quet if DB chop
  void bumpSignalTotals(ranked);
  return { rows: ranked.length, workers: pool.parallelism };
}

async function trainCore(
  report: (patch: { progress?: { done: number; total: number; current: string }; extra?: Record<string, unknown> }) => void,
  opts: { mode: "all" } | { mode: "single"; sym: string; itv: string; persist: boolean },
): Promise<Record<string, unknown>> {
  const { p } = eng();
  const tfs = p.cfg.runTf; // only train cac khung in progress bat
  const trainPairs = opts.mode === "all" ? topScanPairs(p.pairs, false) : [opts.sym];
  const list =
    opts.mode === "all" ? trainPairs.flatMap((sym) => tfs.map((itv) => ({ sym, itv }))) : [{ sym: opts.sym, itv: opts.itv }];
  if (list.length === 0) return { saved: 0, total: 0 };

  const pool = new XgbPoolNode();
  const combos = list.length;
  let done = 0;
  let saved = 0;
  let failed = 0;
  let lastError: string | null = null;
  const ranked: { sym: string; itv: string; res: XgbResult }[] = [];
  let best: { symbol: string; interval: string; acc: number; auc: number; score: number } | null = null;
  let lastResult: Record<string, unknown> | null = null;
  const lessonTotals = { n: 0, wins: 0, agree: 0 };
  // pre-resolve every combo's difficulty from its persisted run count — the
  // worker needs it up-front (browser pool used to fetch it itself)
  const diffs = new Map<string, number>();
  for (const s of list) diffs.set(`${s.sym}|${s.itv}`, await runCount(s.sym, s.itv));
  // win/lose lessons — closed dry-run trades per combo (helper chung voi
  // scanCore tu 0.2.86 — same mot nguon bai hoc cho ca train lan quet)
  const tradeMap = await loadTradeLessons();
  report({ progress: { done: 0, total: combos, current: "" }, extra: { workers: pool.parallelism } });
  try {
    await pool.runQueue(
      list.map((s) => ({
        sym: s.sym,
        itv: s.itv,
        difficulty: diffs.get(`${s.sym}|${s.itv}`) ?? 0,
        trades: tradeMap.get(`${s.sym}|${s.itv}`),
      })),
      p.settings,
      {
        onComboStart: (sym, itv) => report({ progress: { done, total: combos, current: `${sym} ${itv}` } }),
        onComboProgress: (sym, itv, pr) => {
          // worker-side tree progress — the single-train dialog bar reads
          // extra.progress; multi-combo passes keep the done/total bar instead
          if (opts.mode === "single") report({ progress: { done, total: combos, current: `${sym} ${itv}` }, extra: { progress: pr } });
        },
        onComboDone: async (sym, itv, res, entryPrice) => {
          if (opts.mode === "single" && !opts.persist) {
            // silent auto-retrain (pair/interval switch) — compute only, the
            // suggestion history stays user-driven (same as the old client flow)
            lastResult = { res, entryPrice };
            done += 1;
            report({ progress: { done, total: combos, current: "" } });
            return;
          }
          try {
            const ids = await persistTrainResult(sym, itv, res, entryPrice, diffs.get(`${sym}|${itv}`) ?? 0);
            saved += 1;
            ranked.push({ sym, itv, res });
            if (res.lessons) {
              lessonTotals.n += res.lessons.n;
              lessonTotals.wins += res.lessons.wins;
              lessonTotals.agree += res.lessons.agree;
            }
            if (opts.mode === "single") lastResult = { res, entryPrice, ...ids };
          } catch {
            // persist failure → combo counts as done but not saved
            if (opts.mode === "single") lastResult = { res, entryPrice };
          }
          done += 1;
          report({ progress: { done, total: combos, current: "" } });
        },
        onComboFail: (sym, itv, error) => {
          // KHONG nuot error nua (03/11 — nut Train "dead im"): combo fail must
          // thay is o job extra + pm2 log, client read lastError to toast.
          failed += 1;
          lastError = `${sym} ${itv}: ${error}`;
          console.warn(`[engine] train fail — ${lastError}`);
          done += 1;
          report({ progress: { done, total: combos, current: "" }, extra: { failed, lastError } });
        },
      },
    );
  } finally {
    pool.destroy();
  }
  for (const r of ranked) {
    const sc = scoreOf(r.res);
    if (!best || sc > best.score) best = { symbol: r.sym, interval: r.itv, acc: r.res.acc, auc: r.res.auc, score: sc };
  }
  if (saved > 0) invalidateTrainSnapshot(); // panel train-history refreshes on the next poll
  // 0.2.36 — Strategy Lab TU chay after each luot train has luu: sinh + backtest
  // lai ung vien chien luoc (baseline cfg current + grid + bien the theo
  // feature gain of champion). maybeAutoLab tu throttle 12h/combo should pass
  // dinh ky not spam; chay NEN tuan tu, not block tra ket qua train.
  if (saved > 0) {
    void (async () => {
      for (const r of ranked) {
        await maybeAutoLab(r.sym, r.itv, labCfgOf(p.settings));
      }
      console.log(`[engine] background strategy lab completed for ${ranked.length} saved combo(s)`);
    })();
  }
  // channel summary for a full pass — same message the client trainer used to send
  if (opts.mode === "all" && saved > 0 && tgReady()) {
    try {
      const lines = [
        "🧠 <b>Complete Trainer</b>",
        `${p.pairs.length} pair × ${p.cfg.runTf.length} TF (${p.cfg.runTf.join(",")}) · saved <b>${saved}/${combos}</b> combos`,
        best
          ? `🏆 Best: <b>#${best.symbol}</b> ${best.interval} · ACC ${best.acc.toFixed(2)}% · AUC ${best.auc.toFixed(2)} · Score ${best.score.toFixed(2)}`
          : "",
        lessonTotals.n > 0
          ? `🎓 Lessons: <b>${lessonTotals.n}</b> samples (${lessonTotals.wins} win · ${lessonTotals.n - lessonTotals.wins} lose) — model agrees on direction ${lessonTotals.agree}/${lessonTotals.n}`
          : "",
        `⚙️ ${pool.parallelism} backend workers${xgbPoolAvailable() ? "" : " (sequential fallback)"}`,
      ].filter(Boolean);
      void tgSendMessage(lines.join("\n"), "HTML");
    } catch {
      // summary is best-effort
    }
  }
  return { saved, total: combos, failed, ...(lastError ? { lastError } : {}), best, ...(opts.mode === "single" && lastResult ? { result: lastResult } : {}) };
}

// ─── train history snapshot (GET /api/engine → train) ───────────────────────
// "luu train history and has the chon ban tot most" — the history IS the
// FinetuneRun table; the snapshot exposes total + latest runs and crowns the
// best run per combo (champion). Cached 60s — the panel polls every 3s and
// sqlite shouldn't aggregate the whole history per poll.

export interface TrainRunLite {
  symbol: string;
  interval: string;
  kind: string;
  acc: number;
  auc: number;
  at: number;
  /** this run is its combo's champion (best-ever AUC → ACC) */
  best: boolean;
}

export interface TrainSnapshot {
  at: number;
  total: number;
  latest: TrainRunLite[];
}

let trainCache: TrainSnapshot | null = null;

async function trainSnapshot(): Promise<TrainSnapshot> {
  if (trainCache && Date.now() - trainCache.at < 60_000) return trainCache;
  try {
    const [total, runs, hist] = await Promise.all([
      db.finetuneRun.count(),
      db.finetuneRun.findMany({ orderBy: { createdAt: "desc" }, take: 12 }),
      db.finetuneRun.findMany({
        select: { symbol: true, interval: true, acc: true, auc: true, params: true },
        orderBy: { createdAt: "desc" },
        take: 4000,
      }),
    ]);
    // same luat champion voi scanCore (0.2.86): rolling N run lv-0 — nhan
    // "best" above panel khop voi cai gate engine in progress dung, not lech nguon
    const champ = rollingChampions(
      hist.map((r) => ({ symbol: r.symbol, interval: r.interval, acc: r.acc, auc: r.auc, lv: lvOfRunParams(r.params) })),
      pval("CHAMP_WINDOW", CHAMP_WINDOW),
    );
    const latest: TrainRunLite[] = runs.map((r) => {
      const c = champ.get(`${r.symbol}|${r.interval}`);
      return {
        symbol: r.symbol,
        interval: r.interval,
        kind: r.kind,
        acc: r.acc,
        auc: r.auc,
        at: new Date(r.createdAt).getTime(),
        best: c != null && r.auc >= c.auc && r.acc >= c.acc,
      };
    });
    trainCache = { at: Date.now(), total, latest };
  } catch {
    // DB down — keep whatever cache exists (or the empty snapshot)
    if (!trainCache) trainCache = { at: 0, total: 0, latest: [] };
  }
  return trainCache;
}

function invalidateTrainSnapshot(): void {
  trainCache = null;
  void trainSnapshot();
}

// ─── broadcast verdict snapshot (GET /api/engine → bcast) ────────────────────
// "must dung chung thuat toan and chung 1 database tai backend chu!!" — bang
// BcastVerdict is nguon duy most: broadcast tick cham moi combo bang
// bcast-gate.gateRow() and upsert enter here; panel read snapshot this. Telegram
// only dang combo "pass" of CUNG bang that. Cached 60s nhu trainSnapshot.

export interface BcastVerdictLite {
  symbol: string;
  interval: string;
  side: string;
  score: number;
  auc: number;
  acc: number;
  verdict: string;
  reason: string;
  at: number;
}

export interface BcastSnapshot {
  at: number;
  pass: number;
  total: number;
  cooldown: number;
  rows: BcastVerdictLite[];
}

let bcastCache: BcastSnapshot | null = null;

async function bcastSnapshot(): Promise<BcastSnapshot> {
  if (bcastCache && Date.now() - bcastCache.at < 60_000) return bcastCache;
  try {
    const rows = await db.bcastVerdict.findMany({
      orderBy: [{ verdict: "asc" }, { score: "desc" }],
      take: 200,
    });
    const lite: BcastVerdictLite[] = rows.map((r) => ({
      symbol: r.symbol,
      interval: r.interval,
      side: r.side,
      score: r.score,
      auc: r.auc,
      acc: r.acc,
      verdict: r.verdict,
      reason: r.reason,
      at: new Date(r.at).getTime(),
    }));
    bcastCache = {
      at: Date.now(),
      pass: lite.filter((r) => r.verdict === "pass").length,
      total: lite.length,
      cooldown: lite.filter((r) => r.reason.includes("cooldown")).length,
      rows: lite,
    };
  } catch {
    // DB down — keep whatever cache exists (or the empty snapshot)
    if (!bcastCache) bcastCache = { at: 0, pass: 0, total: 0, cooldown: 0, rows: [] };
  }
  return bcastCache;
}

function invalidateBcastSnapshot(): void {
  bcastCache = null;
  void bcastSnapshot();
}

async function universeCore(
  report: (patch: { progress?: { done: number; total: number; current: string }; extra?: Record<string, unknown> }) => void,
): Promise<Record<string, unknown>> {
  const { p, v } = eng();
  // FIX progress: total phải bằng danh sách thực sự quét — venue-whitelist
  // topN < UNIVERSE.length thì thanh tiến trình cũ chạy tới X/Y sai (X đạt
  // tổng nhỏ hơn mà Y vẫn là UNIVERSE gốc → kẹt ~<100%).
  // TOP-UNIVERSE ONLY: getScanSymbolsSync đã cắt TOP theo s.topN (venue-whitelist.json, topN=100)
  // bằng turnover 24h. Coin đang open được evalExit ở vòng riêng, không cần nhét vào scan.
  const scanList: string[] = getScanSymbolsSync(UNIVERSE);
  report({ progress: { done: 0, total: scanList.length, current: "" } });
  const out: UniverseRow[] = [];
  let i = 0;
  for (const sym of scanList) {
    try {
      const k = await fetchKlinesDirect(sym, UNIVERSE_INTERVAL, UNIVERSE_LOOKBACK_CANDLES);
      if (k.length >= UNIVERSE_MIN_CANDLES) out.push(scorePair(sym, k));
    } catch {
      // mot pair error not can lan quet
    }
    i += 1;
    report({ progress: { done: i, total: scanList.length, current: sym } });
  }
  if (out.length === 0) return { top: 0 };
  const top = rankUniverse(out);
  // Previous ranking for Δ + anti-spam (identical top-N → skip Telegram)
  const prevRows = v.universe?.rows ?? [];
  const prevSyms = prevRows.slice(0, 10).map((r) => r.symbol.replace("USDT", ""));
  const prevFp = universeFingerprint(prevRows);
  const nextFp = universeFingerprint(top);
  const at = Date.now();
  v.universe = { rows: top, at };
  saveScanState({ universe: v.universe });
  // Universe Telegram: only when ranking changed OR first post after cold start
  if (tgReady() && p.cfg.broadcast) {
    try {
      if (prevFp && prevFp === nextFp) {
        console.log(`[engine] universe TG skipped — top-${nextFp.split("|").length} unchanged`);
      } else {
        await tgSendMessage(
          universeBroadcastText(top, { prevSyms, at }),
          "HTML",
        );
      }
    } catch (e) {
      console.error(`[engine] universe broadcast failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { top: top.length };
}

// ─── job lane submit helpers (used by /api/engine AND the scheduler) ─────────

export function submitScan(
  opts?: { pairs?: string[]; intervals?: string[] },
  triggerCycle = true,
): { promise: Promise<Record<string, unknown>>; coalesced: boolean } {
  const { p } = eng();
  const label = `scan:${(opts?.pairs ?? p.pairs).length}p${opts?.intervals ? `·${opts.intervals.join("+")}` : ""}`;
  const j = enqueueJob("scan", label, (report) => scanCore(report, opts, triggerCycle));
  return { promise: j.promise, coalesced: j.coalesced };
}

export function submitTrainAll(): { promise: Promise<Record<string, unknown>>; coalesced: boolean } {
  // ON_OFF_GATE_ENQUEUE_TRAIN
  const { p } = eng(); // TSCFIX-1333
  if (!p.cfg.on) return { promise: Promise.resolve({ skipped: "off" }), coalesced: false };
  const j = enqueueJob("train", "all", (report) => trainCore(report, { mode: "all" }));
  return { promise: j.promise, coalesced: j.coalesced };
}

export function submitTrainSingle(sym: string, itv: string, persist = true): { promise: Promise<Record<string, unknown>>; coalesced: boolean } {
  const j = enqueueJob("train", `single:${sym} ${itv}${persist ? "" : "·view"}`, (report) =>
    trainCore(report, { mode: "single", sym, itv, persist }),
  );
  return { promise: j.promise, coalesced: j.coalesced };
}

export function submitUniverse(): { promise: Promise<Record<string, unknown>>; coalesced: boolean } {
  const j = enqueueJob("universe", "8h", (report) => universeCore(report));
  return { promise: j.promise, coalesced: j.coalesced };
}

// ─── broadcast tick — phan quyet "TOP coin" 5 phut (KHONG con tu gui Telegram) ─
// 0.2.35: "tin nhan scan top 10 coin only thong bao 8 tieng 1 lan" — nhip gui
// Telegram of luong scan chuyen hoan toan sang scanDigestTick (8h/lan, tin
// QUET LENH · TOP 10). Tick 5 phut this giu nguyen NOI DUNG phan quyet: quet
// tuoi if gia, cham cong moi combo (kem coherence) and write bang BcastVerdict
// — panel web read each nhip, only rieng TIN Telegram is 8h/lan.

async function broadcastTick(): Promise<void> {
  const { p, v } = eng();
  if (!p.cfg.broadcast || !p.syncedAt) return; // only cham — not need Telegram-ready
  // fresh scan first — join the running scan lane instead of stacking a new one
  if (!v.scan || Date.now() - v.scan.at > SCAN_FRESH_MS) {
    try {
      await submitScan().promise;
    } catch {
      return; // scan failed — skip this broadcast, the next bucket retries
    }
  }
  // universe top-N — if watchlist ∩ top-N = ∅ then quet fast rieng top-N
  const uniSyms = (v.universe?.rows ?? []).map((r) => r.symbol);
  const uniSet = new Set(uniSyms);
  if (uniSyms.length > 0 && !(v.scan?.rows ?? []).some((r) => uniSet.has(r.symbol))) {
    try {
      await submitScan({ pairs: uniSyms.slice(0, 50), intervals: ["1h", "4h"] }).promise; // HARD TOP 50
    } catch {
      // quet fast hong — still chay gate above snapshot old, verdict will noi ro
    }
  }
  const rows = v.scan?.rows ?? [];
  if (rows.length === 0) return;
  const tickers = await getTickers().catch(() => ({}) as Record<string, Ticker>);
  const state = loadBcastState();
  let built: Awaited<ReturnType<typeof buildTopCoinsMessage>> | null = null;
  try {
    // MOT thuat toan gate — uniSet truyen thang enter gateRow, moi combo deu
    // is cham (ke ca outside universe) and phan quyet is write enter DB;
    // sp = same bo ba floors chung that entry/DCA in progress dung (cfg — panel chinh mot cho)
    built = await buildTopCoinsMessage(rows, tickers, state, uniSet, {
      score: p.cfg.minScore,
      auc: p.cfg.minAuc,
      acc: p.cfg.minAcc,
    });
  } catch (e) {
    console.error(`[engine] broadcast build failed: ${e instanceof Error ? e.message : e}`);
    return;
  }
  if (!built) return; // phong thu — catch already return, nhanh this only to TS thu hep kieu
  // verdicts → bang BcastVerdict (custom.db) — nguon chung panel + Telegram
  try {
    for (const vd of built.verdicts) {
      await db.bcastVerdict.upsert({
        where: { symbol_interval: { symbol: vd.symbol, interval: vd.interval } },
        create: {
          symbol: vd.symbol,
          interval: vd.interval,
          side: vd.side,
          score: vd.score,
          auc: vd.auc,
          acc: vd.acc,
          verdict: vd.verdict,
          reason: vd.reason,
        },
        update: {
          side: vd.side,
          score: vd.score,
          auc: vd.auc,
          acc: vd.acc,
          verdict: vd.verdict,
          reason: vd.reason,
          at: new Date(), // refresh moc thoi gian each lan cham gate — not then `at` mai giu lan dau write, loc "recent" will wrong
        },
      });
    }
    invalidateBcastSnapshot();
  } catch (e) {
    console.error(`[engine] verdict persist failed: ${e instanceof Error ? e.message : e}`);
  }
  // 0.2.35 — KHONG gui built.text nua: tin scan above Telegram only 8h/lan qua
  // scanDigestTick (below). state.n/seen/lastB also chuyen theo (⚡NEW + cooldown
  // dem theo lan GUI, not must lan cham).
}

// ─── scan digest tick — tin "QUET LENH" DEU DINH 8h/lan ──────────────────────
// "them tin nhan scan trade enter telegram … tin nhan scan top 10 coin only thong
// bao 8 tieng 1 lan". 0.2.45 — "score below score cai dat then khoi post cho do
// spam": only gui when CO combo reach cong (kem 1 dong thi truong); 0 combo reach →
// text null, im lang — verdict still write DB cho panel web before when check text.
// Lech pha +4h so voi bucket universe to hai tin dai not don mot luc.
async function scanDigestTick(): Promise<void> {
  const { p, v } = eng();
  if (!p.cfg.broadcast || !p.syncedAt || !tgReady()) return;
  // scan tuoi before — join lane in progress chay thay because chong them job new
  if (!v.scan || Date.now() - v.scan.at > SCAN_FRESH_MS) {
    try {
      await submitScan().promise;
    } catch {
      return; // scan hong — bucket after thu lai
    }
  }
  const rows = v.scan?.rows ?? [];
  if (rows.length === 0) return;
  const tickers = await getTickers().catch(() => ({}) as Record<string, Ticker>);
  const uniSet = new Set((v.universe?.rows ?? []).map((r) => r.symbol));
  const state = loadBcastState();
  let built: Awaited<ReturnType<typeof buildScanTop10Message>> | null = null;
  try {
    built = await buildScanTop10Message(rows, tickers, state, uniSet, {
      score: p.cfg.minScore,
      auc: p.cfg.minAuc,
      acc: p.cfg.minAcc,
    });
  } catch (e) {
    console.error(`[engine] scan digest build failed: ${e instanceof Error ? e.message : e}`);
    return;
  }
  if (!built) return;
  // phan quyet (kem coherence) → bang BcastVerdict — CUNG mot thuat toan
  try {
    for (const vd of built.verdicts) {
      await db.bcastVerdict.upsert({
        where: { symbol_interval: { symbol: vd.symbol, interval: vd.interval } },
        create: {
          symbol: vd.symbol,
          interval: vd.interval,
          side: vd.side,
          score: vd.score,
          auc: vd.auc,
          acc: vd.acc,
          verdict: vd.verdict,
          reason: vd.reason,
        },
        update: {
          side: vd.side,
          score: vd.score,
          auc: vd.auc,
          acc: vd.acc,
          verdict: vd.verdict,
          reason: vd.reason,
          at: new Date(), // refresh moc thoi gian each lan cham gate — not then `at` mai giu lan dau write, loc "recent" will wrong
        },
      });
    }
    invalidateBcastSnapshot();
  } catch (e) {
    console.error(`[engine] digest verdict persist failed: ${e instanceof Error ? e.message : e}`);
  }
  if (!built.text) return; // scan rong after enrich — im thay because gui tin rong
  const now = Date.now();
  state.n += 1;
  state.scan10 = now;
  for (const r of built.picked) {
    state.seen[`${r.symbol}-${r.interval}`] = now;
    state.lastB[r.symbol] = now;
  }
  saveBcastState(state);
  if (tgMuted("scan")) {
    console.log(`[engine] scan digest muted (TG_MUTE) — top ${built.picked.length} of ${rows.length} rows`);
    return;
  }
  try {
    await tgSendMessage(built.text, "HTML");
    console.log(`[engine] scan digest sent — top ${built.picked.length} of ${rows.length} rows`);
  } catch (e) {
    console.error(`[engine] scan digest send failed: ${e instanceof Error ? e.message : e}`);
  }
}

// ─── suggestions resolve — score pending suggestions against live prices ─────

const intervalMs = (itv: string): number => {
  const map: Record<string, number> = {
    "1m": 60_000,
    "5m": 300_000,
    "15m": 900_000,
    "30m": 1_800_000,
    "1h": 3_600_000,
    "2h": 7_200_000,
    "4h": 14_400_000,
    "1d": 86_400_000,
    "1w": 604_800_000,
  };
  return map[itv] ?? 300_000;
};

async function resolveTick(): Promise<void> {
  try {
    const pending = await db.suggestion.findMany({
      where: { outcome: null, entryPrice: { gt: 0 } },
      orderBy: { createdAt: "asc" },
      take: 300,
    });
    if (pending.length === 0) return;
    const board = await fetchBoard24h().catch(() => null);
    if (!board) return;
    const now = Date.now();
    let resolved = 0;
    for (const s of pending) {
      const deadline = new Date(s.createdAt).getTime() + s.horizonBars * intervalMs(s.interval);
      if (deadline > now) continue;
      // 0.2.35 — gia tra TRUC TIEP tu board 24h (toan bo futures board) cho
      // DUNG symbol of suggestion, ke ca cap outside watchlist/universe (client
      // tung nop gia ho each 5 phut — luong that already xoa, resolve must tu du)
      const perp = (aliasFuturesSymbol(s.symbol) ?? s.symbol).toUpperCase();
      const row = board.get(perp);
      const exit = row && row.price > 0 ? row.price : 0;
      if (exit <= 0) continue;
      const bias = s.bias as "LONG" | "SHORT" | "NEUTRAL";
      await db.suggestion.update({
        where: { id: s.id },
        data: {
          outcome: outcomeOf(bias, s.entryPrice, exit),
          exitPrice: exit,
          pnlPct: directionalPnl(bias, s.entryPrice, exit),
          resolvedAt: new Date(),
        },
      });
      resolved += 1;
    }
    if (resolved > 0) console.log(`[engine] resolved ${resolved} pending suggestion(s)`);
  } catch (e) {
    console.error(`[engine] resolve tick failed: ${e instanceof Error ? e.message : e}`);
  }
}

// ─── paper-trade cycle (port of the client runCycle) ──────────────────────────

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`context timeout after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * LLM Risk Officer duyet MOT setup — dung chung cho ca luong regular entry
 * (cycleTick §2.5) and luong FLIP (tryFlip): loaded bai hoc autopsy of cap,
 * goi llama, write llmLast (ke ca unreachable — het "chot block im lang"), gui
 *  tin veto. LLM unavailable always blocks (fail-closed); XGBoost alone cannot
 *  authorize an entry. Verdict tra ve to
 * caller write enter cot llmVerdict/llmReason of trade (autopsy doi chieu after).
 * Setup kem champ_check — champion–challenger: LLM thay model in progress dung gan
 * hay xa dinh best-ever of cap this (du lieu champion DUOC DOC enter prompt).
 */
// LLM pool chết cảnh báo Telegram — 0.3.55-hotfix. Fail-closed khi pool
// unreachable là chủ ý (an toàn), nhưng trước đây nó im lặng tuyệt đối: bot vẫn
// scan/train bình thường, không vào lệnh nào, không tin Telegram nào → người
// dùng chỉ thấy "autotrade không chạy". Giờ gửi 1 tin mỗi 30 phút khi pool
// chết, và reset khi verdict thành công (chết lần sau vẫn báo lại).
let lastLlmDeadAlertAt = 0;
const LLM_DEAD_ALERT_MS = 30 * 60_000;

async function llmGate(
  row: ScanRow,
  side: "LONG" | "SHORT",
  slPct: number,
  tpPct: number,
  track?: string,
  /** isFlip=true when duyet FLIP (tryFlip) — luc this engine loaded them
   *  recentFlipLessons (exitKind="flip" of cap this) and truyen enter LlmSetup.
   *  flipLessons to LLM thay hau qua flip cu the thay because only entry lessons chung. */
  /** M3 — tradeLev = don bay THAT trade will open (thieu then fallback p.leverage) */
  opts?: {
    isFlip?: boolean;
    tradeLev?: number;
    cGate?: "PASS" | "failOpen" | "no_signal" | "not_applicable";
    atrPct?: number;
    noisePct?: number;
    slNeededPct?: number;
    slParamPct?: number;
  },
): Promise<{ verdict: LlmVerdict | null; vetoed: boolean }> {
  const { p, v } = eng();
  const c = p.cfg;
  const reviewDeadline = Date.now() + LLM_VERDICT_TIMEOUT_MS;
  let vetoed = false;
  let lastVerdict: LlmVerdict | null = null;
  try {
    // learning loop: autopsy of closed orders of THIS pair itself (new most
    // before, ≤5 bai) di kem setup — Risk Officer phan above hau qua that.
    const lessons = pval("AUTOPSY_ON", AUTOPSY_ON)
      ? await withTimeout(recentAutopsyLessons(row.symbol), 1_000).catch((e) => {
          console.warn(`[engine] autopsy lessons unavailable ${row.symbol}: ${e instanceof Error ? e.message : e}`);
          return [];
        })
      : [];
    // FLIP learning loop - only load when reviewing a flip: the SEPARATE autopsy of
    // trade exitKind="flip" same cap. Tach khoi entry lessons to LLM phan flip
    // above bang chung flip (vd "4/5 flip gan here loss because whipsaw 1h").
    const flipLessons =
      opts?.isFlip && pval("AUTOPSY_ON", AUTOPSY_ON)
        ? await withTimeout(recentFlipLessons(row.symbol), 1_000).catch((e) => {
            console.warn(`[engine] flip lessons unavailable ${row.symbol}: ${e instanceof Error ? e.message : e}`);
            return [];
          })
        : [];
    if (lessons.length > 0 || flipLessons.length > 0)
      console.log(
        `[engine] LLM review ${row.symbol} ${row.interval}${opts?.isFlip ? " (FLIP)" : ""} — loaded ${lessons.length} autopsy lessons + ${flipLessons.length} flip lessons`,
      );
    const timeoutMs = Math.max(1, reviewDeadline - Date.now());
    // SAME URL resolution as /ai ping — env wins so "Connected" matches review
    const ep = resolveLlmEndpoint({ url: c.llmUrl, model: c.llmModel });
    let dcaOpen = false;
    if (!opts?.isFlip) {
      const active = await withTimeout(db.autoTrade.findFirst({
        where: { symbol: row.symbol, status: "open", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
        select: { id: true, entryPrice: true, stakePct: true, slPct: true },
      }), Math.max(1, reviewDeadline - Date.now()));
      if (active) {
        dcaOpen = dcaOf(active.id, active.stakePct ?? 100, active.entryPrice, active.slPct).count > 0;
      }
    }
    let klinesStatus: "fresh" | "stale" | "unavailable_503" = "unavailable_503";
    try {
      const latestKlines = await withTimeout(fetchKlinesDirect(row.symbol, row.interval, 2), Math.min(1_500, Math.max(1, reviewDeadline - Date.now())));
      const latest = latestKlines.at(-1);
      const tfMs = (TF_MINUTES[row.interval] ?? 15) * 60_000;
      klinesStatus = latest && Date.now() - latest.t <= tfMs * 1.5 ? "fresh" : "stale";
      if (klinesStatus !== "fresh") {
        console.warn(`[llm] ${row.symbol} ${row.interval} klines ${klinesStatus} — blocking review`);
      }
    } catch (e) {
      console.warn(`[llm] ${row.symbol} ${row.interval} klines unavailable — ${e instanceof Error ? e.message : e}`);
    }
    const openSessions = sessionOf(Date.now());
    const overlap = sessionOverlap(Date.now());
    const nowMs = Date.now();
    const sessionAgeMin = sessionAge(nowMs) * 480;
    const _next = nextSessionOpen(nowMs);
    const _vn = new Date(nowMs + 7*3600*1000).toISOString().slice(11,16);
    const sessionDetail = `VN ${_vn} next=${_next ? _next.key + "+" + _next.inMin + "m" : "n/a"}`;
    let universeBreadth: number | undefined;
    let universeContext: string | undefined;
    let btcRegime: string | undefined;
    try {
      const _scanRows = v.scan?.rows ?? [];
      const _longN = _scanRows.filter((r: any) => r.bias === "LONG").length;
      const _shortN = _scanRows.filter((r: any) => r.bias === "SHORT").length;
      const _uniN = (v.universe?.rows ?? []).length;
      universeContext = `scan LONG ${_longN} / SHORT ${_shortN} / total ${_scanRows.length} universe ${_uniN} pairs`;
      const [breadth, btcKlines] = await Promise.all([
        withTimeout(breadthPct((v.universe?.rows ?? []).map((r) => r.symbol)), 1_500).catch((e) => {
          console.warn(`[llm] market breadth unavailable: ${e instanceof Error ? e.message : e}`);
          return null;
        }),
        withTimeout(fetchKlinesDirect("BTCUSDT", "1h", 100), 1_500).catch((e) => {
          console.warn(`[llm] BTC context unavailable: ${e instanceof Error ? e.message : e}`);
          return null;
        }),
      ]);
      if (breadth) universeBreadth = breadth.pct;
      if (btcKlines && btcKlines.length > 20) btcRegime = computeRegime(btcKlines);
    } catch (e) {
      console.warn(`[llm] market context unavailable: ${e instanceof Error ? e.message : e}`);
    }
    let pairBull: number | undefined;
    let pairDrift: number | undefined;
    let uniScore: number | undefined;
    let vol7d: number | undefined;
    let volScore: number | undefined;
    try {
      const kl = await withTimeout(fetchKlinesDirect(row.symbol, "1h", 240), 1_500);
      const st = sessionStats(kl);
      const cur = st.find((x) => openSessions.includes(x.key)) ?? st[0];
      pairBull = cur?.bullPct ?? undefined;
      pairDrift = cur?.driftPct ?? undefined;
      const uni = scorePair(row.symbol, kl);
      uniScore = uni.score;
      vol7d = uni.quoteVolume7d;
      volScore = uni.volScore;
    } catch (e) {
      console.warn(`[llm] ${row.symbol} session context unavailable: ${e instanceof Error ? e.message : e}`);
    }
    const verdict = await llmReview(
      ep.url,
      ep.model,
      {
      symbol: row.symbol,
        interval: row.interval,
        side,
        entryPrice: row.scanPrice,
        prob: row.prob,
        confidence: row.confidence,
        auc: row.auc,
        acc: row.acc,
        slPct,
        tpPct,
        atrPct: opts?.atrPct,
        noisePct: opts?.noisePct,
        regime: btcRegime,
        slNeededPct: opts?.slNeededPct,
        slParamPct: opts?.slParamPct,
        cGate: opts?.cGate ?? "not_applicable",
        dcaOpen,
        klinesStatus,
        // M3 fix — Risk Officer phan above don bay THAT trade will open (tradeLev after
        // clampLev+stakeCompLev), not must p.leverage of cfg — liq_check/fee_check
        // before here danh gia wrong hoan toan.
        leverage: opts?.tradeLev ?? p.leverage,
        // RISK ENVELOPE — Risk Officer thay DUNG stake engine will cam (after kep
        // tran), not must so above panel; prompt dong risk phan anh so that.
        stakePct: clampStake(c.riskPct),
        horizon: row.horizon,
        samples: row.samples,
        score: row.score,
        gatePassed: true, // caller already passed gate + noise band
        track,
        ...(row.champAuc ? { champAuc: row.champAuc, champAcc: row.champAcc } : {}),
        sessionOpen: openSessions.join("+"),
        sessionOverlap: overlap,
        sessionAgeMin,
        sessionDetail,
        universeBreadth,
        universeContext,
        btcRegime,
        sessionBullPct: pairBull,
        sessionDriftPct: pairDrift,
        universeScore: uniScore,
        quoteVolume7d: vol7d,
        volScore: volScore,
        lessons: lessons.length > 0 ? lessons : undefined,
        flipLessons: flipLessons.length > 0 ? flipLessons : undefined,
      },
      Math.max(1, reviewDeadline - Date.now()),
    );
    lastVerdict = verdict;
    if (verdict) {
      lastLlmDeadAlertAt = 0; // pool sống lại — lần chết kế tiếp báo lại từ đầu
      p.llmLast = {
        symbol: row.symbol,
        interval: row.interval,
        side,
        verdict: verdict.verdict,
        reason: verdict.reasons[0] ?? "",
        ms: verdict.ms ?? 0,
        at: Date.now(),
      };
      persistEngine();
    } else {
      p.llmLast = {
        symbol: row.symbol,
        interval: row.interval,
        side,
        verdict: "unreachable",
        reason: (process.env.LLM_FAIL_OPEN === "1" || c.llmFailClosed === false)
          ? "LLM pool unreachable — fail-open: entry theo code gates (env LLM_FAIL_OPEN hoac panel Fail-CLOSED off)"
          : "LLM provider pool unreachable — fail-closed blocks this entry",
        ms: timeoutMs,
        at: Date.now(),
      };
      persistEngine();
      const failOpen = process.env.LLM_FAIL_OPEN === "1" || c.llmFailClosed === false;
      if (!failOpen) vetoed = true;
      v.lastCycleStatus = failOpen
        ? `LLM pool unreachable — fail-open ${row.symbol} ${row.interval} (entry theo code gates)`
        : `LLM pool unreachable — fail-closed blocks ${row.symbol} ${row.interval}`;
      // 🛑 cảnh báo Telegram — throttle 30 phút, không bao giờ ném lỗi vào cycle
      if (tgReady() && Date.now() - lastLlmDeadAlertAt >= LLM_DEAD_ALERT_MS) {
        lastLlmDeadAlertAt = Date.now();
        void tgSendMessage(
          `🛑 <b>LLM pool unreachable</b> — ${failOpen ? "fail-open: entries follow code gates (LLM_FAIL_OPEN=1)" : "fail-closed is blocking ALL new entries"} (latest: ${row.symbol} ${row.interval}).\n` +
            `The bot keeps scanning/training normally but opens no trades until the LLM is back.\n` +
            `Check: the llama/pool service on this machine, or LLM_URL / cfg.llmUrl in the /ai panel (LLM badge).`,
          "HTML",
        ).catch(() => {});
      }
    }
    if (verdict && verdict.verdict === "skip") {
      vetoed = true;
      v.lastCycleStatus = `LLM veto ${row.symbol} ${row.interval}`;
      if (tgReady() && !tgMuted("veto")) void tgSendMessage(msgLlmVeto(row, verdict), "HTML");
    }
  } catch (e) {
    console.error(`[engine] LLM gate failed ${row.symbol} ${row.interval}: ${e instanceof Error ? e.message : e}`);
    const fo = process.env.LLM_FAIL_OPEN === "1" || c.llmFailClosed === false;
    if (!fo) vetoed = true;
    v.lastCycleStatus = fo
      ? `LLM error — fail-open ${row.symbol} ${row.interval} (entry theo code gates)`
      : `LLM error — fail-closed blocks ${row.symbol} ${row.interval}`;
  }
  return { verdict: lastVerdict, vetoed };
}


// B 0.3.4 — dynamic leverage 5x-20x theo score + ATR
// score vua du gate -> 5x, manh +15 score -> 20x, ATR to -> tu ha lev
// Tran cung 20x — not bao gio exceeded, du score high toi where

// ─── AGENTS — nguon duy most: ./agent-presets (UI + engine + digest same so) ──
function applyAgentPreset(cfg: any): any {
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

export function dynLeverage(score: number, minScore: number, atrPct: number): number {
  const scorePart = 5 + Math.min(15, Math.max(0, score - minScore)) * 1.0;
  const volPart = Math.max(0.33, Math.min(1, 0.6 / Math.max(0.3, atrPct)));
  const lev = Math.round(scorePart * volPart);
  // HARD-LIMITS — never above HARD_MAX_LEV, whatever score/ATR say.
  return hardLev(Math.min(HARD_MAX_LEV, Math.max(1, lev)));
}

// stake nho -> lev lon bu notional — still capped at HARD_MAX_LEV (hard-limits.ts)
function stakeCompLev(baseLev: number, stakePct: number): number {
  const comp = 10 / Math.max(1, stakePct);
  return hardLev(Math.round(baseLev * comp));
}

/** HARD-LIMITS code gate on the FINAL executed numbers (defense in depth —
 *  llmReview runs the same rules, this one runs even if the review path changes). */
function hardGateFinal(sl: number, tp: number, lev: number, stake: number): string[] {
  return hardRiskVeto({ slPct: sl, tpPct: tp, leverage: lev, stakePct: stake }, feeRoi(lev, 2), pval("SL_ROI_MAX", SL_ROI_MAX));
}

// (ledgerCapitalNow already xoa — dead code: cong thuc von duy most live in
// readAutoState (autostate.ts: wallet.capital ?? 1000 + ΣΔ full history) and
// mirror o POST /api/autotrade open; not ai goi ham this nua.)

// ─── PENDING 5-MIN SETTLE — chay dau cycleTick ─────────────────────────
// Pending cho correct 5 phut: het han new xet. Stake only when BOTH:
//  (1) gia live cham entry ±0.5%, (2) gate con pass above scan row new most
//       (bias == side, score >= minScore, auc/acc >= floors).
// Fail 1 in 2 → cancel_pending, pnl 0, von not change, autopsy lesson gui office relearn.
async function settlePendings(): Promise<void> {
  const pendings = await db.autoTrade.findMany({ where: { status: "pending" }, orderBy: { entryTime: "asc" } });
  if (!pendings.length) return;
  const { p, v } = eng();
  const c = p.cfg as any;
  const now = new Date();
  for (const pend of pendings) {
    if (!isPendingExpired(pend.entryTime, pend.interval, now)) continue;
    let live = 0;
    try { live = await closePriceOf(pend.symbol, pend.interval); } catch { live = 0; }
    if (!live) live = pend.entryPrice;
    const fresh = (v.scan?.rows ?? []).find((r: any) => r.symbol === pend.symbol && r.interval === pend.interval);
    // Same floors as a fresh entry: the stricter of the owner's cfg floors and the effective DQF floors.
    const pf = pendingSettleFloors(c, dqfEffectiveSync({ minScore: c.minScore, minAuc: c.minAuc, minAcc: c.minAcc }));
    const gatePass = !!fresh && fresh.bias === (pend.side === "SHORT" ? "SHORT" : "LONG")
      && (fresh.score ?? 0) >= pf.minScore
      && (fresh.auc ?? 1) >= pf.minAuc
      && (fresh.acc ?? 100) >= pf.minAcc;
    const touched = priceTouched(pend.entryPrice, live);
    if (gatePass && touched) {
      const updated = await db.autoTrade.update({ where: { id: pend.id }, data: { status: "open", entryTime: now } });
      const trade = serialize(updated);
      mirrorLiveOpen(trade.symbol, trade.side === "SHORT" ? "SHORT" : "LONG", trade.id, trade.leverage ?? 1, trade.stakePct ?? 100);
      warnedOf(trade.id); dcaOf(trade.id, trade.stakePct ?? 100, trade.entryPrice, trade.slPct);
      v.lastCycleStatus = `${trade.symbol} ${trade.interval} ${trade.side} @ ${trade.entryPrice} — pending promoted after gate and price-touch confirmation`;
      try {
        const stNow = await readAutoState();
        await tgSendMessage(msgOpen(trade, Number(stNow.capital ?? 0), undefined, (await getWalletSnapshot("main").then((w) => Math.round((w.settled) * 100) / 100).catch(() => null)) ?? undefined), "HTML", { dedupeKey: `open:${pend.id}` });
      } catch (e) { console.error(`[engine] Telegram OPEN (pending promote) fail ${pend.symbol}:`, e); }
      console.log(`[engine] PENDING PROMOTE ${pend.symbol} ${pend.interval} ${pend.side} @ ${pend.entryPrice} — gate + touch pass after 5 min`);
    } else {
      await db.autoTrade.update({ where: { id: pend.id }, data: { status: "closed", exitKind: "cancel_pending", exitPrice: live, exitTime: now, pnlPct: 0, autopsy: JSON.stringify({ outcome: "cancel_pending", tag: "pending_cancel_5min", why: [`gatePass=${gatePass} touched=${touched} live=${live} entry=${pend.entryPrice} score=${fresh?.score ?? null} bias=${fresh?.bias ?? null}`, "pending expired after exactly 5 min — gate or price touch failed, no stake"], lesson: "pending_cancel_5min: do not re-enter same package immediately, office relearn" }) } });
      v.lastCycleStatus = `${pend.symbol} ${pend.interval} ${pend.side} — pending cancelled after gate=${gatePass}, price touch=${touched}`;
      try { await tgSendMessage(`❌ CANCEL PENDING ${pend.symbol} ${pend.interval} ${pend.side} @ ${pend.entryPrice} — 5-minute window expired; gate=${gatePass}, price touch=${touched}; no stake was used.`, "HTML", { dedupeKey: `cancel_pending:${pend.id}` }); } catch {}
      console.log(`[engine] PENDING CANCEL ${pend.symbol} ${pend.interval} ${pend.side} — gate=${gatePass} touch=${touched} after 5 min`);
    }
  }
  persistEngine();
}

// Candidates blocked by a post-selection gate during the current scan — the
// next tick moves on to the next ranked candidate instead of re-selecting the
// same blocked one forever (starvation). Reset on every new scan.
const gateSkip = new ScanGateSkip();

async function cycleTick(): Promise<void> {
  await settlePendings(); // MARK: settle pending old con sot (promote ngay, not doi)
  const { p, v } = eng();
  const c = p.cfg;
  if (!c.on || !p.syncedAt) return;
  v.lastCycleAt = Date.now();
  v.lastGatePass = null;
  v.lastGateBlock = null;
  try {
    const st = await readAutoState();

    // 0.3.2 — DQF: san chat luong DONG hoc tu toan bo Elliott session (bang
    // AutoTrade, each trade has auc/acc/score luc enter). Mot lan do/quyet each cycle
    // — ca flip lan enter-trade ben below deu dung san HIEU LUC this (override lop
    // outside cfg panel; tat/du mau then passthrough cfg — xem src/lib/dqf.ts).
    const fl = await dqfTick(c);
    if (fl.src === "dqf" && (fl.minScore !== c.minScore || fl.minAuc !== c.minAuc || fl.minAcc !== c.minAcc)) {
      console.log(`[engine] effective DQF floors: Score ${c.minScore}→${fl.minScore} · AUC ${c.minAuc.toFixed(2)}→${fl.minAuc.toFixed(2)} · ACC ${c.minAcc}→${fl.minAcc}`);
    }
    setOfficerMinScore(fl.src === "dqf" ? fl.minScore : c.minScore); // OFFICERGATE-ENGINE — keep the LLM officer gate in sync with the effective entry floor

    // 1) manage the open position against the live price
    // TACH FLASH: lenh methodId=flash do flashEngine tu quan ly (flashWatch 10s) —
    // book B khong evalExit/flip/DCA len flash (dcaRescue truoc day rut margin vi CHINH).
    const opens = (st.opens ?? (st.open ? [st.open] : [])).filter((o) => !isFlashMethod(o.methodId));
    const mainTrades = (st.trades ?? []).filter((t) => !isFlashMethod(t.methodId));
    for (const open of opens) {
      const price = await lastPriceOf(open.symbol).catch(() => 0); // FILL LIVE: chi lastPrice, khong fallback mark — 0 thi skip
      if (price > 0) {
        // 1.0) 0.3.3 — MOT luong cham thoat dung chung voi watcher (evalExit):
        // trailing / liq / TP1-runner / TP2 / runner-trail / SL-confirm / DCA-at-stop
        const ex = await evalExit(open, price);
        if (ex?.closed) {
          const closed = ex.closed;
          v.lastCycleStatus = `${closed.symbol} ${closed.interval} closed ${closed.exitKind ?? ""}`;
          void notifyClosed(closed);
          continue; // da dong 1 lenh - sang lenh ke — the next cycle re-evaluates entry
        }
        if (ex?.tp1 || ex?.dca || ex?.pending) {
          v.lastCycleStatus = ex.tp1
            ? `${open.symbol} ${open.interval} TP1 partial — runner continues (SL at breakeven)`
            : ex.dca
              ? `${open.symbol} ${open.interval} DCA — position retained, SL/TP re-anchored`
              : `${open.symbol} ${open.interval} SL awaiting confirmation (shallow wick)`;
          continue; // trang thai new already write — next cycle quan ly tiep
        }
        const roi = roiOf(open.side, open.entryPrice, price, open.leverage);
        const base = `${open.symbol} ${open.interval} ${open.side} · ROI ${roi >= 0 ? "+" : ""}${roi.toFixed(2)}%`;
        // 1.5) AUTO-FLIP — thi truong luon bien dong, du bao only is du bao:
        // scan (5 phut/lan) thay tin hieu NGUOC phia trade du tin cay above
        // CUNG cap/khung → close old order + open trade dao chieu NGAY this cycle
        // (flipDecision quyet dinh "du tin cay"; tryFlip thuc current close/open).
        if (!c.autoFlip) {
          v.lastCycleStatus = base;
          continue;
        }
        const scan = v.scan && Date.now() - v.scan.at <= SCAN_TTL ? v.scan : null;
        const row = scan?.rows.find((r) => r.symbol === open.symbol && r.interval === open.interval);
        // flip cooldown — anti-churn: if combo just flipped, doi flipCooldownMin
        // phut new cho flip again. 0 = tat (giu hanh vi old). Trade list newest-first.
        const flipCd = flipCooldownLeft(mainTrades, open.symbol, open.interval, c.flipCooldownMin);
        if (flipCd > 0) {
          v.lastCycleStatus = `${base} · flip cooldown: ${flipCd}m remaining`;
          continue;
        }
        const d = flipDecision(open, row, { ...c, minScore: fl.minScore, minAuc: fl.minAuc, minAcc: fl.minAcc });
        if (d.ok && row) {
          // tryFlip tu write status moi nhanh (flip done / LLM block / error) —
          // tra xong is this cycle xong, new order live doc lap tu next cycle
          await tryFlip(open, row, price);
          continue;
        }
        // has tin hieu nguoc chieu but not yet reach floors → current ro LY DO cho,
        // not am tham; model dong thuan/NEUTRAL → giu status ROI nhu old
        v.lastCycleStatus =
          row && row.bias !== "NEUTRAL" && row.bias !== open.side ? `${base} · flip waiting: ${d.why}` : base;
      }
    }

    // 2) no open position → rank the scan and enter the best tradeable row
    let rows = v.scan?.rows ?? [];
    // N1 — chot phien ban scan cycle this tieu thu NGAY LUC DOC rows; if scan
    // new luu ve after dong this then markScanConsumed will giu queued cho nhip after.
    let consumedScanAt = v.scan?.at ?? 0;
    if (rows.length === 0 || Date.now() - (v.scan?.at ?? 0) > SCAN_TTL) {
      v.lastCycleStatus = "Scanning";
      try {
        await submitScan(undefined, false).promise;
        rows = v.scan?.rows ?? [];
        consumedScanAt = v.scan?.at ?? 0; // rescan xong — cycle tieu thu scan new this
      } catch {
        v.lastCycleStatus = "Scan failed";
        return;
      }
    }
    cycleCoordinator.markScanConsumed(consumedScanAt);
    gateSkip.sync(consumedScanAt);
    if (rows.length === 0) {
      v.lastCycleStatus = "Scan returned no candidates";
      return;
    }
    const { allInCooldown, cands, regressedCount, blocked } = bestTradeableAvoid(
      rows,
      fl.minAuc,
      fl.minAcc,
      mainTrades,
      c.cooldownMin,
      c.whaleFilter,
      pval("NOISE_BAND", NOISE_BAND),
      fl.minScore,
      p.leverage, // EV gate (0.2.89) — dung don bay that of trade ke
      // manual mode executes cfg SL/TP, so the EV gate must judge those levels
      c.tpMode === "manual" ? { slPct: c.slPct, tpPct: c.tpPct } : null,
    );
    // walk the ranked candidates: regressed/cooldown-blocked combos are skipped,
    // then the chase guard rejects same-side re-entries until price has reversed
    // back through the level that stopped us ("SL xong enter lai gia high hon" → het)
    // COMBO MEMORY (0.2.86) — combo in progress loss streak dai / net ROI cua book gan
    // most too am is tam type: AUC/ACC not do is hieu qua live, book dry-run
    // new is su that. Knob MEM_* chinh runtime above /ai (0 = tat tang that).
    const memCfg = {
      loseStreak: pval("MEM_LOSE_STREAK", MEM_LOSE_STREAK),
      netFloor: pval("MEM_NET_FLOOR", MEM_NET_FLOOR),
      lookback: pval("MEM_LOOKBACK", MEM_LOOKBACK),
    };
    let best: ScanRow | null = null;
    let price = 0;
    let guardBlocked = 0;
    let memBlocked = 0;
    let venueBlocked = 0;
    let memWhy = "";
    let waitingForScanPrice: { candidate: ScanRow; targetPrice: number; driftPct: number } | null = null;
    // ── WYCKOFF PRE-FILTER — quet before, not block after ──
    // C Wyckoff is cong enter: LONG nao not has Spring/SOS o klines ngay then loai
    // ngay khoi cands, khoi ton cong compute SL/TP dyn + noise + LLM.
    // SHORT not dung (book B SHORT in progress net +45%). A Vulcan only fallback when
    // cands rong after pre-filter — not chay song song voi B.
    // TP/SL/Trail/Flip/UT is Execution chung — A/B/C deu dung chung.
    {
      const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
      const kept: typeof cands = [];
      let wyBlocked = 0;
      let penFloorBlocked = 0;
      for (const cand of cands) {
        if (cand.bias !== "LONG") { kept.push(cand); continue; }
        try {
          const wy = await wyckoffLongGate(cand.symbol, wyUniverse, cand.interval);
          const liq = await liquidShortGate(cand.symbol, wyUniverse, cand.interval).catch(() => ({ ok: false, reason: "liquid gate error - fail-open as fail" } as any));
          const xor = liquidXorDecision(wy.ok, liq.ok, "LONG", (wy as any).failOpen, (liq as any).failOpen);
          // -5 when XOR rejects, -5 when prob toward the trade < 0.60 (avg +0.39, win 68.1%).
          // Applied to a COPY (the shared scan row is never mutated, so the penalty does not
          // compound every tick) and re-checked against the effective score floor.
          const pen = applyLongEntryPenalties(cand, xor.approve, fl.minScore);
          if (pen.wyPenalty) wyBlocked++;
          if (pen.belowFloor) { penFloorBlocked++; continue; }
          kept.push(pen.row);
        } catch { kept.push(cand); }
      }
      if (wyBlocked > 0 || penFloorBlocked > 0) console.log(`[engine] Wyckoff pre-filter (C -5 penalty) — ${wyBlocked}/${cands.length} LONG candidates without Spring/SOS penalised; ${penFloorBlocked} fell below score floor ${fl.minScore} after penalties; ${kept.length} remain`);
      cands.splice(0, cands.length, ...kept);
    }
    const openKeys = new Set((st.opens ?? (st.open ? [st.open] : [])).filter((o) => !isFlashMethod(o.methodId)).map((o) => `${o.symbol}|${o.interval}`));
    let gateSkipped = 0;
    for (const cand of cands) {
      // already blocked by a post-selection gate during this scan → try the next one
      if (gateSkip.has(cand.symbol, cand.interval, cand.bias)) { gateSkipped++; continue; }
      if (!liveVenueAllows(cand.symbol)) { venueBlocked++; continue; }
      if (openKeys.has(`${cand.symbol}|${cand.interval}`)) continue; // multi: combo nay da co lenh
      if (slCooldownLeft(mainTrades, cand.symbol, cand.interval, c.cooldownMin) !== 0) continue;
      const mem = comboMemoryOf(mainTrades, cand.symbol, cand.interval, memCfg.lookback);
      const why = comboMemoryReason(mem, memCfg.loseStreak, memCfg.netFloor);
      if (why) {
        memBlocked++;
        if (!memWhy) memWhy = `${cand.symbol} ${cand.interval}: ${why}`;
        continue;
      }
      let px = await markPriceOf(cand.symbol);
      // FIX entry lastPrice: px mark -> last ngay tu dau de chase guard + decision deu dung last
      const lastPxGuard = await lastPriceOf(cand.symbol).catch(() => 0);
      if (lastPxGuard > 0) px = lastPxGuard;
      if (px <= 0) continue;
      if (!passesChaseGuard(mainTrades, cand.symbol, cand.interval, cand.bias, px)) {
        guardBlocked++;
        continue;
      }
      // px da la lastPrice tu chase guard, decision dung px luon
      const priceDecision = entryPriceDecision(px, cand.scanPrice);
      if (priceDecision.kind === "wait") {
        waitingForScanPrice ??= {
          candidate: cand,
          targetPrice: priceDecision.targetPrice,
          driftPct: priceDecision.driftPct,
        };
        guardBlocked++;
        continue;
      }
      best = cand;
      price = priceDecision.entryPrice;
      break;
    }
    if (!best) {
      const memTag = memBlocked > 0 ? ` · ${memBlocked} losing combo(s) in memory` : "";
      // 0.3.1 — "no tradeable combo" must NOI LY DO: ghep dem tung cong block
      // (only current cong > 0). Previous here status tro when bang scan still day signal
      // → not ai biet dry-run dung yen because san chat luong / whale / noise
      // band / san SHORT / EV gate cong nao.
      const why = [
        blocked.floor > 0 ? `floor ${blocked.floor}` : "",
        blocked.regress > 0 ? `regress ${blocked.regress}` : "",
        blocked.whale > 0 ? `whale ${blocked.whale}` : "",
        blocked.band > 0 ? `noise ${blocked.band}` : "",
        blocked.shortMin > 0 ? `short ${blocked.shortMin}` : "",
        blocked.ev > 0 ? `EV ${blocked.ev}` : "",
        venueBlocked > 0 ? `venue ${venueBlocked}` : "",
        gateSkipped > 0 ? `entry-gate blocked this scan ${gateSkipped}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const whyTag = why ? ` (${why})` : "";
      const floorTag = blocked.floor > 0
        ? ` · floor score≥${fl.minScore} AUC≥${fl.minAuc.toFixed(2)} ACC≥${fl.minAcc}%`
        : "";
      if (cands.length === 0 && rows.length > 0) {
        const mx = rows.reduce((a: any, r: any) => ({ s: Math.max(a.s, r.score ?? 0), a: Math.max(a.a, r.auc ?? 0), c: Math.max(a.c, r.acc ?? 0) }), { s: 0, a: 0, c: 0 });
        console.log(`[engine] 0 combo tradeable — ${rows.length} scan rows${whyTag} · max scan Score ${mx.s.toFixed(1)} AUC ${mx.a.toFixed(2)} ACC ${mx.c.toFixed(1)} vs floor ${fl.minScore}/${fl.minAuc.toFixed(2)}/${fl.minAcc}`);
      }
      v.lastCycleStatus =
        waitingForScanPrice
          ? `Waiting for ${waitingForScanPrice.candidate.symbol} ${waitingForScanPrice.candidate.interval} to revisit scan price ${waitingForScanPrice.targetPrice} (${waitingForScanPrice.driftPct.toFixed(2)}% away)`
          : guardBlocked > 0
          ? `Price guard — waiting for price to return (${guardBlocked} combos)${memTag}`
          : allInCooldown
            ? regressedCount > 0
              ? `all in cooldown · ${regressedCount} combo regress${memTag}`
              : `all in cooldown${memTag}`
            : regressedCount > 0
              ? `no tradeable combo · ${regressedCount} regress${whyTag}${floorTag}`
              : memBlocked > 0
                ? `Best candidate blocked by loss memory — ${memWhy}${floorTag}`
                : `no tradeable combo${whyTag}${floorTag}`;
      if (memBlocked > 0) console.log(`[engine] combo memory blocked ${memBlocked} combo(s), for example ${memWhy}`);
      return;
    }
    v.lastCycleStatus = `${best.symbol} ${best.interval} passed the scan gate; applying entry filters`;
    // every candidate-specific block below calls skipBest() before returning, so the
    // next tick evaluates the next ranked candidate through the same gates
    const skipKey = { symbol: best.symbol, interval: best.interval, side: best.bias };
    const skipBest = (): void => gateSkip.add(skipKey.symbol, skipKey.interval, skipKey.side);

    // 2.2) live DYNAMIC levels at entry (tpMode "dyn") — pair × time × volume:
    // ATR%(pair·khung) × heat(TR 5 klines gan vs ATR) × vol(20 vs 100 klines), do
    // tai THOI DIEM entry. ROI not con is so cung — each coin, each phut,
    // each che do volume mot bo SL/TP rieng.
    const coef = best.atrCoef > 0 ? best.atrCoef : c.atrCoef;
    let live: { slPct: number; tpPct: number; atrPct: number; heatMul: number; volMul: number } | null = null;
    if (c.tpMode === "dyn") {
      try {
        // 0.3.0 — TP = SL × RR_TP_RATIO (tune-2 cap 2): ratio before here cung 1.4
        // in dynLevelsAtEntry, gio is tham so runtime — de xuat RR cap 2 ap
        // is ngay tick ke tiep that not need build lai.
        live = dynLevelsAtEntry(await fetchKlinesDirect(best.symbol, best.interval), coef, pval("RR_TP_RATIO", RR_TP_RATIO));
      } catch {
        // fail-open — keep the train-time scan-row levels
      }
      if (live && (Math.abs(live.heatMul - 1) > 0.01 || Math.abs(live.volMul - 1) > 0.01)) {
        console.log(
          `[engine] SL/TP dyn @ ${best.symbol} ${best.interval}: ATR ${live.atrPct.toFixed(2)}% × ${coef} · time ×${live.heatMul.toFixed(2)} · vol ×${live.volMul.toFixed(2)} (pair/time/volume)`,
        );
      }
    }
    const entrySl = c.tpMode === "manual" ? c.slPct : c.tpMode === "dyn" && live ? live.slPct : best.slPct;
    const entryTp = c.tpMode === "manual" ? c.tpPct : c.tpMode === "dyn" && live ? live.tpPct : best.tpPct;
    // 2.3) SL/TP × LEVERAGE (0.2.72) — khoang cach chuan hoa theo don bay to
    // ROI-at-SL not phinh theo lev (lin: ref/lev, only thu hep when lev > ref)
    // + mui an toan thanh khoan (SL ≤ TP_LIQ_SAFE% duong toi liq — ap MOI mode,
    // manual only skip scale, not skip mui). R:R giu nguyen.
    // B 0.3.4 — dynamic lev rieng cho trade this (not dung p.leverage chung)
    // ATR input: live ATR (dyn), else ATR measured now for best.interval — never the
    // SL% (manual SL 0.30% would pose as a calm 0.30% ATR and inflate leverage).
    // No ATR known → lowest leverage. Score margin is measured from the effective floor.
    let measuredAtr: number | null = null;
    if (!live && c.tpMode !== "dyn") {
      try {
        measuredAtr = dynLevelsAtEntry(await fetchKlinesDirect(best.symbol, best.interval), coef, pval("RR_TP_RATIO", RR_TP_RATIO))?.atrPct ?? null;
      } catch {
        measuredAtr = null;
      }
    }
    const levAtr = leverageAtrPct(live?.atrPct, measuredAtr);
    let tradeLev = clampLev(levAtr != null ? dynLeverage(best.score, Math.max(c.minScore, fl.minScore), levAtr) : 1);
    console.log(`[engine] B 0.3.4 dynLev @ ${best.symbol} ${best.interval}: score ${best.score.toFixed(2)} · ATR ${levAtr != null ? `${levAtr.toFixed(2)}%` : "unknown"} -> x${tradeLev}`);
    let levScale = c.tpMode === "manual" ? 1 : levNormScale(tradeLev);
    let adj = levAdjSlTp(entrySl, entryTp, levScale, tradeLev);
    let finalSl = adj.slPct;
    let finalTp = adj.tpPct;
    // B 0.3.4 — SL-noise guard: SL must >= 0.8x ATR, if not skip
    // (SL nam in noise = is quet nhu trade FLOKI old)
    const atrNow = live?.atrPct ?? entrySl;
    // 5m SL floor: SL not is below max(1.5x ATR, 0.80%) — chong quet above TF small
    // du lev-norm / ref has is change lai. TP keo theo same he so to giu R:R.
    if (c.tpMode !== "manual" && best.interval === "5m") {
      const slFloor = Math.max(atrNow * 2.5, Math.max(0.6, 4 / tradeLev));
      if (finalSl < slFloor) {
        const k = slFloor / finalSl;
        finalSl = slFloor;
        finalTp = finalTp * k;
      }
    }
    if (c.tpMode !== "manual" && finalSl < atrNow * 0.8) {
      console.log(`[engine] B 0.3.4 noise_block ${best.symbol} ${best.interval} — SL ${finalSl.toFixed(2)}% < 0.8x ATR ${atrNow.toFixed(2)}% -> skip`);
      v.lastCycleStatus = `Noise filter blocked ${best.symbol} — SL is below 0.8x ATR`;
      skipBest();
      return;
    }
    if (finalSl !== entrySl || finalTp !== entryTp) {
      console.log(
        `[engine] SL/TP lev-adjust @ ×${tradeLev}: ${(entrySl*tradeLev).toFixed(2)}/${(entryTp*tradeLev).toFixed(2)}% ROI → ${(finalSl*tradeLev).toFixed(2)}/${(finalTp*tradeLev).toFixed(2)}% ROI (scale ${levScale.toFixed(2)} · liq-cap ${((pval("TP_LIQ_SAFE", TP_LIQ_SAFE) / 100) * (100 / tradeLev)).toFixed(2)}%)`,
      );
    }

    // 2.4a) EVOLUTION GATE (SPY) - autopsyGate la gate chan that, khong chi bao high.
    // BLOCK -> chan mo lenh + Telegram 1 lan/episode (dedupe). REQUIRE_CONFIRM LV1 -> cho qua, can xac nhan.
    // LV2 van scan o observe/paper (scan khong bi chan, chi chan mo lenh). Loi DB -> PASS fail-open.
    try {
      const evo = await autopsyGate(best.symbol, best.interval);
      if (evo.decision === "BLOCK") {
        const lv = evo.reason.includes("LV2") ? "LV2" : "BLOCK";
        const st = (evo as any).stats;
        const statsLine = st ? `100 trades: wrong-direction ${st.wrong100}/${st.total100} (${st.wrongRate100}% of losses) | 24h: wrong ${st.g24}/30` : `24h wrong ${evo.wrongCount}`;
        const msg = `🚫 EVOLUTION ${lv} BLOCK — ${best.symbol} ${best.interval} ${best.bias}\n${evo.reason}\n📊 ${statsLine}\n📚 ${(evo.lessons[0] ?? "").slice(0, 200)}\n➡️ Next: do not open a new position. LV2 continues scanning in observe/paper mode but does not trade.\n🔓 Resume when: 24h wrong-direction count is below 3, or one candle closes in the correct direction with a confirming 5m trend (LV1 confirmation).`;
        console.log(`[engine] EVOLUTION BLOCK ${best.symbol} ${best.interval} - ${evo.reason} | ${statsLine}`);
        v.lastCycleStatus = `EVOLUTION ${lv} BLOCK ${best.symbol} — ${evo.reason}`;
        if (tgReady() && !tgMuted("veto")) void tgSendMessage(msg, "HTML", { dedupeKey: `evo-block:${best.symbol}:${best.interval}:${evo.wrongCount}:${new Date().toISOString().slice(0, 10)}` });
        skipBest();
        return;
      }
      if (evo.decision === "REQUIRE_CONFIRM") {
        console.log(`[engine] EVOLUTION LV1 REQUIRE_CONFIRM ${best.symbol} ${best.interval} - ${evo.reason} — allowing entry after one candle closes in the correct direction with a confirming 5m trend`);
      }
    } catch (e) { console.log(`[engine] autopsyGate error ${best.symbol} - fail-open`, e); }
    // 2.4a2) BTC TREND FILTER - filter moi, khong sua Entry/Exit logic.
    // LONG alt in BTC trend_down = danh nguoc song thi truong -> BLOCK. SHORT khong chan (BTC down thuan SHORT).
    // BTCUSDT tu no thi skip (trend cua chinh no da do Wyckoff/XOR lo). unknown/chop/range/trend_up -> PASS fail-open.
    if (best.bias === "LONG" && best.symbol !== "BTCUSDT") {
      try {
        const btcKl = await fetchKlinesDirect("BTCUSDT", best.interval, 30);
        const btcRegime = computeRegime(btcKl);
        if (btcRegime === "trend_down") {
          const msg = `🚫 BTC TREND BLOCK — ${best.symbol} ${best.interval} LONG\nBTC ${best.interval} regime=trend_down (SMA10 < SMA20, slope < -0.15%); this altcoin LONG would trade against BTC's trend.\n➡️ Next: wait for BTC to leave trend_down (trend_up / range / chop) before opening an altcoin LONG.\n🔓 Resume when: BTC regime is no longer trend_down.`;
          console.log(`[engine] BTC TREND BLOCK LONG ${best.symbol} ${best.interval} - BTC ${best.interval} trend_down`);
          v.lastCycleStatus = `BTC TREND BLOCK LONG ${best.symbol} — BTC ${best.interval} trend_down`;
          if (tgReady() && !tgMuted("veto")) void tgSendMessage(msg, "HTML", { dedupeKey: `btc-block:${best.symbol}:${best.interval}:${new Date().toISOString().slice(0, 10)}` });
          skipBest();
          return;
        }
      } catch (e) { console.log(`[engine] BTC trend filter error ${best.symbol} - fail-open`, e); }
    }
    // 2.4b) WYCKOFF GATE (0.2.96) — cong cau truc cho trade LONG book B. Port DUNG
    // floors already walk-forward verify above klines ngay crypto (07/11): LONG only enter
    // when has range tich luy hop le + Spring/SOS o klines ngay already close + breadth
    // ≥ floors; Upthrust (thung dinh roi close lai below dinh) is veto. SHORT
    // not dung — book B SHORT in progress net +45% ROI, not pha cai in progress chay tot.
    // Data error → fail-open (gate not is giet engine), ly do write ro log.
    let cSlNeedPct: number | undefined;
    let cSlParamPct: number | undefined;
    if (best.bias === "LONG") {
      const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
      const liq = await liquidShortGate(best.symbol, wyUniverse, best.interval).catch(() => ({ ok: false, reason: "liquid gate error" } as any));
      // QUY UOC: LONG filter bang D - D pass (co UT / phan phoi) thi BLOCK, D fail / khong co gi thi PASS, chi load 1 filter
      if (liq.ok && !(liq as any).failOpen) {
        console.log(`[engine] INVERSE gate BLOCK LONG ${best.symbol} ${best.interval} - D pass: ${liq.reason}`);
        v.lastCycleStatus = `LONG ${best.symbol} blocked by inverse D gate`;
        v.lastGateBlock = { symbol: best.symbol, interval: best.interval, side: 'LONG', score: best.score, gate: 'D', gateName: 'Liquid', reason: liq.reason, at: Date.now() };
        skipBest();
        return;
      }
      console.log(`[engine] INVERSE gate PASS LONG ${best.symbol} ${best.interval} - D fail / no signal: ${liq.reason} - sach, cho qua`);
        v.lastGatePass = { symbol: best.symbol, interval: best.interval, side: 'LONG', score: best.score, gate: 'D', gateName: 'Liquid', at: Date.now() };
    }
    if (best.bias === "SHORT") {
      const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
      const wy = await wyckoffLongGate(best.symbol, wyUniverse, best.interval).catch(() => ({ ok: false, reason: "wyckoff gate error" } as any));
      // QUY UOC: SHORT filter bang C - C pass (co tich luy) thi BLOCK, C fail / khong co gi thi PASS, chi load 1 filter
      if (wy.ok && !(wy as any).failOpen) {
        console.log(`[engine] INVERSE gate BLOCK SHORT ${best.symbol} ${best.interval} - C pass: ${wy.reason}`);
        v.lastCycleStatus = `SHORT ${best.symbol} blocked by inverse C gate`;
        v.lastGateBlock = { symbol: best.symbol, interval: best.interval, side: 'SHORT', score: best.score, gate: 'C', gateName: 'Wyckoff', reason: wy.reason, at: Date.now() };
        skipBest();
        return;
      }
      // C: failOpen = khong co data (klines 503/timeout) -> PASS (fail-open that). Khac voi "da check xong, thay Long" (ok=true, failOpen=false) -> BLOCK o tren.
      if ((wy as any).failOpen) {
        console.log(`[engine] C failOpen SHORT ${best?.symbol} ${best?.interval} - PASS (no data, fail-open): ${(wy as any).reason}`);
        v.lastCycleStatus = `SHORT ${best?.symbol} C failOpen -> PASS`;
        // PASS - khong block, khong set lastGateBlock, khong return - di tiep toi SL / LLM
      }
      console.log(`[engine] INVERSE gate PASS SHORT ${best.symbol} ${best.interval} - C fail / no signal: ${wy.reason} - sach, cho qua`);
      // SL siet de bat tien hoa: SL can > tham so thi KHONG vao, KHONG noi SL. C van giu nguyen khong co Long = PASS.
      if ((wy as any).range) {
        const rg: any = (wy as any).range;
        const atrPct = Number(rg.atrPct ?? 0);
        const entry = price;
        const slParam = slParamForEntry(c.tpMode, c.slPct, best.slPct);
        const slNeed = entry > 0 ? ((rg.resistance + 0.5 * (atrPct/100) * entry - entry) / entry) * 100 : 0;
        cSlNeedPct = slNeed;
        cSlParamPct = slParam;
        if (slNeed > slParam) {
          console.log(`[engine] SL BLOCK SHORT ${best.symbol} ${best.interval} - SL need ${slNeed.toFixed(2)}% > param ${slParam.toFixed(2)}%`);
          v.lastCycleStatus = `SHORT ${best.symbol} blocked by SL need > param`;
          v.lastGateBlock = { symbol: best.symbol, interval: best.interval, side: 'SHORT', score: best.score, gate: 'SL', gateName: 'SL-param', reason: `SL need ${slNeed.toFixed(2)}% > param ${slParam.toFixed(2)}%`, at: Date.now() };
          skipBest();
          return;
        }
      }
        v.lastGatePass = { symbol: best.symbol, interval: best.interval, side: 'SHORT', score: best.score, gate: 'C', gateName: 'Wyckoff', at: Date.now() };
    }

    // 2.5) LLM risk officer — silent, fail-closed. No provider verdict means no entry.
    // Track record that of bot (st.stats) di kem setup — LLM phan above bang
    // chung van hanh, not only metrics of mot run train don le.
    const closedN = st.stats.closed;
    const track =
      closedN > 0
        ? `${st.stats.wins}W/${closedN - st.stats.wins}L · win rate ${st.stats.winRate.toFixed(2)}% · net ${st.stats.netPnlPct >= 0 ? "+" : ""}${st.stats.netPnlPct.toFixed(2)}% ROI (${closedN} paper trades)`
        : undefined;
    // RISK ENVELOPE + STAKE THEO TIN CAY — doi LEN TRUOC LLM review (M3) to
    // Risk Officer thay correct lev/stake trade will open: stake = min(cfg.riskPct,
    // RISK_MAX_STAKE); score yeu ha ve RISK_TIER_MIN; RISK_TIER_SCORE = 0 → tat.
    const tierExtra = pval("RISK_TIER_SCORE", RISK_TIER_SCORE);
    const tierMin = pval("RISK_TIER_MIN", RISK_TIER_MIN);
    const strong = tierExtra <= 0 || best.score >= c.minScore + tierExtra;
    const stakeWanted = strong ? c.riskPct : Math.min(c.riskPct, Math.max(0.5, tierMin));
    const stakeUsed = clampStake(stakeWanted);
    tradeLev = clampLev(stakeCompLev(tradeLev, stakeUsed));
    // FINAL SL/TP for the final leverage — computed BEFORE the code gate + LLM
    // review so both judge exactly the numbers that will be executed (previously
    // this recompute ran after the review). tinh lai SL/TP theo lev moi.
    levScale = c.tpMode === "manual" ? 1 : levNormScale(tradeLev);
    adj = levAdjSlTp(entrySl, entryTp, levScale, tradeLev);
    finalSl = adj.slPct; finalTp = adj.tpPct; // bu lev when stake nho
    // Re-apply 5m floor after bu lev theo stake - floor truoc do bi write de
    if (c.tpMode !== "manual" && best.interval === "5m") {
      const slFloor2 = Math.max(atrNow * 2.5, Math.max(0.6, 4 / tradeLev));
      if (finalSl < slFloor2) {
        const k2 = slFloor2 / finalSl;
        finalSl = slFloor2;
        finalTp = finalTp * k2;
      }
    }
    {
      const hard = hardGateFinal(finalSl, finalTp, tradeLev, stakeUsed);
      if (hard.length) {
        console.log(`[engine] HARD-LIMITS veto ${best.symbol} ${best.interval} — ${hard.join("; ")}`);
        v.lastCycleStatus = `${best.symbol} ${best.interval} blocked by hard risk limits: ${hard[0]}`;
        skipBest();
        return;
      }
    }
    const { verdict: lastVerdict, vetoed } = await llmGate(
      best,
      best.bias as "LONG" | "SHORT",
      finalSl,
      finalTp,
      track,
      {
        tradeLev,
        cGate: best.bias === "SHORT" ? "no_signal" : "not_applicable",
        atrPct: levAtr ?? atrNow,
        noisePct: levAtr ?? atrNow,
        slNeededPct: cSlNeedPct,
        slParamPct: cSlParamPct,
      },
    );
    if (vetoed) {
      v.lastCycleStatus = `${best.symbol} ${best.interval} filtered out by the LLM risk review`;
      skipBest();
      return;
    }

    // 3) open the position (DB race-safe — reject while another is open)
    const existing = await db.autoTrade.findFirst({ where: { status: "open", symbol: best.symbol, interval: best.interval, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } });
    if (existing) {
      v.lastCycleStatus = `${best.symbol} ${best.interval} already has an open position`;
      skipBest();
      return;
    }
    // DUP-SIGNAL GUARD: DB is the source of truth (the in-memory trades cache can lag).
    // Block only a near-identical re-entry: same symbol/interval/side, a trade closed
    // within DUP_WINDOW_MS, and entry within DUP_PRICE_TOL of that trade's entry.
    // SL / trail / tp re-entries on a genuinely new signal (different price) are NOT blocked.
    {
      const DUP_WINDOW_MS = 5 * 60_000;
      const DUP_PRICE_TOL = 0.001; // 0.1%
      const dupSide = best.bias === "SHORT" ? "SHORT" : "LONG";
      const dup = await db.autoTrade.findFirst({
        where: {
      symbol: best.symbol,
          interval: best.interval,
          side: dupSide,
          status: "closed",
          exitTime: { gte: new Date(Date.now() - DUP_WINDOW_MS) },
        },
        orderBy: { exitTime: "desc" },
      });
      if (dup && dup.exitTime && Math.abs(dup.entryPrice - price) / price <= DUP_PRICE_TOL) {
        const ago = Math.round((Date.now() - new Date(dup.exitTime).getTime()) / 1000);
        console.info(`[engine] DUP-SIGNAL skip ${best.symbol} ${best.interval} ${dupSide} @ ${price} — same entry as trade closed ${ago}s ago`);
        v.lastCycleStatus = `Duplicate signal skipped: ${best.symbol} ${best.interval}`;
        skipBest();
        return;
      }
    }
    const stNow = await readAutoState();
    const capitalNow = (await getAllFromDB('main').catch(() => null))?.total ?? stNow.capital ?? c.capital; // SYNC-FROM-DB: Total 2243
    const usedMargin = await getLockedMargin().catch(() => 0); // real wallet: locked across ALL books, not just Book B
    // multi-position: von gioi han = tong margin, khong gioi han so lenh
    // (khoi tier/stake already doi up before LLM review — xem M3 phia above)
    // (final SL/TP for tradeLev already recomputed BEFORE the code gate + LLM review)
    console.log(`[engine] lev bu stake @ stake ${stakeUsed}% -> x${tradeLev}`);
    // multi: het von thi dung - margin lenh moi = capitalNow * stakeUsed%
    const needMargin = (capitalNow * stakeUsed) / 100;
    if (usedMargin + needMargin > capitalNow) {
      console.log(`[engine] multi het von: da dung ${usedMargin.toFixed(2)} / ${capitalNow.toFixed(2)} - skip ${best.symbol} ${best.interval} (can ${needMargin.toFixed(2)})`);
      v.lastCycleStatus = `Insufficient available margin: ${usedMargin.toFixed(2)} / ${capitalNow.toFixed(2)} USDT is in use`;
      return;
    }
    if (stakeUsed < c.riskPct) {
      console.log(
        `[engine] stake ${c.riskPct}% → ${stakeUsed}% (${strong ? `cap RISK_MAX_STAKE ${pval("RISK_MAX_STAKE", RISK_MAX_STAKE)}%` : `score ${best.score} < strong threshold ${c.minScore + tierExtra} — base tier ${tierMin}%`})`,
      );
    }
    // BRAKE-MAIN — result-feedback brake, main book only (flash co duong rieng).
    // BRAKE_MODE=shadow (default) chi log; enforce chan khi PAUSED, stake x0.5 khi CAUTIOUS.
    const { brakeGate } = await import("@/lib/brake");
    const bkMain = await brakeGate(null);
    if (!bkMain.allow) { console.log("[brake] PAUSED block entry " + best.symbol + " " + best.interval + " (" + bkMain.why + ")"); return; }
    if (bkMain.state !== "NORMAL") console.log("[brake] " + bkMain.mode + " " + bkMain.state + " " + best.symbol + " " + best.interval + " stakeMul " + bkMain.stakeMul);
    // SINGLE LEDGER: tru stake THAT truoc when create - neu khong tru thi dong cong lai stake ma
    // H2 — create fail (SQLite busy / rang buoc) then HOAN stake ngay: tien ao
    // not boc hoi cach im lang nua.
    const S = await stakeFromWallet(stakeUsed * bkMain.stakeMul); // settleOpen -> S, B giu nguyen
    let created: Awaited<ReturnType<typeof db.autoTrade.create>>;
    try {
      // dedupe-open: only one open position per symbol (flash excluded).
      // MULTI-TF ADD — a real position carries no TF, TF is dry-run
      // bookkeeping. When a fresh signal fires on a symbol that already has
      // an open position and the side matches, route it into dcaRescue as a
      // DCA tranche (same caps: dcaMax, RISK ENVELOPE, model floor) instead
      // of dropping the signal. Opposite side keeps the old skip behavior.
      // Knob: MULTI_TF_DCA=0 disables. MULTITF
      if ((await db.autoTrade.count({ where: { status: "open", symbol: best.symbol, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } })) > 0) {
        const existingTrade = await db.autoTrade.findFirst({ where: { status: "open", symbol: best.symbol, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } });
        const candSide = best.bias === "SHORT" ? "SHORT" : "LONG";
        if (pval("MULTI_TF_DCA", 1) > 0 && existingTrade && candSide === existingTrade.side && (await dcaRescue(serialize(existingTrade), price, "tf", best))) {
          // the tentative open stake S was already taken — refund it (H2)
          await settleToWallet(S, 0).catch((re) => console.error(`[engine] REFUND FAIL after multi-TF DCA add ${best.symbol} S=${S}: ${re instanceof Error ? re.message : re}`));
          return;
        }
        throw new Error(`dedupe: ${best.symbol} already has an open position`);
      }
      // FIX entry lastPrice 08/12: entry bang lastPrice that, khong bang mark klines fallback (TRX 0.26111 gia vs last 0.26805)
      const lastEntry = await lastPriceOf(best.symbol).catch(() => 0);
      if (lastEntry > 0) {
        if (Math.abs(price - lastEntry) / lastEntry > 0.005) console.log(`[engine] entry lastPrice ${best.symbol} mark ${price} -> last ${lastEntry} (use last for entry)`);
        price = lastEntry;
      }
      created = await db.autoTrade.create({
      data: {
        status: "open", // FIX entry-exit lastPrice: entry = lastPrice luc enter, SL/TP suy tu entry this
        symbol: best.symbol,
        interval: best.interval,
        side: best.bias === "SHORT" ? "SHORT" : "LONG",
        entryPrice: price,
        slPct: finalSl,
        tpPct: finalTp,
        leverage: tradeLev,
        stakePct: stakeUsed,
        prob: best.prob,
        acc: best.acc,
        auc: best.auc,
        score: best.score,
        stakeAmt: S,
        methodId: methodIdOf(methodSnapshot(c, p.leverage)),
        // verdict LLM LUC VAO LENH — di kem trade to autopsy doi chieu "risk
        // officer duyet go that trade still loss" mot cach khach quan (0.2.28).
        // null (error bat ngo before when goi) also write ro, not doan mo.
        llmVerdict: lastVerdict ? lastVerdict.verdict : "unreachable",
        llmReason: lastVerdict?.reasons[0] ? lastVerdict.reasons[0].slice(0, 180) : null,
      },
      });
    } catch (e) {
      // H2 — hoan nguyen settleOpen when create fail (settleClose voi PnL 0)
      await settleToWallet(S, 0).catch((re) =>
        console.error(`[engine] REFUND FAIL after create error ${best.symbol} ${best.interval} S=${S}: ${re instanceof Error ? re.message : re}`),
      );
      throw e;
    }
    const trade = serialize(created);
    mirrorLiveOpen(trade.symbol, trade.side === "SHORT" ? "SHORT" : "LONG", trade.id, tradeLev, stakeUsed); // MARK: stake ngay
    v.lastCycleStatus = `${trade.symbol} ${trade.interval} ${trade.side} @ ${trade.entryPrice}${stakeUsed < c.riskPct ? ` · stake ${stakeUsed}%` : ""}`;
    warnedOf(trade.id); dcaOf(trade.id, stakeUsed, trade.entryPrice, trade.slPct); // MARK: SL/TP suy exit tu entry mark (flip pending)
    persistEngine();
    if (tgReady()) {
      // note kep stake (envelope + tier) noi duoi note SL/TP — 1 dong, moi nguon thay
      const capNote = stakeUsed < c.riskPct
        ? strong
        ? `🛡 stake ${c.riskPct}% → ${stakeUsed}% (RISK_MAX_STAKE cap)`
          : `🛡 stake ${c.riskPct}% → ${stakeUsed}% (score ${best.score} < ${c.minScore + tierExtra} — base tier)`
        : "";
      const baseNote =
        c.tpMode === "dyn" && live
          ? `📏 SL/TP dyn = ATR ${live.atrPct.toFixed(2)}% × ${coef} · time ×${live.heatMul.toFixed(2)} · vol ×${live.volMul.toFixed(2)}${levScale < 1 ? ` · lev-norm ×${levScale.toFixed(2)} @ ×${tradeLev}` : ""} → SL ${finalSl}% · TP ${finalTp}% — pair/time/volume measured at entry`
          : finalSl !== entrySl || finalTp !== entryTp
            ? `📏 SL/TP capped by liquidation safety @ ×${p.leverage}: ${entrySl}/${entryTp}% → ${finalSl}/${finalTp}% (max ${pval("TP_LIQ_SAFE", TP_LIQ_SAFE)}% of the liquidation distance)`
            : "";
      const note = [baseNote, capNote].filter(Boolean).join(" · ") || undefined;
      void logTgOpen(trade.symbol, trade.side, tgSendMessage(
        msgOpen(trade, capitalNow, note, await getWalletSnapshot("main").then((w) => Math.round((w.settled) * 100) / 100).catch(() => undefined), { locked: Math.round((usedMargin + needMargin) * 100) / 100, available: Math.round((capitalNow - usedMargin - needMargin) * 100) / 100 }),
        "HTML",
      ));
    }
  } catch (e) {
    console.error(`[engine] cycle tick failed: ${e instanceof Error ? e.message : e}`);
    v.lastCycleStatus = `cycle error: ${e instanceof Error ? e.message : "unknown"}`;
  }
}

const cycleCoordinator = createCycleCoordinator(cycleTick, () => eng().v.scan?.at ?? 0);

async function requestCycleTick(force = false): Promise<void> {
  await cycleCoordinator.request(force);
}

// ─── auto-flip — close old order (exitKind "flip") + open trade dao chieu ngay ─────
//
// "Thi truong luon bien dong should du bao only is du bao; 5 phut scan mot lan —
// if scan sees a signal change reliable enough to flip, flip IMMEDIATELY." Flow:
//   1. Dong old order voi exitKind "flip" (autopsy tu chay fire-and-forget;
//      not roi enter SL-cooldown/chase guard — flip is luan score MOI, not
//      must du theo lo old).
//   2. SL/TP dyn of new order do lai tai gia bay gio (tpMode "dyn") — y het
//      luong regular entry.
//   3. Risk Officer duyet trade dao chieu qua llmGate (chung luong entry):
//      veto or provider outage → stay out for this cycle and record the reason.
//   4. Mo trade nguoc chieu above CUNG combo (race-safe nhu luong thuong) +
//      Telegram. Tra true = old order already xu ly xong (ke ca when not open new order).

async function tryFlip(open: AutoTradeRow, row: ScanRow, price: number): Promise<boolean> {
  const flipClose = await lastPriceOf(row.symbol).catch(() => 0); // FILL LIVE: chi lastPrice, khong fallback mark
  if (flipClose > 0) price = flipClose;
  const { p, v } = eng();
  const c = p.cfg;
  const from = open.side;
  const to = row.bias === "SHORT" ? "SHORT" : "LONG";

  // 2.9) WYCKOFF GATE (0.2.96) — chay TRUOC when close old order: flip sang LONG
  // if gate blocks, KEEP the open order as-is (do not close then leave empty,
  // trai voi llmGate chay after close — cong cau truc must re and chay before).
  if (to === "LONG") {
    const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
    const liq = await liquidShortGate(row.symbol, wyUniverse, row.interval).catch(() => ({ ok: false, reason: "liquid gate error" } as any));
    // QUY UOC FLIP: flip to LONG filter bang D - D pass thi giu lenh cu, D fail thi cho lat, chi load 1 filter
    if (liq.ok && !(liq as any).failOpen) {
      console.log(`[engine] INVERSE gate BLOCK flip to LONG ${row.symbol} - D pass: ${liq.reason} - keep ${from} order`);
      v.lastCycleStatus = `flip to LONG blocked by INVERSE - D pass - keep old order`;
      return false;
    }
  }
  if (to === "SHORT") {
    const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
    const wy = await wyckoffLongGate(row.symbol, wyUniverse, row.interval).catch(() => ({ ok: false, reason: "wyckoff gate error" } as any));
    // QUY UOC FLIP: flip to SHORT filter bang C - C pass thi giu lenh cu, C fail thi cho lat, chi load 1 filter
    if (wy.ok && !(wy as any).failOpen) {
      console.log(`[engine] INVERSE gate BLOCK flip to SHORT ${row.symbol} - C pass: ${wy.reason} - keep ${from} order`);
      v.lastCycleStatus = `flip to SHORT blocked by INVERSE - C pass - keep old order`;
      return false;
    }
  }

  // 1) close old order
  const closed = await closeTradeDirect(open.id, price, "flip");
  if (!closed) return false; // closed trade boi watcher/luong different — skip
  console.log(
    `[engine] FLIP ${open.symbol} ${open.interval} ${from}→${to} @ ${price} — closed old order ROI ${(closed.pnlPct ?? 0) >= 0 ? "+" : ""}${(closed.pnlPct ?? 0).toFixed(2)}%`,
  );
  v.lastCycleStatus = `${open.symbol} ${open.interval} FLIP ${from}→${to}`;
  void notifyClosed(closed);

  // 2) SL/TP dyn measured at flip price (tpMode "dyn") — fail-open giu muc scan row;
  //    y het luong regular entry: pair × time × volume tai FLIP time
  const coef = row.atrCoef > 0 ? row.atrCoef : c.atrCoef;
  let live: { slPct: number; tpPct: number; atrPct: number; heatMul: number; volMul: number } | null = null;
  if (c.tpMode === "dyn") {
    try {
      live = dynLevelsAtEntry(await fetchKlinesDirect(row.symbol, row.interval), coef, pval("RR_TP_RATIO", RR_TP_RATIO));
    } catch {
      // fail-open — keep the scan-row levels
    }
  }
  const slPct = c.tpMode === "manual" ? c.slPct : c.tpMode === "dyn" && live ? live.slPct : row.slPct;
  const tpPct = c.tpMode === "manual" ? c.tpPct : c.tpMode === "dyn" && live ? live.tpPct : row.tpPct;
  // SL/TP × LEVERAGE (0.2.72) — y het luong regular entry: scale theo lev
  // (manual skip) + mui thanh khoan, R:R giu nguyen.
  // HARD-LIMITS — flip leverage never above HARD_MAX_LEV (p.leverage is also clamped at load/sync)
  const flipLev = clampLev(p.leverage);
  const levScale = c.tpMode === "manual" ? 1 : levNormScale(flipLev);
  const adj = levAdjSlTp(slPct, tpPct, levScale, flipLev);
  let finalSl = adj.slPct;
  let finalTp = adj.tpPct;
  if (finalSl !== slPct || finalTp !== tpPct) {
    console.log(
      `[engine] SL/TP lev-adjust (flip) @ ×${flipLev}: ${slPct}/${tpPct}% → ${finalSl}/${finalTp}% (scale ${levScale.toFixed(2)})`,
    );
  }

  // 3) Risk Officer duyet trade dao chieu — Y HET luong entry (ke ca track record)
  const st = await readAutoState();
  const track =
    st.stats.closed > 0
      ? `${st.stats.wins}W/${st.stats.closed - st.stats.wins}L · win rate ${st.stats.winRate.toFixed(2)}% · net ${st.stats.netPnlPct >= 0 ? "+" : ""}${st.stats.netPnlPct.toFixed(2)}% ROI (${st.stats.closed} paper trades)`
      : undefined;
  const { verdict: lastVerdict, vetoed } = await llmGate(row, to, finalSl, finalTp, track, { isFlip: true, tradeLev: flipLev });
  if (vetoed) {
    v.lastCycleStatus = `flip ${from}→${to} blocked - staying out, will re-check next cycle`;
    return true; // old order DA close — not om chieu old, also not open new
  }

  // 4) open trade nguoc chieu (DB race-safe nhu luong thuong)
  const existing = await db.autoTrade.findFirst({ where: { status: "open", symbol: row.symbol, interval: row.interval, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } });
  if (existing) return true; // watcher/luong different vua open — do not dung enter
  const stNow = await readAutoState();
  const capitalNow = (await getAllFromDB('main').catch(() => null))?.total ?? stNow.capital ?? c.capital; // SYNC-FROM-DB: Total 2243
  // RISK ENVELOPE — flip cam stake DA KEP tran nhu trade thuong (mot nguon)
  const stakeUsed = clampStake(c.riskPct);
  {
    const hard = hardGateFinal(finalSl, finalTp, flipLev, stakeUsed);
    if (hard.length) {
      console.log(`[engine] HARD-LIMITS veto flip ${row.symbol} ${row.interval} — ${hard.join("; ")}`);
      v.lastCycleStatus = `flip ${from}→${to} blocked by hard risk limits: ${hard[0]}`;
      return true; // old order already closed — stay out
    }
  }
  if (stakeUsed < c.riskPct) {
    console.log(`[engine] stake (flip) ${c.riskPct}% → ${stakeUsed}% (cap RISK_MAX_STAKE ${pval("RISK_MAX_STAKE", RISK_MAX_STAKE)}%)`);
  }
  // BRAKE-MAIN — flip cung la entry moi cua so chinh: chiu phanh.
  const { brakeGate } = await import("@/lib/brake");
  const bkFlip = await brakeGate(null);
  if (!bkFlip.allow) { console.log("[brake] PAUSED block flip " + row.symbol + " " + row.interval + " (" + bkFlip.why + ")"); return false; }
  // SINGLE LEDGER (flip): lenh cu da settle o buoc truoc, gio tru stake lenh moi THAT
  // H2 — flip also hoan stake if create fail (same co che voi luong open thuong)
  const SFlip = await stakeFromWallet(stakeUsed * bkFlip.stakeMul); // settleOpen flip -> SFlip
  let createdFlip: Awaited<ReturnType<typeof db.autoTrade.create>>;
  try {
    // dedupe-open: chi 1 lenh open moi symbol
    if ((await db.autoTrade.count({ where: { status: "open", symbol: row.symbol, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } })) > 0) { throw new Error(`dedupe: ${row.symbol} dang co lenh open`); }
    // FIX entry lastPrice 08/12 flip: entry bang lastPrice that
    const lastFlip = await lastPriceOf(row.symbol).catch(() => 0);
    if (lastFlip > 0) {
      if (Math.abs(price - lastFlip) / lastFlip > 0.005) console.log(`[engine] entry lastPrice flip ${row.symbol} mark ${price} -> last ${lastFlip}`);
      price = lastFlip;
    }
    createdFlip = await db.autoTrade.create({
    data: {
      status: "open", // FIX entry-exit lastPrice (flip): entry = lastPrice at flip
      symbol: row.symbol,
      interval: row.interval,
      side: to,
      entryPrice: price,
      slPct: finalSl,
      tpPct: finalTp,
      leverage: flipLev,
      stakePct: stakeUsed,
      prob: row.prob,
      acc: row.acc,
      auc: row.auc,
      score: row.score,
      stakeAmt: SFlip,
      methodId: methodIdOf(methodSnapshot(c, flipLev)),
      // verdict LLM AT FLIP — di kem trade to autopsy doi chieu after this
      llmVerdict: lastVerdict ? lastVerdict.verdict : "unreachable",
      llmReason: lastVerdict?.reasons[0] ? lastVerdict.reasons[0].slice(0, 180) : null,
    },
    });
  } catch (e) {
    // H2 — hoan stake flip when create fail
    await settleToWallet(SFlip, 0).catch((re) =>
      console.error(`[engine] REFUND FAIL after flip create error ${row.symbol} S=${SFlip}: ${re instanceof Error ? re.message : re}`),
    );
    throw e;
  }
  const created = createdFlip;
  const trade = serialize(created);
  mirrorLiveOpen(trade.symbol, trade.side === "SHORT" ? "SHORT" : "LONG", trade.id, flipLev, stakeUsed); // MARK flip: stake ngay
  v.lastCycleStatus = `${trade.symbol} ${trade.interval} ${trade.side} @ ${trade.entryPrice} (flipped from ${from})${stakeUsed < c.riskPct ? ` · stake ${stakeUsed}% (capped below ${c.riskPct}%)` : ""}`;
  warnedOf(trade.id); dcaOf(trade.id, stakeUsed, trade.entryPrice, trade.slPct);
  persistEngine();
  if (tgReady()) {
    const capNote = stakeUsed < c.riskPct ? `🛡 stake ${c.riskPct}% → ${stakeUsed}% (RISK_MAX_STAKE cap)` : "";
    const baseNote =
      c.tpMode === "dyn" && live
        ? `📏 SL/TP dyn = ATR ${live.atrPct.toFixed(2)}% × ${coef} · time ×${live.heatMul.toFixed(2)} · vol ×${live.volMul.toFixed(2)}${levScale < 1 ? ` · lev-norm ×${levScale.toFixed(2)} @ ×${p.leverage}` : ""} → SL ${finalSl}% · TP ${finalTp}% — pair/time/volume measured at FLIP 🔄`
        : finalSl !== slPct || finalTp !== tpPct
          ? `📏 SL/TP capped by liquidation safety @ ×${p.leverage}: ${slPct}/${tpPct}% → ${finalSl}/${finalTp}% (max ${pval("TP_LIQ_SAFE", TP_LIQ_SAFE)}% of the liquidation distance)`
          : "";
    const note = [baseNote, capNote].filter(Boolean).join(" · ") || undefined;
    void logTgOpen(trade.symbol, trade.side, tgSendMessage(
      msgOpen(trade, capitalNow, note, await getWalletSnapshot("main").then((w) => Math.round((w.settled) * 100) / 100).catch(() => undefined), { locked: Math.round((capitalNow * stakeUsed / 100) * 100) / 100, available: Math.round((capitalNow - capitalNow * stakeUsed / 100) * 100) / 100 }),
      "HTML",
    ));
  }
  return true;
}

// ─── DCA rescue — average in + re-anchor SL/TP while the model still confirms ─
//
// The old flow died exactly at the stop and instantly re-entered the same side
// at a worse price (the "SL xong enter lai gia high hon" bleed). Now, when price
// pushes against the position — at 70% of the way to the stop (near) or right
// at it (cross) — and the freshest scan still backs the original side with a
// decisive probability, the engine adds ONE more tranche of the original stake
// instead: entryPrice becomes the notional-weighted average of the tranches,
// and SL/TP re-anchor on that average automatically (they are % distances, the
// absolute levels always derive from entryPrice). Model stale, flipped, in
// the coin-flip band or below the DCA quality floor (AUC 0.6 · ACC 70,
// never looser than the panel's entry floors) → fail-safe: no DCA, the stop
// does its job. Hard caps:
// cfg.dcaMax adds per position; the RISK ENVELOPE total-stake ceiling
// (RISK_MAX_STAKE — 0.2.79) rejects adds that would push the committed
// stake past the roof (averaging down at full size is martingale);
// liquidation is never rescued.

async function dcaRescue(open: AutoTradeRow, price: number, trigger: "near" | "cross" | "tf", preconfirmed?: ScanRow): Promise<boolean> {
  // FIX entry lastPrice 08/12 DCA: tranche DCA bang lastPrice that, khong bang mark
  const lastDca = await lastPriceOf(open.symbol).catch(() => 0);
  if (lastDca > 0) {
    if (Math.abs(price - lastDca) / lastDca > 0.005) console.log(`[engine] DCA lastPrice ${open.symbol} mark ${price} -> last ${lastDca}`);
    price = lastDca;
  }
  const { p, v } = eng();
  const c = p.cfg;
  if (c.dcaMax <= 0) return false;
  const dcaSt = dcaOf(open.id, open.stakePct ?? c.riskPct, open.entryPrice, open.slPct);
  // DCA-BUSY GUARD: mot lan DCA in progress chay (in progress await DB) then nhip watcher/cycle different skip,
  // and bo dem is increase TRUOC await to not ai read gia tri old.
  if ((dcaSt as any).busy) return false;
  if (dcaSt.count >= c.dcaMax) return false;
  // DCA BAD TICK — gia DCA lech >30% so voi entry is tick error (XMR 116 vs 506), not bu
  if (open.entryPrice > 0 && Math.abs(price - open.entryPrice) / open.entryPrice > 0.30) { console.log(`[engine] DCA BAD TICK SKIP ${open.symbol} ${open.interval} price ${price} vs entry ${open.entryPrice}`); return false; }
  // RISK ENVELOPE (0.2.79) — tong stake (already cam + bu) not exceeded tran: bu
  // averaging-down when stake already day is martingale, SL must is lam viec.
  // Dat TRUOC moi check scan/model — phep toan re most and is hard cap.
  const stake0Env = dcaSt.stake0 || open.stakePct || c.riskPct;
  if (!allowDcaAdd(open.stakePct ?? c.riskPct, stake0Env)) {
    console.info(
      `[engine] DCA ${open.symbol} ${open.interval} skipped: total stake ${((open.stakePct ?? c.riskPct) + stake0Env).toFixed(2)}% exceeds cap RISK_MAX_STAKE ${pval("RISK_MAX_STAKE", RISK_MAX_STAKE)}% — let SL do its job`,
    );
    return false;
  }
  // fail-safe: the confirming row must be decisive. Normal rescue: the
  // position's own TF row from the last scan (fresh + same side + outside
  // the coin-flip band). Multi-TF signal add (preconfirmed): the candidate
  // row already passed every cycleTick gate, so it is used as-is.
  let row: ScanRow | undefined = preconfirmed;
  if (!row) {
    const scan = v.scan;
    if (!scan || Date.now() - scan.at > SCAN_TTL) return false;
    row = scan.rows.find((r) => r.symbol === open.symbol && r.interval === open.interval);
    if (!row || row.bias !== open.side || Math.abs(row.prob - 0.5) < pval("NOISE_BAND", NOISE_BAND)) return false;
  }
  // model-quality floor — NGUONG CHUNG (same bo ba voi broadcast gate): model below
  // floors then not bu them — let SL do its job
  if (row.auc < c.minAuc || row.acc < c.minAcc || row.score < c.minScore) {
    console.info(
      `[engine] DCA ${open.symbol} ${open.interval} skip: model degraded AUC ${row.auc.toFixed(2)} / ACC ${row.acc.toFixed(2)}% / score ${row.score.toFixed(2)} below common floor ${c.minAuc.toFixed(2)} / ${c.minAcc.toFixed(2)}% / ${c.minScore} — let SL do its job`,
    );
    return false;
  }

  const stake0 = dcaSt.stake0 || open.stakePct || c.riskPct;
  const tranchePrices = dcaSt.prices.length > 0 ? dcaSt.prices : [open.entryPrice];
  const count = dcaSt.count;
  // 0.2.87 — SUA SAI SO: each bu DCA cam same NOTIONAL (stake0 % von) chu not
  // same luong coin → binh quan gia must is TRUNG BINH DIEU HOA (tong notional
  // chia tong luong = n / Σ(1/pᵢ)), KHONG must trung binh cong. Cong don gian
  // write entry wrong ca hai phia: LONG bu gia low write entry CAO hon that (lai is
  // khoet), SHORT bu gia high write entry CAO hon that (win is phinh, lo is
  // che) — SL/TP re-anchor theo entry wrong theo. Sach trade not DCA → mean thuan.
  const all = [...tranchePrices, price];
  const nAll = all.length;
  const avgEntry =
    Math.round((all.reduce((a, x) => a + (x > 0 ? 1 / x : 0), 0) > 0 ? nAll / all.reduce((a, x) => a + (x > 0 ? 1 / x : 0), 0) : 0) * 1e8) / 1e8;
  const newStakePct = Math.round(((open.stakePct ?? c.riskPct) + stake0) * 100) / 100;
  (dcaSt as any).busy = true;
  dcaSt.count = count + 1; dcaSt.stake0 = stake0; dcaSt.prices = [...tranchePrices, price];
  let SDca = 0;
  try {
    // H3 — DCA cam margin THAT tu ledger: stake tranche bu before when update.
    // Previous here phan bu is margin ao not ton in Locked, close trade only
    // settle stake goc → trade DCA win is cong thua tien, loss not ai chiu lo.
    SDca = await stakeFromWallet(stake0);
    if (!(SDca > 0)) {
      dcaSt.count = count; dcaSt.prices = tranchePrices; // not du Free — hoan tac ca dem + prices, not to gia error dinh avg
      console.info(`[engine] DCA ${open.symbol} ${open.interval} skip: Free insufficient for DCA stake ${stake0}%`);
      return false;
    }
    const updated = await db.autoTrade.update({
      where: { id: open.id },
      data: { entryPrice: avgEntry, stakePct: newStakePct, slPct: Math.round((open.slPct + (c.dcaTp1SlExtra ?? 1)) * 100) / 100, stakeAmt: { increment: SDca } },
    });
    const trade = serialize(updated);
    Object.assign(warnedOf(open.id), { tp: false, sl: false }); // new levels → fresh warns
    if ((p as any).trailById) delete (p as any).trailById[open.id];
    persistEngine();
    v.lastCycleStatus = `${open.symbol} ${open.interval} DCA #${count + 1}/${c.dcaMax} @ ${price}${trigger === "tf" ? " (multi-TF signal add)" : ""}`;
    if (tgReady()) {
      void tgSendMessage(
        msgDca(trade, price, open.entryPrice, { prob: row.prob, auc: row.auc, acc: row.acc }, count + 1, c.dcaMax, trigger === "tf" ? "cross" : trigger),
        "HTML",
      );
    }
    console.log(
      `[engine] DCA ${open.symbol} ${open.interval} #${count + 1}/${c.dcaMax} @ ${price}${trigger === "tf" ? " (multi-TF)" : ""} — avg ${avgEntry}, stake ${newStakePct}%`,
    );
    return true;
  } catch (e) {
    dcaSt.count = count; dcaSt.prices = tranchePrices; // DB error → hoan tac ca dem + prices
    if (SDca > 0) await settleToWallet(SDca, 0).catch((re) => console.error(`[engine] DCA REFUND FAIL ${open.symbol} S=${SDca}: ${re instanceof Error ? re.message : re}`)); // H2 — refund DCA stake on update fail
    console.error(`[engine] DCA failed: ${e instanceof Error ? e.message : e}`);
    return false;
  } finally {
    (dcaSt as any).busy = false;
  }
}

// ─── Trailing stop — dinh gia chay theo, stop bam cach mot khoang ─────────

/** Cap nhat dinh trailing cho vi the in progress open + compute stop current hanh. Tra
 *  { stop: null, hit: false } when trailing tat in cfg. Doi trade (id different)
 *  then tu reset peak = entryPrice. Chi persist when dinh TIEN (LONG gia new
 *  high hon / SHORT low hon) — lui gia not lam stop tuot down.
 *
 *  0.2.63 — TU DE XUAT THEO PAIR × DON BAY × KHUNG GIO: voi each trade, LAN DAU
 *  tien trail-tick thay no (id change), do ATR(14)% above chinh khung giao dich
 *  of trade (fetchKlinesDirect symbol+interval — correct 1 request, only when not yet
 *  has de xuat) roi trailAutoLevels() khoa act/dist rieng, luu in p.trail
 *  (live qua restart). Khoa MOT LAN cho ca doi trade — between trade not dao dong
 *  theo ATR new. Klines error → fallback 2 so thu cong cfg (src "cfg"), not
 *  retry nua in trade that (auto=true block spam Binance each tick 20s). */
async function updateTrail(
  open: AutoTradeRow,
  price: number,
  c: AutoConfig,
): Promise<{ stop: number | null; hit: boolean; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg" }> {
  if (!c.trailOn) return { stop: null, hit: false, act: 0, dist: 0, atrPct: 0, lev: 0, src: "cfg" };
  const tr = trailOf(open.id, open.entryPrice);
  const peak = trailNextPeak(open.side, tr.peak, price);
  if (peak !== tr.peak) {
    tr.peak = peak;
    persistEngine();
  }
  const arm = c.trailRoiArm ?? TRAIL_ROI_ARM;
  const giveback = c.trailRoiGiveback ?? TRAIL_ROI_GIVEBACK;
  const givebackAfter = c.trailRoiGivebackAfterTp1 ?? 2;
  const tp1Done = (open.p1Pct ?? null) != null && (open.tp2Pct ?? null) != null;
  const d = trailRoiDecide({
    side: open.side, entry: open.entryPrice, lev: open.leverage, price, peakPrice: peak,
    arm, giveback, givebackAfter, tp1Done,
  });
  if (d.hit) {
    console.log(`[trail] ${open.symbol} ${open.interval} ${open.side} peakNet ${d.peakNet.toFixed(2)}% stopNet ${(d.stopNet ?? 0).toFixed(2)}% curNet ${d.curNet.toFixed(2)}% tp1 ${tp1Done}`);
  }
  return { stop: d.stopPrice, hit: d.hit, act: arm, dist: d.stopNet ?? 0, atrPct: 0, lev: open.leverage, src: "cfg" };
}

// ─── evalExit — MOT noi cham thoat trade, dung chung watcher + cycle (0.3.3) ──
// Ca hai nhip (watcher 20s + cycle 5m) must cham Y HET nhau, not duong nao
// close before lam hong TP1 partial. Tra ve:
//   { closed, kind } — trade DA close (tp/sl/trail)
//   { tp1: true }    — vua bank TP1, trade chuyen runner phase (still open)
//   { dca: true }    — vua DCA them, avg/SL/TP re-anchor (still open)
//   { pending: true }— SL cho confirm them nhip (wick shallow — "SL non" het)
//   null             — not has gi xay exit
// Runner phase (already bank TP1): SL khoa tai TP1/trail, trail ratchet duoi theo
// toi when het position — KHONG chot cung TP2, KHONG SL goc, KHONG DCA, KHONG
// trailing old: loi already has san, phan con lai only chay loi (0.3.40).
export interface ExitEval {
  closed?: AutoTradeRow | null;
  kind?: "tp" | "sl" | "trail" | "flip";
  /** vua bank TP1 — trade chuyen runner phase (still open) */
  tp1?: boolean;
  /** vua DCA them (avg/SL/TP re-anchor) — trade still open */
  dca?: boolean;
  /** SL cho confirm them nhip (wick shallow) — trade still open */
  pending?: boolean;
}

async function evalExit(open: AutoTradeRow, price: number, lastPrice?: number): Promise<ExitEval | null> {
  // price = mark (trigger). last = lastPrice chup ngay tai tick trigger (1 lan, khong fetch lai in close).
  const markOrig = price;
  const last = lastPrice && lastPrice > 0 ? lastPrice : (await lastPriceOf(open.symbol).catch(() => 0)) || markOrig;
  // BAD TICK SKIP — XMR 25/11: mark 116.1 vs entry 506.91 (-77%) is tick error, not SL/TP/DCA/liq
  // last = lastPrice chup tai tick trigger, tin cay hon mark don le. Lech >20% in 1 tick = tick error.
  if (last > 0 && Math.abs(markOrig - last) / last > 0.20) { console.log(`[engine] BAD TICK SKIP ${open.symbol} ${open.interval} mark ${markOrig} vs last ${last} (entry ${open.entryPrice}) — skip this tick`); return null; }
  // FIX TRX 08/12 cmxeb9nsv: close lastPrice - mark tu klines fallback (Bybit rows=0 -> Bitget) lech 2.66% so voi lastPrice that, trigger TP gia 0.26111 trong khi last 0.26805.
  // Dung lastPrice lam gia quyet dinh cho toan bo evalExit (TP/SL/liq/trail). Mark chi de log.
  const mark = last > 0 ? last : markOrig;
  price = mark;
  if (last > 0 && Math.abs(markOrig - last) / last > 0.005) console.log(`[engine] close lastPrice ${open.symbol} ${open.interval} mark ${markOrig} -> last ${last} (use last for TP/SL/trail decision)`);
  const { p } = eng();
  const c = p.cfg;
  const liq = liquidationHit(open.side, price, open.entryPrice, open.leverage);
  // runner phase = already bank TP1 (p1Pct + tp2Pct nam above ROW — live qua restart,
  // not need engine.json)
  const runner = (open.p1Pct ?? null) != null && (open.tp2Pct ?? null) != null;

  if (runner) {
    if (liq) return { closed: await closeTradeDirect(open.id, last, "sl", last), kind: "sl" };
    const move1x = movePct1x(open.side, open.entryPrice, price);
    // 0.3.40 — BO chot cung TP2: runner to loi chay, trail duoi theo toi when het
    // position (spec user: "TP open rong then trail lai duoi theo tiep cho den when
    // het position"). tp2Pct only con is so tham chieu hien thi.
    // 1 logic trail duy most (trail-roi): after TP1 still qua updateTrail, tp1Done tu nhan.
    const trailD = await updateTrail(open, price, c);
    if (trailD.hit) {
      return { closed: await closeTradeDirect(open.id, trailD.stop ?? last, TRAIL_KIND, trailD.stop ?? last), kind: TRAIL_KIND };
    }
    return null;
  }

  // ── NORMAL PHASE — not yet qua TP1
  // 1) trailing stop old (0.2.61) — bao ve loi TRUOC SL/TP tinh nhu old; when
  //    runner bat then co che this only has vai tro TRUOC TP1 (after TP1 is trail
  //    rieng of runner phia above — BE + ratchet, not dung p.trail nua).
  const trail = await updateTrail(open, price, c);
  if (trail.hit) {
    // 0.3.41 spec user #5: trail hit TRUOC TP1 → close 100% tai stop (not partial).
    // Trail trigger = mark, fill = last (khong fill bang stop)
    return { closed: await closeTradeDirect(open.id, trail.stop ?? last, "trail", trail.stop ?? last), kind: "trail" };
  }
  const kind = slTpHit(open.side, price, open.entryPrice, open.slPct, open.tpPct);
  if (liq) return { closed: await closeTradeDirect(open.id, last, "sl", last), kind: "sl" };
  if (kind === "tp") {
    // 0.3.3 — TP1 PARTIAL → RUNNER ("chot som" het: nua bank, nua chay exit RR high
    // hon — muon RR large not need day TP xa toi muc not con trade nao cham).
    // KHONG arm when already DCA (avg already doi, stake already nhan — chot toan bo nhu old).
    const plan = tp1Plan(c, open.tpPct, open.leverage, dcaOf(open.id).count);
    if (plan) {
      try {
        // p1Pct luu SAU PHI round-trip rieng of phan banked (same settlement
        // 0.2.77 voi closeTradeDirect) — combine luc close exit ROI tong correct.
        const p1Net = Math.round((plan.p1Pct - feeRoi(open.leverage)) * 100) / 100;
        await db.autoTrade.update({
          where: { id: open.id },
          data: { p1Pct: p1Net, p1Share: plan.share, tp2Pct: plan.tp2Pct,  },
        });
        console.log(
          `[engine] TP1 partial ${open.symbol} ${open.interval} — bank ${(plan.share * 100).toFixed(2)}% stake (+${p1Net.toFixed(2)}% ROI after fees) · runner SL locked at TP1 price (${open.tpPct.toFixed(2)}% price) · let profit run with trail`,
        );
        Object.assign(warnedOf(open.id), { tp: false, sl: false });
        slPendingSet(open.id, null);
        persistEngine();
        if (tgReady()) void tgSendMessage(msgTp1(open, price, plan.share, plan.tp2Pct, p1Net, "tp"), "HTML");
        return { tp1: true };
      } catch (e) {
        console.error(`[engine] TP1 partial failed: ${e instanceof Error ? e.message : e} — close all as before`);
      }
    }
    return { closed: await closeTradeDirect(open.id, last, "tp", last), kind: "tp" };
  }
  if (kind === "sl") {
    // last-chance DCA at the stop itself — giu nguyen hanh vi old (uu tien before
    // confirm; never on liquidation — liq already return o above)
    if (await dcaRescue(open, price, "cross")) {
      slPendingSet(open.id, null);
      persistEngine();
      return { dca: true };
    }
    // 0.3.3 — SL CONFIRM: exceeded sau (≥15% be rong stop) close ngay; wick shallow doi
    // nhip ke tiep xac nhan — quet mot nhip roi quay dau not con quet sach stop
    const adverse1x = -movePct1x(open.side, open.entryPrice, price);
    const deep = adverse1x >= Math.abs(open.slPct) * (1 + SL_DEEP_FRAC);
    const step = slConfirmStep(slPendingGet(open.id), open.id, Date.now(), true, deep, c.slConfirmTicks);
    slPendingSet(open.id, step.next);
    persistEngine();
    if (step.close) return { closed: await closeTradeDirect(open.id, last, "sl", last), kind: "sl" };
    if (step.next && Date.now() - step.next.since < 1_000) {
      console.log(
        `[engine] SL confirm ${open.symbol} ${open.interval} — exceeded ${adverse1x.toFixed(2)}% (SL ${Math.abs(open.slPct).toFixed(2)}%)${deep ? " DEEP" : " shallow"}, wait next tick to confirm (slConfirmTicks ${c.slConfirmTicks})`,
      );
    }
    return { pending: true };
  }
  // not cham gi — xoa pending old if con treo
  if (slPendingGet(open.id)) {
    slPendingSet(open.id, null);
    persistEngine();
  }
  return null;
}

// ─── watcher tick — intra-cycle SL/TP/liquidation + near-hit warnings ────────

async function watcherTick(): Promise<void> {
  const { p, v } = eng();
  const c = p.cfg;
  if (!c.on || !p.syncedAt) return;
  try {
    const scan = v.scan;
    if (scan && Date.now() - scan.at <= SCAN_TTL) {
      if (scanPriceWatchAt !== scan.at) {
        scanPriceWatchAt = scan.at;
        attemptedScanPriceCombos.clear();
      }
      const tickers = await getTickers().catch(() => ({}) as Record<string, Ticker>);
      const touchedRow = scan.rows.find((row) => {
        if (!row.scanPrice) return false;
        const key = `${row.symbol}|${row.interval}`;
        const marketPrice = tickers[row.symbol]?.price ?? 0;
        const inRange = marketPrice > 0 && entryPriceDecision(marketPrice, row.scanPrice).kind === "enter";
        if (!inRange) attemptedScanPriceCombos.delete(key);
        return inRange && !attemptedScanPriceCombos.has(key);
      });
      if (touchedRow) {
        attemptedScanPriceCombos.add(`${touchedRow.symbol}|${touchedRow.interval}`);
        void requestCycleTick(true).catch((e) =>
          console.error(`[engine] scan-price entry cycle failed: ${e instanceof Error ? e.stack ?? e.message : e}`),
        );
      }
    }

    const st = await readAutoState();
    // TACH FLASH: watcher book B bo qua lenh flash — flashEngine tu watch rieng.
    const opens = (st.opens ?? (st.open ? [st.open] : [])).filter((o) => !isFlashMethod(o.methodId));
    if (opens.length === 0) return;
    // multi-position: watcher quet TUNG lenh, khong chi lenh dau
    for (const open of opens) {
    const tickerPrice = await lastPriceOf(open.symbol).catch(() => 0); // FILL LIVE: chi lastPrice, khong fallback mark
    // bat wick: lay low/high nen hien tai tu luong live chung (WS), fallback REST 2 nen
    // SHORT: low cham TP + cap nhat peak, high cham SL/trail. LONG nguoc lai.
    let wickLow = 0, wickHigh = 0;
    const tail = getLiveTail(open.symbol, open.interval);
    if (tail && tail.length) {
      const k = tail[tail.length - 1];
      wickLow = k.l; wickHigh = k.h;
    } else {
      try {
        const kl = await fetchKlinesDirect(open.symbol, open.interval, 2);
        const k = kl[kl.length - 1];
        if (k) { wickLow = k.l; wickHigh = k.h; }
      } catch { /* fallback ticker */ }
    }
    // chon gia de cham exit: wick chi phat hien cham, gia cat = SL/TP, khong thi ticker; wick chi dung de cap nhat peak trail
    let price = tickerPrice;
    if (wickLow > 0 && wickHigh > 0) {
      const tpP = open.side === "SHORT" ? open.entryPrice * (1 - Math.abs(open.tpPct) / 100) : open.entryPrice * (1 + Math.abs(open.tpPct) / 100);
      const slP = open.side === "SHORT" ? open.entryPrice * (1 + Math.abs(open.slPct) / 100) : open.entryPrice * (1 - Math.abs(open.slPct) / 100);
      if (open.side === "SHORT" && wickHigh >= slP) price = slP; // wick chi phat hien cham, cat bang SL
      else if (open.side === "LONG" && wickLow <= slP) price = slP; // wick chi phat hien cham, cat bang SL
      else if (open.side === "SHORT" && wickLow <= tpP) price = tpP; // cat bang TP
      else if (open.side === "LONG" && wickHigh >= tpP) price = tpP; // cat bang TP
      else if (open.side === "SHORT") price = Math.min(tickerPrice || wickLow, wickLow); // cap nhat peak trail bang low
      else price = Math.max(tickerPrice || wickHigh, wickHigh);
    }
    if (price <= 0) continue;
    // 0.3.3 — MOT luong cham thoat (trailing / liq / TP1-runner / TP2 / runner-
    // trail / SL-confirm / DCA-at-stop) nam in evalExit — same thuat toan
    // voi cycleTick §1, not duong nao close before lam hong TP1 partial.
    const ex = await evalExit(open, price);
    if (ex?.closed) {
      void notifyClosed(ex.closed);
      // book the fresh entry a few seconds later — same as the client flow
      if (c.on) {
        setTimeout(() => {
          void requestCycleTick().catch((e) =>
            console.error(`[engine] post-close cycle failed: ${e instanceof Error ? e.message : e}`),
          );
        }, 3_000);
      }
      continue;
    }
    if (ex?.tp1 || ex?.dca) continue; // trang thai new already write — nhip ke tiep quan ly tiep
    const runner = (open.p1Pct ?? null) != null;
    if (runner || ex?.pending) continue; // runner: evalExit tu lo near-TP2 · pending: SL already thay, cho nhip ke
    // near-hit warning — once per side per position (normal phase)
    const wNear = warnedOf(open.id);
    const near = nearHit(open.side, price, open.entryPrice, open.slPct, open.tpPct);
    if (near && !wNear[near]) {
      wNear[near] = true;
      persistEngine();
      if (tgReady() && !tgMuted("near")) void tgSendMessage(msgNear(open, price, near), "HTML");
    }
    // price inside the near-SL band and the model still confident → DCA now,
    // before the stop ever fires (the warn above already announced the risk)
    if (near === "sl") await dcaRescue(open, price, "near");
    } // end for opens
  } catch (e) {
    console.error(`[engine] watcher tick failed: ${e instanceof Error ? e.message : e}`);
  }
}

// ─── config sync (the browser pushes its localStorage config here) ───────────

export function syncEngine(input: {
  cfg?: Partial<AutoConfig>;
  settings?: Partial<EngineSettings>;
  pairs?: string[];
  leverage?: number;
  /** 0.2.97 — bat/tat book A / C / D (book B theo cfg.on) */
  books?: { a?: boolean; c?: boolean; d?: boolean };
}): void {
  const { p } = eng();
  if (input.cfg) {
    p.cfg = { ...p.cfg, ...input.cfg };
    // AGENTS — sync tu browser also must qua preset, panel so vo hieu
    p.cfg = applyAgentPreset(p.cfg);
    // 0.2.74: "atr" → "dyn" — tab old con cache gia tri pre-0.2.74 also map
    // thang when sync (mot nguon voi loadAutoConfig/loadEngine)
    p.cfg.tpMode = sanitizeTpMode(p.cfg.tpMode);
    // floors chung — browser gui gi also is kep ve vung hop le (mot nguon voi
    // engine.json/localStorage); migration legacy nam in sanitizeFloors
    Object.assign(p.cfg, sanitizeFloors(p.cfg.minAuc, p.cfg.minAcc, p.cfg.minScore));
        p.cfg = applyAgentPreset(p.cfg); // LOCK preset-last
    p.cfg.runTf = sanitizeRunTf(p.cfg.runTf);
  }
  if (input.settings) p.settings = { ...p.settings, ...input.settings };
  if (Array.isArray(input.pairs)) {
    p.pairs = input.pairs
      .map((s) => String(s).toUpperCase().slice(0, 20))
      .filter((s) => /^[A-Z0-9]{5,20}$/.test(s))
      .filter((s, i, arr) => arr.indexOf(s) === i)
      .slice(0, 200);
    // UNIVERSE MIN - browser sync khong duoc ha watchlist duoi
    // UNIVERSE_MIN_PAIRS (mac dinh 60): gop them pair tu UNIVERSE cho du tran.
    const minPairs = Number(process.env.UNIVERSE_MIN_PAIRS || 60);
    if (minPairs > 0 && p.pairs.length < minPairs) {
      p.pairs = [...new Set([...p.pairs, ...UNIVERSE])];
      console.log(`[engine] universe-min: ${input.pairs.length} pair sync < ${minPairs} -> mo rong ${p.pairs.length} pair (UNIVERSE)`);
    }
  }
  // RISK ENVELOPE (0.2.79) — browser day gi also is tran RISK_MAX_LEV kep lai
  // (mot nguon voi loadEngine; 0 = tat). Vi the in progress open giu leverage luc open.
  if (typeof input.leverage === "number" && input.leverage >= 1) p.leverage = clampLev(input.leverage);
  // 0.2.97 — co chien luoc A/C: tat only ngung open new, exit still chay
  if (input.books && typeof input.books === "object") {
    setBooksFlags(input.books);
    p.books = getBooksFlags();
  }
  p.syncedAt = Date.now();
  // Auto just turned ON (or first sync with Auto already on) → fire the first
  // cycle shortly (mirrors the client's "immediate tick on enable")
  if (p.cfg.on && p.nextCycleAt === 0) p.nextCycleAt = Date.now() + 2_000;
  if (!p.cfg.on) p.nextCycleAt = 0;
  persistEngine();
  console.log(
    `[engine] synced — pairs ${p.pairs.length} · TF ${p.cfg.runTf.join("/")} · floors ${p.cfg.minScore}/${p.cfg.minAuc}/${p.cfg.minAcc} (score/AUC/ACC) · auto ${p.cfg.on ? "ON" : "off"} · broadcast ${p.cfg.broadcast ? "ON" : "off"} · cycle ${p.cfg.cycleMin}m`,
  );
}

// ─── snapshot for GET /api/engine ─────────────────────────────────────────────

export function engineSnapshot(): {
  synced: boolean;
  syncedAt: number | null;
  cfg: AutoConfig;
  /** don bay engine in progress dung (p.leverage — KHONG nam in AutoConfig) */
  leverage: number;
  pairs: number;
  scan: { rows: ScanRow[]; at: number } | null;
  universe: { rows: UniverseRow[]; at: number } | null;
  train: TrainSnapshot;
  bcast: BcastSnapshot;
  cycle: { lastAt: number; status: string; nextAt: number };
  /** 0.3.2 — san chat luong HIEU LUC cycle gan most (DQF tu hoc or cfg panel
   *  when tat/not yet du mau) — panel/tooltip dung correct so engine in progress loc */
  floors: { minScore: number; minAuc: number; minAcc: number; src: "dqf" | "cfg"; why: string; on: boolean };
  /** trailing-stop state of vi the in progress open — kem bo thong so already khoa cho trade
   *  (act/dist/atrPct/lev/src — 0.2.63): panel current correct so engine in progress dung
   *  thay because tu compute tu cfg chung. */
  trail: { id: string; peak: number; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg" } | null;
  llmLast: EnginePersisted["llmLast"];
  jobs: ReturnType<typeof jobViews>;
  workers: { pool: number; bundled: boolean };
  telegram: boolean;
  /** 0.2.97 — co chien luoc A/C/D + trang thai LIVE mirror */
  books: { a: boolean; c: boolean; d: boolean };
  live: { on: boolean; confirmedAt: number | null; keys: boolean; venue: string | null };
  /** 0.2.97 — trang thai book C Wyckoff (breadth %, dong trang thai tick cuoi) */
  wyckoff: { breadth: number | null; status: string; tickAt: number };
  /** tong tin hieu tich luy per combo `SYM|TF` (bang SignalTotal — 0.2.32) */
  signalTotals: Record<string, number>;
  statusLog: EngineVolatile["statusLog"];
  /** trail per-trade `tradeId -> trail` (multi-position) — panel read trails, trail giu lai cho tuong thich old */
  trails: Record<string, any>;
  /** RECONCILE — last READ-ONLY DB↔Binance check (counts only, null until first run) */
  reconcile: ReturnType<typeof lastReconcileView>;
} {
  const { p, v } = eng();
  const status = v.lastCycleStatus.trim();
  const lastStatus = v.statusLog[v.statusLog.length - 1];
  if (status && (lastStatus?.status !== status || lastStatus.at !== v.lastCycleAt)) {
    const kind = /block|veto|no tradeable|price guard|chase guard|cooldown|error|failed|empty|skip|cancel|filtered out|insufficient available margin|already has an open position/i.test(status)
      ? "blocked"
      : "status";
    v.statusLog.push({ at: v.lastCycleAt || Date.now(), status, kind });
    if (v.statusLog.length > 100) v.statusLog.splice(0, v.statusLog.length - 100);
  }
  return {
    ...( { lastGatePass: (v as any).lastGatePass ?? null, lastGateBlock: (v as any).lastGateBlock ?? null } as any ),
    synced: p.syncedAt != null,
    syncedAt: p.syncedAt,
    cfg: p.cfg,
    leverage: p.leverage,
    pairs: p.pairs.length,
    scan: v.scan,
    universe: v.universe,
    train: trainCache ?? { at: 0, total: 0, latest: [] },
    bcast: bcastCache ?? { at: 0, pass: 0, total: 0, cooldown: 0, rows: [] },
    cycle: { lastAt: v.lastCycleAt, status: v.lastCycleStatus, nextAt: p.nextCycleAt },
    statusLog: v.statusLog,
    floors: dqfEffectiveSync(p.cfg),
    trails: (p as any).trailById ?? {},
    trail:
      (() => { const es = Object.entries((p as any).trailById ?? {}); if (!es.length) return null; const [tid, tr] = es[0] as any; return tr.peak > 0 ? { id: tid, peak: tr.peak, act: tr.act, dist: tr.dist, atrPct: tr.atrPct, lev: tr.lev, src: tr.src } : null; })(),
    llmLast: p.llmLast,
    jobs: jobViews(),
    workers: { pool: xgbPoolSize(), bundled: xgbPoolAvailable() },
    telegram: tgReady(),
    books: getBooksFlags(),
    live: { on: p.live.on, confirmedAt: p.live.confirmedAt, keys: !!effectiveKeys(), venue: p.live.venue },
    wyckoff: wyckoffEngineStatus(),
    signalTotals: { ...signalTotals },
    reconcile: lastReconcileView(),
  };
}

// ─── scheduler ────────────────────────────────────────────────────────────────

let started = false;
let leaseRetry: ReturnType<typeof setInterval> | null = null;

// ─── Tu tien hoa (0.2.54) — bridge + lich chay ────────────────────────────────
// Vong khep kin: Strategy Lab + LLM de xuat → backtest klines that → ap ke win
// enter settings → theo doi trade giay that → tu hoan tac if te hon moc. Chi
// tiet thuat toan o evolve.ts; noi this only giu state engine and dat lich.
const evolveBridge: EvolveBridge = {
  settings: () => eng().p.settings,
  universe: () => ({ pairs: eng().p.pairs, runTf: eng().p.cfg.runTf }),
  applyLab: (cfg) => {
    const { p } = eng();
    p.settings = {
      ...p.settings,
      slPct: cfg.slPct,
      tpPct: cfg.tpPct,
      atrKey: cfg.atrKey,
      atrPeriod: Math.round(cfg.atrPeriod),
      smaPeriod: Math.round(cfg.smaPeriod),
      smaFilter: cfg.smaFilter === true,
    };
    persistEngine();
  },
  closedSince: async (at) => {
    const rows = await db.autoTrade.findMany({
      where: { status: "closed", exitTime: { gte: at }, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
      select: { pnlPct: true, leverage: true, exitKind: true },
    });
    const n = rows.length;
    // 0.6.150 — unit fix for evolveWatch: live pnlPct = movePct × lev − feeRoi(lev)
    // (ROI on margin, AFTER fees) while the lab baseline (LabConfig leverage=1,
    // papers.ts has no fee handling) = movePct × 1. Comparing raw pnlPct against
    // the baseline mixes units — at lev 20 every trade carries −2% fee drag alone
    // (0.05×20×2) and price moves are amplified ×20 → false reverts (09/12 window:
    // live −6.299 vs baseline −0.975, but on the same price-move basis live was
    // ≈ −0.215 — BETTER than baseline). Normalize each trade back to the lab
    // basis: movePct = (pnlPct + feeRoi(lev)) / lev.
    const expectancy = n
      ? rows.reduce((s, r) => {
          if (r.exitKind === "cancel_pending") return s; // never opened a position — 0 contribution (unchanged)
          const lev = r.leverage && r.leverage > 0 ? r.leverage : 1;
          return s + ((r.pnlPct ?? 0) + feeRoi(lev)) / lev;
        }, 0) / n
      : 0;
    return { n, expectancy };
  },
  llmEndpoint: () => {
    const { p } = eng();
    const ep = resolveLlmEndpoint({ url: p.cfg.llmUrl, model: p.cfg.llmModel });
    return { url: ep.url, model: ep.model, timeoutMs: LLM_VERDICT_TIMEOUT_MS };
  },
  tg: (html) => {
    if (tgReady()) void tgSendMessage(html, "HTML");
  },
  log: (msg) => console.log(`[evolve] ${msg}`),
};

/** Chay MOT vong tien hoa ngay (nut above /ai + lan dau after boot). */
export async function runEvolveRoundNow(): Promise<{ decision: string; combo: string; note: string }> {
  const out = await evolveRound(evolveBridge);
  console.log(`[evolve] round → ${out.decision}: ${out.note}`);
  return out;
}

/** Quet theo doi after when ap (tu hoan tac if te hon moc). */
export async function runEvolveWatchNow(): Promise<{ decision: string; combo: string; note: string }> {
  const out = await evolveWatch(evolveBridge);
  console.log(`[evolve] watch → ${out.decision}: ${out.note}`);
  return out;
}

/** Thong tin tien hoa cho /api/evolve — kem tien do theo doi. */
export async function getEvolveInfo() {
  return evolveInfo(evolveBridge);
}

/** SET thủ công (nút SET trên /ai Station 7): áp lại cfg snapshot của 1 event
 *  lịch sử evolve qua đúng đường promote (applyLab + log row mới + Telegram). */
export async function setEvolveEvent(input: { at?: string; combo?: string; decision?: string }): Promise<{ ok: boolean; combo: string; note: string }> {
  const out = await evolveSetEvent(input ?? {}, evolveBridge);
  console.log(`[evolve] set → ${out.ok ? "ok" : "fail"}: ${out.note}`);
  return out;
}

/** Idempotent — global flag survives dev-mode module reloads. */
export async function startEngineScheduler(): Promise<void> {
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  // M1 — cross-process lease: only MOT process Node is chay scheduler (pm2
  // cluster / 2 deployment before here = 2 engine open trade trung nhau). Error lease
  // fail-open to deployment don le not mat engine. Chua has lease → thu lai
  // each 30s (leader dead, instance this tiep quan in 1 TTL).
  const held = await holdEngineLease().catch((e) => {
    console.warn(`[engine] lease check failed (fail-open): ${e instanceof Error ? e.message : e}`);
    return true;
  });
  if (!held) {
    if (!leaseRetry) {
      console.log("[engine] another process holds the engine lease — scheduler idle, retrying every 30s");
      leaseRetry = setInterval(() => void startEngineScheduler(), 30_000);
      leaseRetry.unref?.();
    }
    return;
  }
  if (leaseRetry) { clearInterval(leaseRetry); leaseRetry = null; }
  const gg = globalThis as { __elliottEngineSched?: boolean };
  if (started || gg.__elliottEngineSched) return;
  started = true;
  gg.__elliottEngineSched = true;
  // Runtime param overrides (db/params-override.json) — hydrate BEFORE any
  // scheduler tick reads pval(); changing a value on /ai takes effect on the
  // very next tick with no pm2 restart needed.
  try {
    hydrateParams();
  } catch {
    // override unavailable — params.ts defaults keep working
  }
  loadEngine();

  // So C — funnel Wyckoff goc (0.2.97): tick rieng 20 phut above klines ngay, doc
  // lap cycle book B. So A (Vulcan) already tu start o instrumentation luc boot.
  startWyckoffEngine();
  startLiquidEngine([...UNIVERSE]); // D Liquid — SHORT distribution, same Universe voi C

  // train/broadcast-verdict snapshots for GET /api/engine — warm now, refresh every minute
  void trainSnapshot();
  const trainIv = setInterval(() => void trainSnapshot(), 60_000);
  trainIv.unref?.();
  void bcastSnapshot();
  const bcastIv = setInterval(() => void bcastSnapshot(), 60_000);
  bcastIv.unref?.();

  const lastBcast = { bucket: 0 };
  const lastUni = { bucket: 0 };
  // bucket 8h LECH PHA +4h cho tin "QUET LENH · TOP 10" — universe roi 0/8/16h,
  // digest roi 4/12/20h (gio may chu) to hai tin dai not don mot luc
  const lastDigest = { bucket: 0 };
  const lastImprove = { bucket: -1 };
  const lastResolve = { at: 0 };
  // at=0 → luot autopsy bo sung dau tien chay ngay tick dau tien (~15s after boot);
  // after that each luot cach nhau 6h (AUTOPSY_BACKFILL_MS)
  const lastAutopsyBf = { at: 0 };

  const tick = async (): Promise<void> => {
    const { p } = eng();
    // M1 — renew lease each tick (TTL 90s > nhip 60s); mat lease only log, not
    // giet engine (fail-open — truong hop that only xay exit when DB close bang).
    void holdEngineLease().catch(() => {});
    // autopsy backfill — nam TRUOC cong syncedAt: autopsy bo sung only need DB +
    // klines + LLM, not phu thuoc cfg engine sync tu trinh duyet (0.2.33)
    if (Date.now() - lastAutopsyBf.at >= AUTOPSY_BACKFILL_MS) {
      lastAutopsyBf.at = Date.now();
      void autopsyBackfill(3).catch((e) =>
        console.error(`[autopsy] backfill: ${e instanceof Error ? e.message : e}`),
      );
    }
    if (!p.syncedAt) return; // idle until the first browser sync
    // LIVENESS - heartbeat o DAU tick (60s chac chan), doc lap voi do dai 1
    // pass cycle; watchdog dung tin hieu nay thay vi doc do dai pass.
    p.syncedAt = Date.now();
    try {
      // hourly / daily stat digests (marker-guarded inside the lib) — 0.2.35:
      // KHONG con doi cfg.on: thong ke is bao cao, not must phan of auto
      // trading — bat che do Gio/Ngay is chay, auto tat still chay
      if (p.cfg.statHourly || p.cfg.statDaily) {
        await pushAutoDigests({ hourly: p.cfg.statHourly, daily: p.cfg.statDaily }).catch(() => undefined);
      }
      // SCAN-BUCKET-15M — scan refresh + TOP-coin verdicts every 15 min (no TG send)
      const b5 = Math.floor(Date.now() / (15 * 60_000));
      if ((p.cfg.broadcast || p.cfg.on) && b5 !== lastBcast.bucket) {
        lastBcast.bucket = b5;
        await broadcastTick().catch((e) => console.error(`[engine] broadcast tick: ${e instanceof Error ? e.message : e}`));
      }
      // 8h bucket — universe re-rank
      const b8 = Math.floor(Date.now() / UNIVERSE_SCAN_MS);
      if (b8 !== lastUni.bucket) {
        lastUni.bucket = b8;
        if (tgReady() || p.cfg.on) await submitUniverse().promise.catch(() => undefined);
      }
      // 8h bucket lech +4h — tin Telegram "QUET LENH · TOP 10" (0.2.35)
      const d8 = Math.floor((Date.now() - SCAN_DIGEST_OFFSET_MS) / pval("SCAN_DIGEST_EVERY_MS", SCAN_DIGEST_EVERY_MS));
      if (d8 !== lastDigest.bucket) {
        lastDigest.bucket = d8;
        await scanDigestTick().catch((e) => console.error(`[engine] scan digest: ${e instanceof Error ? e.message : e}`));
      }
      // suggestions resolve — every 5 min
      if (Date.now() - lastResolve.at > 5 * 60_000) {
        lastResolve.at = Date.now();
        await resolveTick();
      }

      // 4h bucket - auto-train all (fix: truoc gio train chi bam tay, 20h khong train la chet)
      const bTrain = Math.floor(Date.now() / (4 * 60 * 60_000));
      if ((globalThis as any).__autoTrainBucket !== bTrain) {
        (globalThis as any).__autoTrainBucket = bTrain;
        void submitTrainAll().promise.then((r) => console.log(`[engine] auto-train done ${JSON.stringify(r).slice(0, 200)}`)).catch((e) => console.error(`[engine] auto-train fail: ${e instanceof Error ? e.message : e}`));
      }

      // 6h self-improve agent (P1–P4) — measure methods, tighten/restore gates
      const bImp = Math.floor(Date.now() / (6 * 60 * 60_000));
      if (bImp !== lastImprove.bucket) {
        lastImprove.bucket = bImp;
        try {
          await runAgentTick(p.cfg, p.leverage, (patch) => {
            p.cfg = { ...p.cfg, ...patch };
            // AGENTS — KHONG preset o here: here is self-improve evolve, not must panel
            persistEngine();
          });
        } catch (e) {
          console.error(`[engine] self-improve: ${e instanceof Error ? e.message : e}`);
        }
      }

      // paper-trade cycle due?
      if (p.cfg.on && (p.nextCycleAt <= 0 || Date.now() >= p.nextCycleAt)) {
        p.nextCycleAt = Date.now() + p.cfg.cycleMin * 60_000;
        persistEngine();
        await requestCycleTick();
      }
    } catch (e) {
      console.error(`[engine] tick error: ${e instanceof Error ? e.message : e}`);
    }
  };

  const watcher = (): void => {
    void watcherTick();
  };

  // one visible line per boot — its ABSENCE in server logs means this module
  // never loaded (stale build) and the backend engine is NOT running
  const { p } = eng();
    p.nextCycleAt = 0; // HOT: scan thay dat la tick ngay, khong doi 15m dau
  console.log(
    `[engine] scheduler armed — scan/train/universe/cycle run on the server (synced: ${p.syncedAt ? "yes" : "waiting for first client sync"}, workers: ${xgbPoolAvailable() ? "threads" : "inline fallback"})`,
  );

  const boot = setTimeout(() => {
    void tick();
  }, 15_000);
  boot.unref?.();
  const iv = setInterval(() => void tick(), 60_000);
  iv.unref?.();
  const ivw = setInterval(watcher, 20_000);
  ivw.unref?.();

  // 0.2.54 — nhip tu tien hoa: vong dau after 10 phut boot, after that each
  // EVOLVE_ROUND_MIN phut (mac dinh 6h); theo doi after-ap each 30 phut.
  const evBoot = setTimeout(() => void runEvolveRoundNow(), 10 * 60_000);
  evBoot.unref?.();
  const evIv = setInterval(() => void runEvolveRoundNow(), 6 * 3_600_000);
  evIv.unref?.();
  const evWatchIv = setInterval(() => void runEvolveWatchNow(), 30 * 60_000);
  evWatchIv.unref?.();

  // RECONCILE — READ-ONLY DB(LiveBook) ↔ Binance USDT-M position check every
  // 15 min (first run 2 min after boot). Report + Telegram on state change only;
  // fully isolated: a failure here can never break the engine.
  const reconcileTick = (): void => {
    try {
      void import("./reconcile-run")
        .then((m) => m.runReconcileAndAlert())
        .catch((e) => console.warn(`[reconcile] load failed: ${e instanceof Error ? e.message : String(e)}`));
    } catch {
      /* never break the engine */
    }
  };
  const recBoot = setTimeout(reconcileTick, 2 * 60_000);
  recBoot.unref?.();
  const recIv = setInterval(reconcileTick, 15 * 60_000);
  recIv.unref?.();

  // 0.2.93 — book A (Vulcan/DonchianBreakout port): engine rieng bang VulcanBook,
  // bam klines 15m, KHONG dung chuoi von book B. VULCAN_A=0 to tat.
  try {
    startVulcanEngine([...UNIVERSE]);
  } catch (e) {
    console.error(`[vulcan] failed to start: ${e instanceof Error ? e.message : String(e)}`);
  }
}
import { isPendingExpired, priceTouched } from "@/lib/pending-entry";
import { fillLive, pnlRoiPct } from "@/lib/fill";
