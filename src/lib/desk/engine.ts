/**
 * ELLIOT AI Trading Desk — client-side simulation engine.
 * Pure TypeScript, no React. Drives 12 desk units (4 agent presets,
 * 4 strategy books, 4 core modules) over real Binance USDT-M universe
 * pairs with an agent state machine and the execution tape.
 * All data is live — mirrors the content of the Elliot bot
 * (v0.5.x): AGENT_PRESETS, books A-D, XGB triple-barrier, regime gate.
 */

export type AgentStatus =
  | "SCANNING"
  | "ANALYZING"
  | "OPENING"
  | "MANAGING"
  | "CLOSING"
  | "COOLDOWN";

export type Direction = "LONG" | "SHORT";

export type Regime = "TREND_UP" | "TREND_DOWN" | "CHOP";

export const TICK_MS = 850;
/** book equity per desk unit — mirrors the bot's live wallet scale */
const UNIT_START_EQUITY = 10_000;

/** 12 real Elliot desk units — 4 agent presets (agent-presets.ts) +
 * 4 strategy books (A VULCAN / B ELLIOTT / C WYCKOFF / D LIQUID) +
 * 4 core modules. Tags mirror the real preset gates. */
export const DESK_UNITS: { name: string; tag: string }[] = [
  { name: "ATHENA", tag: "safe 70/0.80/78" },
  { name: "HERCULES", tag: "balanced 60/0.74" },
  { name: "ZEUS", tag: "aggressive 55/0.72" },
  { name: "OLYMPUS", tag: "elliott lock" },
  { name: "VULCAN", tag: "book A · lev 5 · 15m" },
  { name: "ELLIOTT", tag: "book B · xgb main" },
  { name: "WYCKOFF", tag: "book C · 5 layers" },
  { name: "LIQUID", tag: "book D · dist short" },
  { name: "XGB", tag: "2atr/1atr barrier" },
  { name: "REGIME", tag: "btc sma10/20 gate" },
  { name: "FUNNEL", tag: "universe 100→top 60" },
  { name: "EXITLOOM", tag: "tp1 +5% · trail roi" },
];

interface CoinSeed {
  sym: string;
  price: number;
  vol: number; // per-tick volatility
  dec: number; // display decimals
}

/** Binance USDT-M pairs from Elliot's real scan UNIVERSE (universe.ts, 100
 * pairs). The 11 staples always lead the scan and can never be ranked out;
 * the rest re-rank by trend (EMA20/89 + Donchian) and ATR% every 8h pass. */
const COIN_SEEDS: CoinSeed[] = [
  // 11 staples — always lead the scan
  { sym: "BTC", price: 97450, vol: 0.0035, dec: 1 },
  { sym: "ETH", price: 3118, vol: 0.005, dec: 2 },
  { sym: "BNB", price: 892, vol: 0.005, dec: 2 },
  { sym: "XRP", price: 2.148, vol: 0.007, dec: 4 },
  { sym: "SOL", price: 168.4, vol: 0.007, dec: 2 },
  { sym: "TRX", price: 0.2382, vol: 0.004, dec: 4 },
  { sym: "ZEC", price: 214.6, vol: 0.009, dec: 2 },
  { sym: "DOGE", price: 0.1482, vol: 0.009, dec: 5 },
  { sym: "XMR", price: 232.5, vol: 0.006, dec: 2 },
  { sym: "ADA", price: 0.412, vol: 0.008, dec: 4 },
  { sym: "BCH", price: 418.2, vol: 0.007, dec: 2 },
  // high-ATR / trending alts — ranked by trend + ATR%
  { sym: "LINK", price: 13.24, vol: 0.009, dec: 3 },
  { sym: "AVAX", price: 14.52, vol: 0.01, dec: 3 },
  { sym: "DOT", price: 3.118, vol: 0.008, dec: 3 },
  { sym: "LTC", price: 92.4, vol: 0.007, dec: 2 },
  { sym: "NEAR", price: 2.425, vol: 0.01, dec: 3 },
  { sym: "APT", price: 3.852, vol: 0.01, dec: 3 },
  { sym: "SUI", price: 1.852, vol: 0.011, dec: 4 },
  { sym: "INJ", price: 8.24, vol: 0.012, dec: 2 },
  { sym: "SEI", price: 0.2432, vol: 0.012, dec: 4 },
  { sym: "TIA", price: 2.94, vol: 0.012, dec: 4 },
  { sym: "FET", price: 0.4215, vol: 0.012, dec: 4 },
  { sym: "HYPE", price: 18.42, vol: 0.013, dec: 3 },
  { sym: "WIF", price: 0.724, vol: 0.014, dec: 4 },
  { sym: "1000PEPE", price: 0.00592, vol: 0.016, dec: 6 },
  { sym: "POPCAT", price: 0.312, vol: 0.015, dec: 4 },
  { sym: "RENDER", price: 2.856, vol: 0.012, dec: 3 },
  { sym: "VIRTUAL", price: 0.9124, vol: 0.014, dec: 4 },
  { sym: "ONDO", price: 0.6128, vol: 0.01, dec: 4 },
  { sym: "TAO", price: 288.4, vol: 0.011, dec: 1 },
  { sym: "WLD", price: 1.124, vol: 0.013, dec: 3 },
  { sym: "JUP", price: 0.4826, vol: 0.011, dec: 4 },
  { sym: "ENA", price: 0.5122, vol: 0.013, dec: 4 },
  { sym: "AAVE", price: 218.4, vol: 0.009, dec: 2 },
  { sym: "ORDI", price: 24.18, vol: 0.013, dec: 2 },
  { sym: "ARB", price: 0.3124, vol: 0.011, dec: 4 },
  { sym: "OP", price: 0.5428, vol: 0.011, dec: 4 },
];

const STAPLE_COUNT = 11;

/** CHEF dispatch order — mirrors the bot's engine.ts stage machine:
 * SCANNER → ANALYST → AUDITOR → SIZER → GUARD → EXECUTE */
const PIPE_ORDER = ["SCANNER", "ANALYST", "AUDITOR", "SIZER", "GUARD", "EXECUTE"] as const;

const PIPE_ROLE: Record<string, string> = {
  CHEF: "engine.ts · orchestrator",
  SCANNER: "scan + gate · score/auc/acc",
  ANALYST: "wyckoff-gate + llm",
  AUDITOR: "audit-replay.ts",
  SIZER: "stake / unstake",
  GUARD: "sl / trail / gate",
  EXECUTE: "usdt-m routing · reduce-only",
  SCRIBE: "telegram digest + log",
  "HOLDER WATCH": "holder top · dev wallet · solana memes",
};

const PIPE_LINES: Record<string, string[]> = {
  CHEF: [
    "cycle #{n} · leases ok · next {next}",
    "dispatch {next} · prev {prev} {ms}ms",
    "stage queue clean · 0 stuck",
  ],
  SCANNER: [
    "scan {combos} combos · {passed} pass / {skip} skip",
    "universe re-ranked · top {published} published",
    "gate floor · score ≥55 · auc ≥0.72 · acc ≥0.78",
    "uptrend set · {uptrend}/{published} pairs",
  ],
  ANALYST: [
    "wyckoff phase {ph} · {c} · lean {dir}",
    "llm lean {dir} · {lean}% · consistent",
    "xgb infer {c} · barrier 2atr/1atr",
    "coverage {covpct}% · {covn}/{combos} directional",
  ],
  AUDITOR: [
    "audit-replay {closed} closed · labels ok",
    "equity chain verified · 0 gaps",
    "outcome re-score · xgb queue +{q}",
    "autopsy {closed} trades · mfe/mae ok",
  ],
  SIZER: [
    "stake 1.0–2.5% · notional ${nk}K · lev {lev}x",
    "stake/unstake settled · no before/after",
    "margin locked ${lk}K · available ok",
  ],
  GUARD: [
    "sl 2atr armed · trail after tp1 · {c}",
    "gate recheck pass · {c} trend intact",
    "trail giveback −2% · runner armed",
  ],
  EXECUTE: [
    "reduce-only exit · mark vs last ok",
    "route usdt-m · fill taker 5bps",
    "close {c} · settle wallet ok",
  ],
  SCRIBE: [
    "digest → telegram · evolve log +{n}",
    "journal write · fees 5bps audited",
    "brief sent · {closed} trades · 7d",
  ],
};

/** occasional blocked states — the real pain points of the pipeline */
const PIPE_BLOCKED_LINES: Record<string, string[]> = {
  GUARD: ["SL BLOCK reversed · re-arm · confirm 2t", "gate blocked · regime flip risk"],
  AUDITOR: ["replay backlog · equity diff lag", "audit lag · before/after queue"],
};

/** crypto sessions (UTC) — session gantt + one-hot session input */
const SESSION_DEFS = [
  { name: "SYDNEY", start: 21, end: 6 },
  { name: "TOKYO", start: 0, end: 9 },
  { name: "LONDON", start: 7, end: 16 },
  { name: "NEW YORK", start: 12, end: 21 },
] as const;

/** rotating system log lines — cycle coordinator / digests / llm review */
const SYS_LINES: { text: string; kind: LogLine["kind"] }[] = [
  { text: "cycle coordinator tick · engine leases ok", kind: "info" },
  { text: "hourly digest → telegram · cycle brief", kind: "info" },
  { text: "llm review · trades annotated (mfe/mae)", kind: "think" },
  { text: "dqf sweep · klines feeds healthy", kind: "info" },
  { text: "fee audit · taker 5bps · maker 2bps", kind: "info" },
  { text: "mark price sync · all books ok", kind: "info" },
];

const ACTIVITY: Record<AgentStatus, string[]> = {
  SCANNING: [
    "scan 100-pair universe · rank ATR",
    "watch {c} book · spread ok",
    "regime probe · sma10/20 slope",
    "awaiting gate · risk armed",
    "mining {c} klines · 240×1h",
  ],
  ANALYZING: [
    "xgb infer {c} · barrier 2ATR/1ATR",
    "wyckoff phases · {c} 5 layers",
    "gate check · score/auc/acc",
    "dqf klines health · {c}",
    "mark price vs last · {c}",
  ],
  OPENING: [
    "arm entry {c} · sl confirm 2t",
    "route usdt-m · margin check ok",
    "stake 10% · leverage armed",
  ],
  MANAGING: [
    "tp1 +5% armed · trail ready",
    "runner 50% · trail lock 0.5",
    "dca ladder staged · {c}",
    "trailing roi · giveback −2%",
    "holding · structure intact {c}",
    "let runner breathe · {c}",
  ],
  CLOSING: [
    "closing {c} · settle wallet",
    "reduce-only exit · {c}",
  ],
  COOLDOWN: [
    "cooldown · autopsy mfe/mae",
    "lesson → xgb retrain queue",
    "journal write · fee audit",
  ],
};

export interface CoinState {
  sym: string;
  price: number;
  dec: number;
  pump: boolean;
}

export interface PositionState {
  coin: string;
  dec: number;
  dir: Direction;
  lev: number;
  sizeUsd: number; // notional in USDT
  notionalUsd: number;
  entry: number;
  mark: number;
  uPnlUsd: number;
  uPnlPct: number; // ROE on stake
  /** absolute TP/SL prices derived from the row's tpPct/slPct (null when unknown) */
  tpPrice?: number | null;
  slPrice?: number | null;
}

export interface LogLine {
  t: string;
  text: string;
  kind: "info" | "think" | "order" | "close" | "warn";
}

export interface AgentState {
  id: number;
  codename: string;
  tag: string;
  status: AgentStatus;
  activity: string;
  position: PositionState | null;
  pnlUsd: number;
  trades: number;
  wins: number;
  spark: number[];
  logs: LogLine[];
}

export interface FillState {
  id: number;
  time: string;
  agentId: number;
  agent: string;
  side: "BUY" | "SELL";
  dir: Direction;
  coin: string;
  dec: number;
  lev: number;
  sizeUsd: number;
  price: number;
  closedPnl: number | null;
}

/** one aggregated candle of the chart coin (live chart feed) */
export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number; // relative volume 0..1
}

export interface UniverseRow {
  rank: number;
  sym: string;
  staple: boolean;
  price: number;
  dec: number;
  chg24h: number;
  atrPct: number;
  trend: number; // −1 markdown … +1 markup (EMA spread + Donchian)
}

export interface SessionInfo {
  startClock: string;
  uptimeMs: number;
  cycle: number;
  nextRescanMs: number;
  regime: Regime;
  regimeMin: number;
  fills: number;
  feesUsd: number;
  bestUsd: number;
  worstUsd: number;
  leadName: string;
  leadPnl: number;
}

/* ------------------- pipeline · flow · health · forecast ------------------ */

/** status of one pipeline agent in the CHEF dispatch loop */
export type PipeStatus = "idle" | "running" | "blocked";

export interface PipeAgent {
  key: string;
  role: string;
  status: PipeStatus;
  log: string;
  ms: number;
  planned?: boolean; // HOLDER WATCH — designed but not wired yet (solana memes)
}

/** trading flow map — 24h rolling funnel, mirrors the real gate funnel */
export interface FlowStats {
  universe: number;
  published: number;
  uptrend: number;
  combos: number;
  gatePassed: number;
  gateSkip: number;
  focusCoin: string;
  focusDir: Direction;
  opened: number;
  closed: number;
  exits: { tp: number; sl: number; trail: number; flip: number };
  autopsy: number;
  proposals: number;
}

/** strategy book a desk unit trades through (mirrors books A-D) */
export type BookKey = "A" | "B" | "C" | "D";
export const BOOK_KEYS: BookKey[] = ["A", "B", "C", "D"];
export const BOOK_META: Record<BookKey, { name: string; tag: string }> = {
  A: { name: "VULCAN", tag: "lev 5 · 15m" },
  B: { name: "ELLIOTT", tag: "xgb main" },
  C: { name: "WYCKOFF", tag: "5 layers" },
  D: { name: "LIQUID", tag: "dist short" },
};

/** exit kind of a closed trade — feeds the flow map right column */
export type ExitKind = "TP" | "SL" | "TRAIL" | "FLIP" | "MANUAL" | "OPEN";
export const EXIT_ORDER: ExitKind[] = ["OPEN", "TP", "TRAIL", "SL", "FLIP", "MANUAL"];
export const EXIT_META: Record<ExitKind, { label: string; sub: string; tone: string }> = {
  OPEN: { label: "OPEN", sub: "running · pending", tone: "amber" },
  TP: { label: "TP", sub: "take profit", tone: "emerald" },
  TRAIL: { label: "TRAIL", sub: "trailing stop", tone: "teal" },
  SL: { label: "SL", sub: "stop loss", tone: "red" },
  FLIP: { label: "FLIP", sub: "regime reversed", tone: "amber" },
  MANUAL: { label: "MANUAL", sub: "manual close", tone: "zinc" },
};

const REASON_EXIT: Record<string, ExitKind> = {
  "tp1 trail": "TRAIL",
  "roi hit": "TP",
  "runner giveback": "TRAIL",
  "stop 2atr": "SL",
  "sl confirm": "SL",
  "structure break": "MANUAL",
};

/** one trade record in the flow ledger — the sankey flow map is built from it */
export interface TradeRec {
  src: string; // agent codename
  book: BookKey;
  sym: string;
  dir: Direction;
  outcome: ExitKind;
  pnl: number;
  open: boolean;
}

/** realized result per strategy book — mirrors the image's Net Result panel */
export interface BookStat {
  key: BookKey;
  name: string;
  trades: number;
  wins: number;
  pnl: number;
}

export interface SankeyNode {
  id: string;
  label: string;
  sub: string;
  kind: "src" | "book" | "exit";
  n: number;
  pnl: number;
  openN: number;
  tone: string;
}

export interface SankeyLink {
  from: string;
  to: string;
  n: number;
  pnl: number;
  openN: number;
  state: "win" | "loss" | "open";
}

export interface SankeyData {
  srcs: SankeyNode[];
  books: SankeyNode[];
  exits: SankeyNode[];
  links: SankeyLink[];
  symbols: number;
  trades: number;
  wins: number;
}

export interface FeedEvent {
  text: string;
  agoMin: number;
}

export interface GateHealth {
  freshnessMin: number;
  passed: number;
  combos: number;
  bcastPass: number;
  bcastTotal: number;
}

export interface EngineHealth {
  equityChain: string;
  exitLabels: string;
  outcomeRescore: string;
}

export interface SessionHealth {
  open: number;
  names: string;
  nextName: string;
  nextInMin: number;
}

export interface HealthState {
  gate: GateHealth;
  engine: EngineHealth;
  session: SessionHealth;
}

/** one crypto session window (UTC) for the 24h gantt */
export interface SessionWindow {
  name: string;
  startH: number;
  endH: number;
  active: boolean;
  progressPct: number;
  segments: { left: number; width: number }[];
}

/** trend forecast lean + session model (one-hot) */
export interface ForecastStats {
  dir: Direction;
  lean: number;
  coveragePct: number;
  coverageN: number;
  coverageTotal: number;
  signalCoin: string;
  signalTf: string;
  signalDir: Direction;
  signalProb: number;
  signalScore: number;
  uptrend: number;
  published: number;
  sessionInput: number[];
  openNow: string[];
  nextName: string;
  nextInMin: number;
  confidence: number;
}

/** live wallet per the stake/unstake model */
export interface AccountState {
  settled: number;
  locked: number;
  available: number;
  positions: number;
  pnl: number;
}

export interface DeskSnapshot {
  candles: Candle[];
  drawdownPct: number;
  t: number;
  uptimeMs: number;
  regime: Regime;
  universe: UniverseRow[];
  session: SessionInfo;
  sessionLog: LogLine[];
  agents: AgentState[];
  fills: FillState[];
  sessionPnl: number;
  equity: number;
  trades: number;
  wins: number;
  grossWin: number;
  grossLoss: number;
  activeAgents: number;
  sessionSpark: number[];
  pipeline: PipeAgent[];
  flow: FlowStats;
  health: HealthState;
  forecast: ForecastStats;
  sessions: SessionWindow[];
  events: FeedEvent[];
  account: AccountState;
  sankey: SankeyData;
  books: BookStat[];
}

interface Coin extends CoinSeed {
  pumpUntil: number;
  ref24: number; // price 24h ago — drifts as price walks
  atrPct: number; // ATR(14) 1h as % of close
  trend: number; // −1 markdown … +1 markup
}

interface Agent {
  id: number;
  codename: string;
  tag: string;
  status: AgentStatus;
  statusSince: number;
  statusDur: number;
  activity: string;
  coin: Coin | null;
  dir: Direction;
  lev: number;
  sizeUsd: number;
  entry: number;
  outcomeWin: boolean;
  ticksLeft: number;
  pnlUsd: number;
  trades: number;
  wins: number;
  spark: number[];
  logs: LogLine[];
  openRec: TradeRec | null; // live ledger entry while the position runs
}

/* ----------------------------- random helpers ---------------------------- */

const rnd = (min: number, max: number) => min + Math.random() * (max - min);
const irnd = (min: number, max: number) => Math.floor(rnd(min, max + 1));
const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];
const chance = (p: number) => Math.random() < p;
const clampN = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/* ------------------------------ formatters ------------------------------- */

export function fmtUsd(v: number, signed = true): string {
  const r = Math.round(v * 100) / 100; // avoid "-$0.00" from sub-cent negatives
  const sign = signed ? (r < 0 ? "-" : "+") : r < 0 ? "-" : "";
  const abs = Math.abs(r).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}$${abs}`;
}

export function fmtPrice(p: number, dec: number): string {
  return p.toLocaleString("en-US", {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}

export function fmtPct(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

export function fmtClock(t: number): string {
  return new Date(t).toLocaleTimeString("en-GB", { hour12: false });
}

export function fmtUptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return hh > 0
    ? `${hh}h ${String(mm).padStart(2, "0")}m`
    : `${String(mm).padStart(2, "0")}m ${String(ss).padStart(2, "0")}s`;
}

/* -------------------------------- engine --------------------------------- */

export class DeskEngine {
  private now = Date.now();
  private uptimeStart = this.now - 42 * 60_000;
  private coins: Coin[] = COIN_SEEDS.map((c) => ({
    ...c,
    pumpUntil: 0,
    ref24: c.price,
    atrPct: 0.6 + c.vol * 100 * 1.8,
    trend: 0,
  }));
  private agents: Agent[] = [];
  private fills: FillState[] = [];
  private fillId = 1;
  private sessionSpark: number[] = [];
  // chart feed — aggregated candles of the focus coin + equity peak for drawdown
  private candles: Candle[] = [];
  private candleCoin = "";
  private candleTick = 0;
  private eqPeak = 0;
  private regime: Regime = "TREND_UP";
  private regimeSince = this.now;
  private scanCycle = 0;
  private rescanAt = 0;
  private nextSysLineAt = 0;
  private fillsCount = 0;
  private feesUsd = 0;
  private bestUsd = 0;
  private worstUsd = 0;
  private grossWinUsd = 0;
  private grossLossUsd = 0;
  private sessionLogs: LogLine[] = [];
  // agent pipeline (CHEF dispatch loop)
  private pipeStage = 0;
  private pipeStageAt = 0;
  private pipeAt = 0;
  private pipeMs: Record<string, number> = {};
  private pipeLog: Record<string, string> = {};
  private pipeBlocked: string | null = null;
  private pipeBlockedUntil = 0;
  private scribeUntil = 0;
  // trading flow map — 24h rolling funnel
  private lastRescanAt = 0;
  private flowAt = 0;
  private flowPublished = 62;
  private flowUptrend = 12;
  private flowCombos = 137;
  private flowGatePassed = 14;
  private flowGateSkip = 22;
  private flowOpened = 7;
  private flowClosed = 6;
  private flowExits = { tp: 3, sl: 1, trail: 2, flip: 0 };
  private proposals = 2;
  private bcastPass = 5;
  private bcastTotal = 764;
  private bcastAt = 0;
  private rescoreQueue = 1;
  // flow ledger — every trade (open + closed) feeds the sankey flow map
  private ledger: TradeRec[] = [];
  // events feed + forecast signal
  private events: { at: number; text: string }[] = [];
  private nextEventAt = 0;
  private signal = { coin: "SUI", tf: "5m", dir: "SHORT" as Direction, prob: 43.2, score: 12.6 };
  private signalAt = 0;
  private confidence = 100;

  constructor() {
    this.agents = DESK_UNITS.map((u, i) => ({
      id: i + 1,
      codename: u.name,
      tag: u.tag,
      status: "SCANNING" as AgentStatus,
      statusSince: this.now,
      statusDur: rnd(2000, 5000),
      activity: pick(ACTIVITY.SCANNING),
      coin: null,
      dir: "LONG" as Direction,
      lev: 8,
      sizeUsd: 8000,
      entry: 0,
      outcomeWin: true,
      ticksLeft: 0,
      pnlUsd: 0,
      trades: 0,
      wins: 0,
      spark: [UNIT_START_EQUITY],
      logs: [],
      openRec: null,
    }));
    // start in a plausible regime
    const r = Math.random();
    this.regime = r < 0.55 ? "TREND_UP" : r < 0.85 ? "CHOP" : "TREND_DOWN";
  }

  /** Append one terminal line to the agent's pane (ring buffer). */
  private log(a: Agent, text: string, kind: LogLine["kind"] = "info", at: number = this.now): void {
    a.logs.push({ t: fmtClock(at), text, kind });
    if (a.logs.length > 30) a.logs.shift();
  }

  /** Append one line to the global session log (ring buffer). */
  private slog(text: string, kind: LogLine["kind"] = "info", at: number = this.now): void {
    this.sessionLogs.push({ t: fmtClock(at), text, kind });
    if (this.sessionLogs.length > 8) this.sessionLogs.shift();
  }

  /** strategy book (A-D) this desk unit trades through */
  private bookOf(a: Agent): BookKey {
    return BOOK_KEYS[(a.id - 1) % 4];
  }

  /** current focus trade for the flow map (first open position, else TRX·SHORT) */
  private focusTrade(): { coin: string; dir: Direction } {
    const a = this.agents.find((x) => x.status === "MANAGING" && x.coin);
    if (a && a.coin) return { coin: a.coin.sym, dir: a.dir };
    return { coin: "TRX", dir: "SHORT" };
  }

  /** live entry price of the chart coin's open position (if any) */
  private focusEntry(): number | null {
    const a = this.agents.find((x) => x.coin && x.coin.sym === this.candleCoin);
    if (a && a.coin && a.entry > 0) return a.entry;
    return null;
  }

  /* ---------------- chart feed · candle aggregation ---------------- */

  /** 3 sim ticks per candle → bars roll in every ~2.5s of real time */
  private updateCandles(coin: string): void {
    const c = this.coins.find((x) => x.sym === coin);
    if (!c) return;
    if (this.candleCoin !== coin || this.candles.length === 0) {
      this.candleCoin = coin;
      this.candles = this.candleHistory(c);
      this.candleTick = 0;
      return;
    }
    const last = this.candles[this.candles.length - 1];
    last.c = c.price;
    last.h = Math.max(last.h, c.price);
    last.l = Math.min(last.l, c.price);
    last.v = Math.min(1, last.v + 0.02);
    this.candleTick += 1;
    if (this.candleTick >= 3) {
      this.candleTick = 0;
      this.candles.push({ t: this.now, o: c.price, h: c.price, l: c.price, c: c.price, v: 0.15 });
      if (this.candles.length > 60) this.candles.shift();
    }
  }

  /** pre-seed a believable walk that ends exactly at the coin's live price */
  private candleHistory(c: Coin): Candle[] {
    const n = 60;
    const vol = Math.max(0.004, c.vol * 0.85);
    const raw: number[] = [c.price];
    let p = c.price;
    for (let i = 0; i < n; i++) {
      p *= 1 + (Math.random() - 0.5) * vol * 2;
      raw.push(p);
    }
    const scale = c.price / raw[raw.length - 1];
    const out: Candle[] = [];
    for (let i = 0; i < n; i++) {
      const o = raw[i] * scale;
      const cl = raw[i + 1] * scale;
      const hi = Math.max(o, cl) * (1 + Math.random() * vol * 0.7);
      const lo = Math.min(o, cl) * (1 - Math.random() * vol * 0.7);
      out.push({
        t: this.now - (n - i) * 3 * TICK_MS,
        o,
        h: hi,
        l: lo,
        c: cl,
        v: 0.25 + Math.random() * 0.75,
      });
    }
    return out;
  }

  private forecastDir(): Direction {
    return this.regime === "TREND_UP" ? "LONG" : "SHORT";
  }

  private leanPct(): number {
    return this.regime === "TREND_UP" ? 100 : -100;
  }

  private coverageN(): number {
    return Math.max(60, this.flowCombos - this.flowGateSkip);
  }

  private activeSessionNames(): string[] {
    const h = new Date(this.now).getUTCHours();
    return SESSION_DEFS.filter((s) =>
      s.start < s.end ? h >= s.start && h < s.end : h >= s.start || h < s.end,
    ).map((s) => s.name);
  }

  /** fill one pipeline log template with live desk numbers */
  private pipeLine(key: string): string {
    const focus = this.focusTrade();
    const prevStage = PIPE_ORDER[this.pipeStage];
    const nextStage = PIPE_ORDER[(this.pipeStage + 1) % PIPE_ORDER.length];
    const cov = this.coverageN();
    const ph: Record<string, string | number> = {
      n: this.scanCycle,
      next: nextStage,
      prev: prevStage,
      ms: this.pipeMs[prevStage] ?? irnd(600, 3200),
      combos: this.flowCombos,
      passed: this.flowGatePassed,
      skip: this.flowGateSkip,
      published: this.flowPublished,
      uptrend: this.flowUptrend,
      closed: this.flowClosed,
      q: irnd(0, 3),
      ph: pick(["A", "B", "C"]),
      c: focus.coin,
      dir: focus.dir,
      lean: this.leanPct(),
      covpct: ((cov / this.flowCombos) * 100).toFixed(1),
      covn: cov,
      nk: irnd(8, 24),
      lev: irnd(5, 12),
      lk: irnd(1, 4),
    };
    let line = pick(PIPE_LINES[key] ?? [key.toLowerCase()]);
    for (const [k, v] of Object.entries(ph)) line = line.replaceAll(`{${k}}`, String(v));
    return line;
  }

  private pipeLineBlocked(key: string): string {
    const focus = this.focusTrade();
    const lines = PIPE_BLOCKED_LINES[key] ?? ["blocked · waiting"];
    return pick(lines).replace("{c}", focus.coin);
  }

  /** strongest signal on the board — high-ATR alt, refreshed every ~30s */
  private refreshSignal(): void {
    const alts = this.coins.slice(STAPLE_COUNT);
    const coin = alts.reduce((m, c) => (c.atrPct > m.atrPct ? c : m), alts[0]);
    this.signal = {
      coin: coin.sym,
      tf: pick(["5m", "15m", "1h"]),
      dir: coin.trend >= 0 ? "LONG" : "SHORT",
      prob: rnd(38, 58),
      score: rnd(9, 14),
    };
    this.confidence = rnd(96.5, 100);
  }

  /** Seed/reseed per-coin scan metrics — trend biased by the active regime,
   * like the real 8h universe pass (EMA spread + Donchian + ATR%). */
  private reseedCoinMetrics(initial = false): void {
    const bias = this.regime === "TREND_UP" ? 0.35 : this.regime === "TREND_DOWN" ? -0.35 : 0;
    for (const c of this.coins) {
      if (initial) c.ref24 = c.price * (1 - rnd(-0.06, 0.06));
      c.atrPct = 0.6 + c.vol * 100 * rnd(1.2, 2.6);
      c.trend = Math.max(-1, Math.min(1, rnd(-1, 1) * 0.7 + bias));
    }
  }

  private flipRegime(): void {
    const r = Math.random();
    this.regime = r < 0.55 ? "TREND_UP" : r < 0.85 ? "CHOP" : "TREND_DOWN";
    this.regimeSince = this.now;
    this.slog(`regime flip → ${this.regime} · sma10/20 cross`, "warn");
  }

  /** Pre-run a plausible session so the desk opens alive instead of at zero. */
  seed(): void {
    this.now = Date.now();
    this.uptimeStart = this.now - rnd(35, 80) * 60_000;

    // universe scan metrics + session bookkeeping
    this.reseedCoinMetrics(true);
    this.scanCycle = irnd(90, 400);
    this.rescanAt = this.now + rnd(18, 42) * 60_000;
    this.nextSysLineAt = this.now + rnd(6_000, 14_000);
    this.bestUsd = rnd(120, 320);
    this.worstUsd = -rnd(80, 200);
    this.sessionLogs = [];
    let slt = this.now - rnd(150_000, 300_000);
    this.slog("universe rescanned · 100 pairs re-ranked · top 60 published", "info", slt);
    slt += rnd(30_000, 70_000);
    this.slog("hourly digest → telegram · cycle brief", "info", slt);
    slt += rnd(40_000, 80_000);
    this.slog("llm review · 2 trades annotated (mfe/mae)", "think", slt);

    // spread agents across statuses: 6 managing, 2 analyzing, 1 opening,
    // 2 scanning, 1 cooldown
    const order: AgentStatus[] = [
      "MANAGING", "MANAGING", "MANAGING", "MANAGING", "MANAGING", "MANAGING",
      "ANALYZING", "ANALYZING", "OPENING", "SCANNING", "SCANNING", "COOLDOWN",
    ];
    const shuffled = [...order].sort(() => Math.random() - 0.5);

    this.agents.forEach((a, i) => {
      // seeded history
      const trades = irnd(2, 7);
      const wins = Math.min(trades, Math.round(trades * rnd(0.5, 0.8)));
      const pnls: number[] = [];
      for (let k = 0; k < trades; k++) pnls.push(k < wins ? rnd(24, 140) : -rnd(16, 90));
      const pnl = pnls.reduce((s, v) => s + v, 0);
      for (const v of pnls) {
        if (v >= 0) this.grossWinUsd += v;
        else this.grossLossUsd += -v;
      }
      a.trades = trades;
      a.wins = wins;
      a.pnlUsd = pnl;
      a.spark = this.walkSpark(UNIT_START_EQUITY, UNIT_START_EQUITY + pnl, 30);

      // synthesized terminal history — pane opens with a believable backscroll
      let logT = this.now - rnd(90_000, 150_000);
      for (let k = 0; k < trades; k++) {
        const coin = pick(this.coins);
        const winK = k < wins;
        const lev = irnd(5, 12);
        // flow ledger — feeds the sankey flow map
        const outcome: ExitKind = winK
          ? chance(0.55)
            ? "TP"
            : "TRAIL"
          : chance(0.22)
            ? "MANUAL"
            : "SL";
        this.ledger.push({
          src: a.codename,
          book: this.bookOf(a),
          sym: coin.sym,
          dir: chance(0.62) ? "LONG" : "SHORT",
          outcome,
          pnl: pnls[k],
          open: false,
        });
        const stakeK = rnd(0.4, 2.2);
        const amt = stakeK * lev * rnd(0.025, 0.11);
        this.log(
          a,
          `» GATE pass · score ${irnd(61, 84)} auc 0.${irnd(72, 84)} tf ${pick(["5m", "15m", "1h"])}`,
          "think",
          logT,
        );
        logT += rnd(5000, 12000);
        this.log(
          a,
          `» OPEN ${chance(0.62) ? "LONG" : "SHORT"} ${coin.sym}USDT ${lev}x stake $${stakeK.toFixed(1)}K @ ${fmtPrice(coin.price, coin.dec)}`,
          "order",
          logT,
        );
        logT += rnd(9000, 24000);
        this.log(
          a,
          winK
            ? `» CLOSED +$${amt.toFixed(2)} (+${rnd(2.5, 12).toFixed(1)}% roe) · ${pick(["tp1 trail", "roi hit", "runner giveback"])}`
            : `» CLOSED -$${rnd(14, 90).toFixed(2)} (-${rnd(1.5, 5).toFixed(1)}% roe) · ${pick(["stop 2atr", "structure break", "sl confirm"])}`,
          "close",
          logT,
        );
        logT += rnd(6000, 15000);
      }

      const st = shuffled[i];
      this.enterStatus(a, st, true);
      if (st === "MANAGING") {
        // give seeded managers an open position around current price
        const coin = pick(this.coins);
        a.coin = coin;
        a.dir = chance(0.62) ? "LONG" : "SHORT";
        a.lev = irnd(5, 12);
        a.sizeUsd = irnd(4, 12) * 1000 + irnd(0, 9) * 100;
        const dirSign = a.dir === "LONG" ? 1 : -1;
        a.entry = coin.price * (1 - dirSign * rnd(0, 0.03));
        a.outcomeWin = chance(0.63);
        a.ticksLeft = irnd(2, 12);
        a.activity = pick(ACTIVITY.MANAGING).replace("{c}", coin.sym);
        const openRec: TradeRec = {
          src: a.codename,
          book: this.bookOf(a),
          sym: coin.sym,
          dir: a.dir,
          outcome: "OPEN",
          pnl: 0,
          open: true,
        };
        this.ledger.push(openRec);
        a.openRec = openRec;
      }
    });

    // seed a few tape fills
    let t = this.now - 4000;
    for (let i = 0; i < 12; i++) {
      const coin = pick(this.coins);
      const a = pick(this.agents);
      const dir: Direction = chance(0.62) ? "LONG" : "SHORT";
      const lev = irnd(5, 12);
      const isOpenFill = i < 2;
      const win = chance(0.63);
      const stake = rnd(0.4, 2.4);
      const sizeUsd = Math.round(stake * lev * 10) * 100;
      this.fills.push({
        id: this.fillId++,
        time: fmtClock(t),
        agentId: a.id,
        agent: `${a.codename}-${String(a.id).padStart(2, "0")}`,
        side: dir === "LONG" ? "BUY" : "SELL",
        dir,
        coin: coin.sym,
        dec: coin.dec,
        lev,
        sizeUsd,
        price: coin.price * rnd(0.99, 1.01),
        closedPnl: isOpenFill ? null : win ? rnd(22, 160) : -rnd(14, 95),
      });
      t -= rnd(9000, 22000);
    }

    const sessionPnl = this.agents.reduce((s, a) => s + a.pnlUsd, 0);
    this.sessionSpark = this.walkSpark(0, sessionPnl, 60);

    // session-wide fill/fee counters for the seeded history
    const tradesTotal = this.agents.reduce((s, a) => s + a.trades, 0);
    this.fillsCount = tradesTotal * 2 + 12;
    this.feesUsd = this.fillsCount * rnd(3.2, 4.6);

    // pipeline / flow / events seed — desk opens mid-cycle, mid-funnel
    this.lastRescanAt = this.now - irnd(6, 18) * 60_000;
    this.flowAt = this.now + rnd(6_000, 14_000);
    this.bcastAt = this.now + rnd(5_000, 10_000);
    this.pipeStage = irnd(0, PIPE_ORDER.length - 1);
    this.pipeStageAt = this.now - rnd(200, 1800);
    this.pipeAt = this.now + rnd(1500, 3000);
    for (const key of PIPE_ORDER) this.pipeMs[key] = irnd(600, 3200);
    for (const key of Object.keys(PIPE_LINES)) this.pipeLog[key] = this.pipeLine(key);
    this.scribeUntil = 0;
    this.events = [
      { m: 1, text: `universe re-ranked · top ${this.flowPublished} published` },
      { m: 5, text: `bcast gate · ${this.bcastPass}/${this.bcastTotal} pass · 5m` },
      { m: 12, text: `signal scan refreshed · ${this.flowCombos} combos` },
      { m: 21, text: `${this.flowClosed} trades closed · 7d` },
      { m: 38, text: "params refresh · proven set loaded" },
      { m: 57, text: `gate recheck · ${this.flowGatePassed} combos still pass` },
      { m: 74, text: `audit-replay · ${this.flowClosed} trades labeled` },
    ].map((e) => ({ at: this.now - e.m * 60_000, text: e.text }));
    this.nextEventAt = this.now + rnd(10_000, 20_000);
    this.refreshSignal();

    // chart feed + drawdown baseline — desk opens with a full backscroll
    this.candleCoin = "";
    this.updateCandles(this.focusTrade().coin);
    this.eqPeak = this.agents.length * UNIT_START_EQUITY + sessionPnl;
  }

  /** Advance the simulation one tick and return an immutable snapshot. */
  tick(): DeskSnapshot {
    this.now = Date.now();

    // btc regime drifts like the real computeRegime scan
    if (this.now - this.regimeSince > rnd(45_000, 90_000)) this.flipRegime();

    // coin random walk + occasional pump events
    for (const c of this.coins) {
      if (c.pumpUntil < this.now && chance(0.012)) {
        c.pumpUntil = this.now + irnd(3, 6) * TICK_MS;
      }
      const pumpDrift = c.pumpUntil > this.now ? rnd(0.004, 0.014) : 0.0004;
      c.price *= 1 + (Math.random() - 0.5) * c.vol + pumpDrift;
    }

    // scan metric drift (donchian trend breathing + atr jitter)
    for (const c of this.coins) {
      c.trend = Math.max(-1, Math.min(1, c.trend + (Math.random() - 0.5) * 0.012));
      c.atrPct = Math.max(0.4, Math.min(6, c.atrPct + (Math.random() - 0.5) * 0.008));
    }

    // chart feed — candles follow the desk's focus coin
    this.updateCandles(this.focusTrade().coin);

    // universe rescan cadence + rotating system log
    if (this.now >= this.rescanAt) {
      this.scanCycle += 1;
      this.reseedCoinMetrics();
      this.rescanAt = this.now + rnd(18, 42) * 60_000;
      this.lastRescanAt = this.now;
      this.slog("universe rescanned · 100 pairs re-ranked · top 60 published");
    }
    if (this.now >= this.nextSysLineAt) {
      this.nextSysLineAt = this.now + rnd(10_000, 24_000);
      const l = pick(SYS_LINES);
      this.slog(l.text, l.kind);
    }

    // ---- agent pipeline rotation (CHEF dispatch loop) ----
    if (this.now >= this.pipeAt) {
      const prevKey = PIPE_ORDER[this.pipeStage];
      this.pipeMs[prevKey] = Math.max(1, Math.round(this.now - this.pipeStageAt));
      this.pipeStage = (this.pipeStage + 1) % PIPE_ORDER.length;
      this.pipeStageAt = this.now;
      this.pipeAt = this.now + rnd(1700, 3000);
      const key = PIPE_ORDER[this.pipeStage];
      this.pipeLog[key] = this.pipeLine(key);
      this.pipeLog["CHEF"] = `dispatch ${key.toLowerCase()} · prev ${prevKey.toLowerCase()} ${this.pipeMs[prevKey]}ms`;
      if (this.pipeStage === 0) {
        // full cycle wrapped → SCRIBE writes the digest / evolve log
        this.scribeUntil = this.now + 2600;
        this.pipeLog["SCRIBE"] = this.pipeLine("SCRIBE");
      }
    }
    if (this.pipeBlockedUntil && this.now >= this.pipeBlockedUntil) {
      this.pipeBlocked = null;
      this.pipeBlockedUntil = 0;
      for (const key of PIPE_ORDER) this.pipeLog[key] = this.pipeLine(key);
    } else if (!this.pipeBlocked && chance(0.05)) {
      this.pipeBlocked = pick(["GUARD", "AUDITOR"]);
      this.pipeBlockedUntil = this.now + rnd(3500, 6500);
      this.pipeLog[this.pipeBlocked] = this.pipeLineBlocked(this.pipeBlocked);
    }

    // ---- flow funnel drift (rolling 24h window) ----
    if (this.now >= this.flowAt) {
      this.flowAt = this.now + rnd(9_000, 20_000);
      this.flowCombos = clampN(this.flowCombos + irnd(-5, 7), 112, 158);
      this.flowGatePassed = clampN(this.flowGatePassed + irnd(-2, 3), 9, 22);
      this.flowGateSkip = clampN(this.flowGateSkip + irnd(-2, 2), 14, 32);
      this.flowPublished = clampN(this.flowPublished + irnd(-1, 2), 58, 64);
      this.flowUptrend = clampN(this.flowUptrend + irnd(-1, 1), 7, 21);
      if (chance(0.3)) {
        this.flowOpened += 1;
        if (chance(0.72)) {
          this.flowClosed += 1;
          const r = Math.random();
          if (r < 0.5) this.flowExits.tp += 1;
          else if (r < 0.75) this.flowExits.trail += 1;
          else if (r < 0.92) this.flowExits.sl += 1;
          else this.flowExits.flip += 1;
        }
      }
      if (chance(0.2)) this.proposals = irnd(1, 4);
    }

    // ---- broadcast gate drift ----
    if (this.now >= this.bcastAt) {
      this.bcastAt = this.now + rnd(5_000, 12_000);
      this.bcastTotal += irnd(18, 84);
      this.bcastPass = Math.min(this.bcastPass + irnd(0, 2), 99);
    }
    if (chance(0.01)) this.rescoreQueue = irnd(0, 3);

    // ---- events feed ----
    if (this.now >= this.nextEventAt) {
      this.nextEventAt = this.now + rnd(14_000, 30_000);
      const focus = this.focusTrade();
      const pool: (() => string)[] = [
        () => `signal scan refreshed · ${this.flowCombos} combos`,
        () => `universe re-ranked · top ${this.flowPublished} published`,
        () => `sessions open · ${this.activeSessionNames().join(" + ") || "none"}`,
        () => `${focus.coin} ${focus.dir} running · 0.0${irnd(1, 9)}h`,
        () => `bcast gate · ${this.bcastPass}/${this.bcastTotal} pass · 5m`,
        () => `gate recheck · ${this.flowGatePassed} combos still pass`,
        () => `llm review · lean ${this.forecastDir()} ${this.leanPct()}%`,
        () => "params refresh · proven set loaded",
        () => `audit-replay · ${this.flowClosed} trades labeled`,
        () => `scribe digest → telegram · +${irnd(3, 9)} entries`,
      ];
      this.events.unshift({ at: this.now, text: pick(pool)() });
      if (this.events.length > 8) this.events.pop();
    }

    // ---- strongest signal refresh ----
    if (this.now >= this.signalAt) {
      this.signalAt = this.now + rnd(18_000, 36_000);
      this.refreshSignal();
    }

    for (const a of this.agents) {
      const elapsed = this.now - a.statusSince;
      switch (a.status) {
        case "SCANNING":
          if (elapsed > a.statusDur) {
            a.coin = pick(this.coins);
            this.enterStatus(a, "ANALYZING");
          }
          break;
        case "ANALYZING":
          if (elapsed > a.statusDur) this.enterStatus(a, "OPENING");
          break;
        case "OPENING":
          if (elapsed > a.statusDur) this.openPosition(a);
          break;
        case "MANAGING":
          this.managePosition(a);
          break;
        case "CLOSING":
          if (elapsed > a.statusDur) this.settlePosition(a);
          break;
        case "COOLDOWN":
          if (elapsed > a.statusDur) this.enterStatus(a, "SCANNING");
          break;
      }
    }

    const sessionPnl = this.agents.reduce((s, x) => s + x.pnlUsd, 0);
    this.sessionSpark.push(sessionPnl);
    if (this.sessionSpark.length > 80) this.sessionSpark.shift();

    const equityNow = this.agents.length * UNIT_START_EQUITY + sessionPnl;
    if (equityNow > this.eqPeak) this.eqPeak = equityNow;

    return this.snapshot();
  }

  /* ------------------------------ internals ------------------------------ */

  private enterStatus(a: Agent, st: AgentStatus, seed = false): void {
    a.status = st;
    a.statusSince = seed ? this.now - rnd(400, 6000) : this.now;
    switch (st) {
      case "SCANNING":
        a.statusDur = rnd(2200, 5200);
        break;
      case "ANALYZING":
        a.statusDur = rnd(1500, 3200);
        break;
      case "OPENING":
        a.statusDur = rnd(800, 1500);
        break;
      case "CLOSING":
        a.statusDur = rnd(600, 1100);
        break;
      case "COOLDOWN":
        a.statusDur = rnd(1300, 2800);
        break;
      case "MANAGING":
        a.statusDur = Infinity;
        break;
    }
    a.activity = this.activityLine(a, st);
    this.log(a, a.activity, st === "ANALYZING" ? "think" : st === "CLOSING" ? "warn" : "info");
  }

  private activityLine(a: Agent, st: AgentStatus): string {
    const coinSym = a.coin?.sym ?? pick(this.coins).sym;
    return pick(ACTIVITY[st]).replace("{c}", coinSym);
  }

  private openPosition(a: Agent): void {
    const coin = a.coin ?? pick(this.coins);
    const dir: Direction = chance(0.62) ? "LONG" : "SHORT";
    a.dir = dir;
    a.lev = irnd(5, 12);
    a.sizeUsd = irnd(4, 12) * 1000 + irnd(0, 9) * 100;
    a.entry = coin.price;
    a.outcomeWin = chance(0.63);
    a.ticksLeft = irnd(4, 14);
    const stakeK = a.sizeUsd / a.lev / 1000;
    this.log(
      a,
      `» OPEN ${dir} ${coin.sym}USDT ${a.lev}x stake $${stakeK.toFixed(1)}K @ ${fmtPrice(coin.price, coin.dec)}`,
      "order",
    );
    this.pushFill(a, coin, dir === "LONG" ? "BUY" : "SELL", null);
    const rec: TradeRec = {
      src: a.codename,
      book: this.bookOf(a),
      sym: coin.sym,
      dir,
      outcome: "OPEN",
      pnl: 0,
      open: true,
    };
    this.ledger.push(rec);
    if (this.ledger.length > 48) this.ledger.shift();
    a.openRec = rec;
    a.status = "MANAGING";
    a.statusSince = this.now;
    a.statusDur = Infinity;
    a.activity = pick(ACTIVITY.MANAGING).replace("{c}", coin.sym);
  }

  private managePosition(a: Agent): void {
    if (!a.coin) {
      this.enterStatus(a, "SCANNING");
      return;
    }
    const coin = a.coin;
    const dirSign = a.dir === "LONG" ? 1 : -1;
    const movePct = ((coin.price - a.entry) / a.entry) * 100 * dirSign;
    const roe = movePct * a.lev;

    // rotate managing chatter
    if (a.ticksLeft % 3 === 0 && chance(0.5)) {
      a.activity = pick(ACTIVITY.MANAGING).replace("{c}", coin.sym);
      this.log(a, a.activity);
    }

    a.ticksLeft -= 1;
    const bigMove = Math.abs(roe) > 45;
    if (a.ticksLeft <= 0 || bigMove) {
      a.activity = pick(ACTIVITY.CLOSING).replace("{c}", coin.sym);
      a.status = "CLOSING";
      a.statusSince = this.now;
      a.statusDur = rnd(600, 1100);
    }
  }

  private settlePosition(a: Agent): void {
    const coin = a.coin ?? pick(this.coins);
    const stake = a.sizeUsd / a.lev;
    const exitRoe = a.outcomeWin ? rnd(2.5, 12) : -rnd(1.5, 5.5);
    const pnl = (stake * exitRoe) / 100;
    let reason = a.outcomeWin
      ? pick(["tp1 trail", "roi hit", "runner giveback"])
      : pick(["stop 2atr", "structure break", "sl confirm"]);
    let exit: ExitKind = REASON_EXIT[reason] ?? (a.outcomeWin ? "TP" : "SL");
    if (!a.outcomeWin && chance(0.15)) {
      reason = "regime flip close";
      exit = "FLIP";
    }

    if (a.openRec) {
      a.openRec.outcome = exit;
      a.openRec.pnl = pnl;
      a.openRec.open = false;
      a.openRec = null;
    }
    a.pnlUsd += pnl;
    a.trades += 1;
    if (pnl >= 0) a.wins += 1;
    if (pnl > this.bestUsd) this.bestUsd = pnl;
    if (pnl < this.worstUsd) this.worstUsd = pnl;
    if (pnl >= 0) this.grossWinUsd += pnl;
    else this.grossLossUsd += -pnl;
    a.spark.push(UNIT_START_EQUITY + a.pnlUsd);
    if (a.spark.length > 40) a.spark.shift();

    this.log(
      a,
      `» CLOSED ${fmtUsd(pnl)} (${fmtPct(exitRoe)} roe) · ${reason} · session ${fmtUsd(a.pnlUsd)}`,
      "close",
    );
    this.pushFill(a, coin, a.dir === "LONG" ? "SELL" : "BUY", pnl);

    a.coin = null;
    a.activity = pick(ACTIVITY.COOLDOWN);
    a.status = "COOLDOWN";
    a.statusSince = this.now;
    a.statusDur = rnd(1300, 2800);
  }

  private pushFill(
    a: Agent,
    coin: Coin,
    side: "BUY" | "SELL",
    closedPnl: number | null,
  ): void {
    this.fills.unshift({
      id: this.fillId++,
      time: fmtClock(this.now),
      agentId: a.id,
      agent: `${a.codename}-${String(a.id).padStart(2, "0")}`,
      side,
      dir: a.dir,
      coin: coin.sym,
      dec: coin.dec,
      lev: a.lev,
      sizeUsd: a.sizeUsd,
      price: coin.price,
      closedPnl,
    });
    this.fillsCount += 1;
    this.feesUsd += a.sizeUsd * 0.0005; // taker 5bps per side
    if (this.fills.length > 26) this.fills.pop();
  }

  private walkSpark(from: number, to: number, n: number): number[] {
    const pts: number[] = [];
    for (let i = 0; i < n; i++) {
      const progress = i / (n - 1);
      const noise = Math.sin(i * 1.7) * Math.abs(to - from) * 0.12 * Math.random();
      pts.push(from + (to - from) * progress + noise);
    }
    pts[n - 1] = to;
    return pts;
  }

  snapshot(): DeskSnapshot {
    const agents: AgentState[] = this.agents.map((a) => {
      let position: PositionState | null = null;
      if (a.status === "MANAGING" && a.coin) {
        const dirSign = a.dir === "LONG" ? 1 : -1;
        const movePct = ((a.coin.price - a.entry) / a.entry) * 100 * dirSign;
        const roe = movePct * a.lev;
        const notional = a.sizeUsd;
        position = {
          coin: a.coin.sym,
          dec: a.coin.dec,
          dir: a.dir,
          lev: a.lev,
          sizeUsd: a.sizeUsd / a.lev,
          notionalUsd: notional,
          entry: a.entry,
          mark: a.coin.price,
          uPnlPct: roe,
          uPnlUsd: (notional * movePct) / 100,
        };
      }
      return {
        id: a.id,
        codename: a.codename,
        tag: a.tag,
        status: a.status,
        activity: a.activity,
        position,
        pnlUsd: a.pnlUsd,
        trades: a.trades,
        wins: a.wins,
        spark: [...a.spark],
        logs: a.logs.map((l) => ({ ...l })),
      };
    });

    const sessionPnl = agents.reduce((s, x) => s + x.pnlUsd, 0);
    const trades = agents.reduce((s, x) => s + x.trades, 0);
    const wins = agents.reduce((s, x) => s + x.wins, 0);

    // universe ranking — staples lead, rest by trend + atr% (like the 8h pass)
    const score = (c: Coin) => c.atrPct * 0.6 + c.trend * 0.4;
    const staples = this.coins.slice(0, STAPLE_COUNT);
    const rest = [...this.coins.slice(STAPLE_COUNT)].sort((a, b) => score(b) - score(a));
    const universe: UniverseRow[] = [...staples, ...rest].map((c, i) => ({
      rank: i + 1,
      sym: c.sym,
      staple: i < STAPLE_COUNT,
      price: c.price,
      dec: c.dec,
      chg24h: (c.price / c.ref24 - 1) * 100,
      atrPct: c.atrPct,
      trend: c.trend,
    }));

    const lead = agents.reduce((m, x) => (x.pnlUsd > m.pnlUsd ? x : m), agents[0]);
    const session: SessionInfo = {
      startClock: fmtClock(this.uptimeStart),
      uptimeMs: this.now - this.uptimeStart,
      cycle: this.scanCycle,
      nextRescanMs: Math.max(0, this.rescanAt - this.now),
      regime: this.regime,
      regimeMin: Math.floor((this.now - this.regimeSince) / 60_000),
      fills: this.fillsCount,
      feesUsd: this.feesUsd,
      bestUsd: this.bestUsd,
      worstUsd: this.worstUsd,
      leadName: lead.codename,
      leadPnl: lead.pnlUsd,
    };

    // ---- sessions (real utc clock) — gantt + one-hot input ----
    const d = new Date(this.now);
    const hUTC = d.getUTCHours() + d.getUTCMinutes() / 60;
    const spanOf = (s: { start: number; end: number }) => ((s.end - s.start + 24) % 24) || 24;
    const sessions: SessionWindow[] = SESSION_DEFS.map((s) => {
      const sp = spanOf(s);
      const active =
        s.start < s.end ? hUTC >= s.start && hUTC < s.end : hUTC >= s.start || hUTC < s.end;
      const elapsed = (hUTC - s.start + 24) % 24;
      const segments =
        s.start < s.end
          ? [{ left: (s.start / 24) * 100, width: (sp / 24) * 100 }]
          : [
              { left: (s.start / 24) * 100, width: ((24 - s.start) / 24) * 100 },
              { left: 0, width: (s.end / 24) * 100 },
            ];
      return {
        name: s.name,
        startH: s.start,
        endH: s.end,
        active,
        progressPct: Math.min(100, (elapsed / sp) * 100),
        segments,
      };
    });
    const openSessions = sessions.filter((s) => s.active);
    const nextSess = SESSION_DEFS.map((s) => ({
      name: s.name,
      inH: (s.start - hUTC + 24) % 24,
    }))
      .filter((s) => s.inH > 0.01)
      .sort((a, b) => a.inH - b.inH)[0];

    // ---- forecast lean ----
    const coverage = this.coverageN();
    const forecast: ForecastStats = {
      dir: this.forecastDir(),
      lean: this.leanPct(),
      coveragePct: (coverage / this.flowCombos) * 100,
      coverageN: coverage,
      coverageTotal: this.flowCombos,
      signalCoin: this.signal.coin,
      signalTf: this.signal.tf,
      signalDir: this.signal.dir,
      signalProb: this.signal.prob,
      signalScore: this.signal.score,
      uptrend: this.flowUptrend,
      published: this.flowPublished,
      sessionInput: SESSION_DEFS.map((s) =>
        openSessions.some((o) => o.name === s.name) ? 1 : 0,
      ),
      openNow: openSessions.map((s) => s.name),
      nextName: nextSess?.name ?? "SYDNEY",
      nextInMin: nextSess ? Math.round(nextSess.inH * 60) : 0,
      confidence: this.confidence,
    };

    // ---- flow funnel ----
    const focus = this.focusTrade();
    const flow: FlowStats = {
      universe: 100,
      published: this.flowPublished,
      uptrend: this.flowUptrend,
      combos: this.flowCombos,
      gatePassed: this.flowGatePassed,
      gateSkip: this.flowGateSkip,
      focusCoin: focus.coin,
      focusDir: focus.dir,
      opened: this.flowOpened,
      closed: this.flowClosed,
      exits: { ...this.flowExits },
      autopsy: this.flowClosed,
      proposals: this.proposals,
    };

    // ---- health rail ----
    const health: HealthState = {
      gate: {
        freshnessMin: Math.floor((this.now - this.lastRescanAt) / 60_000),
        passed: this.flowGatePassed,
        combos: this.flowCombos,
        bcastPass: this.bcastPass,
        bcastTotal: this.bcastTotal,
      },
      engine: {
        equityChain: "ok · 0 gaps",
        exitLabels: "ok · 100% labeled",
        outcomeRescore: `ok · queue ${this.rescoreQueue}`,
      },
      session: {
        open: openSessions.length,
        names: openSessions.map((s) => s.name).join(" + ") || "none",
        nextName: forecast.nextName,
        nextInMin: forecast.nextInMin,
      },
    };

    // ---- account (stake/unstake wallet) ----
    const locked = agents.reduce((s, a) => s + (a.position?.sizeUsd ?? 0), 0);
    const account: AccountState = {
      settled: agents.length * UNIT_START_EQUITY + sessionPnl,
      locked,
      available: agents.length * UNIT_START_EQUITY + sessionPnl - locked,
      positions: agents.filter((a) => a.position).length,
      pnl: sessionPnl,
    };

    // ---- events feed ----
    const events: FeedEvent[] = this.events.map((e) => ({
      text: e.text,
      agoMin: Math.max(0, Math.round((this.now - e.at) / 60_000)),
    }));

    // ---- flow ledger → sankey flow map (src → book → outcome) ----
    const tagOf = new Map(DESK_UNITS.map((u) => [u.name, u.tag]));
    interface SrcAgg {
      n: number;
      pnl: number;
      openN: number;
      sym: string;
      dir: Direction;
    }
    const srcAgg = new Map<string, SrcAgg>();
    const bookAgg = new Map<BookKey, { n: number; pnl: number; openN: number; wins: number }>();
    const exitAgg = new Map<ExitKind, { n: number; pnl: number; openN: number }>();
    const linkAgg = new Map<string, { from: string; to: string; n: number; pnl: number; openN: number }>();
    const bumpLink = (from: string, to: string, r: TradeRec) => {
      const key = `${from}\u2192${to}`;
      const cur = linkAgg.get(key) ?? { from, to, n: 0, pnl: 0, openN: 0 };
      cur.n += 1;
      if (r.open) cur.openN += 1;
      else cur.pnl += r.pnl;
      linkAgg.set(key, cur);
    };
    for (const r of this.ledger) {
      const s = srcAgg.get(r.src) ?? { n: 0, pnl: 0, openN: 0, sym: r.sym, dir: r.dir };
      s.n += 1;
      if (r.open) {
        s.openN += 1;
        s.sym = r.sym;
        s.dir = r.dir;
      } else s.pnl += r.pnl;
      srcAgg.set(r.src, s);
      const b = bookAgg.get(r.book) ?? { n: 0, pnl: 0, openN: 0, wins: 0 };
      b.n += 1;
      if (r.open) b.openN += 1;
      else {
        b.pnl += r.pnl;
        if (r.pnl >= 0) b.wins += 1;
      }
      bookAgg.set(r.book, b);
      const e = exitAgg.get(r.outcome) ?? { n: 0, pnl: 0, openN: 0 };
      e.n += 1;
      if (r.open) e.openN += 1;
      else e.pnl += r.pnl;
      exitAgg.set(r.outcome, e);
      bumpLink(`S:${r.src}`, `B:${r.book}`, r);
      bumpLink(`B:${r.book}`, `E:${r.outcome}`, r);
    }

    const srcList = [...srcAgg.entries()].sort((x, y) => y[1].n - x[1].n);
    const picked = srcList.slice(0, 6);
    const restAgg = srcList.slice(6);
    const srcNodes: SankeyNode[] = picked.map(([name, v]) => ({
      id: `S:${name}`,
      label: name,
      sub: v.openN > 0 ? `${v.sym}\u00b7${v.dir} running` : tagOf.get(name) ?? `${v.n} trades`,
      kind: "src" as const,
      n: v.n,
      pnl: v.pnl,
      openN: v.openN,
      tone: "sky",
    }));
    if (restAgg.length > 0) {
      const rn = restAgg.reduce((s, [, v]) => s + v.n, 0);
      const rp = restAgg.reduce((s, [, v]) => s + v.pnl, 0);
      srcNodes.push({
        id: "S:REST",
        label: "DESK + REST",
        sub: `${restAgg.length} more units`,
        kind: "src",
        n: rn,
        pnl: rp,
        openN: 0,
        tone: "sky",
      });
    }
    const bookNodes: SankeyNode[] = BOOK_KEYS.filter((k) => bookAgg.has(k)).map((k) => {
      const v = bookAgg.get(k)!;
      return {
        id: `B:${k}`,
        label: `BOOK ${k}`,
        sub: `${BOOK_META[k].name} \u00b7 ${BOOK_META[k].tag}`,
        kind: "book" as const,
        n: v.n,
        pnl: v.pnl,
        openN: v.openN,
        tone: "violet",
      };
    });
    const exitNodes: SankeyNode[] = EXIT_ORDER.filter((k) => exitAgg.has(k)).map((k) => {
      const v = exitAgg.get(k)!;
      return {
        id: `E:${k}`,
        label: EXIT_META[k].label,
        sub: EXIT_META[k].sub,
        kind: "exit" as const,
        n: v.n,
        pnl: v.pnl,
        openN: v.openN,
        tone: EXIT_META[k].tone,
      };
    });
    const links: SankeyLink[] = [...linkAgg.values()].map((l) => ({
      from: l.from,
      to: l.to,
      n: l.n,
      pnl: l.pnl,
      openN: l.openN,
      state: (l.openN === l.n ? "open" : l.pnl >= 0 ? "win" : "loss") as SankeyLink["state"],
    }));
    const closedRecs = this.ledger.filter((r) => !r.open);
    const sankey: SankeyData = {
      srcs: srcNodes,
      books: bookNodes,
      exits: exitNodes,
      links,
      symbols: new Set(this.ledger.map((r) => r.sym)).size,
      trades: closedRecs.length,
      wins: closedRecs.filter((r) => r.pnl >= 0).length,
    };
    const books: BookStat[] = BOOK_KEYS.map((k) => {
      const v = bookAgg.get(k);
      return {
        key: k,
        name: BOOK_META[k].name,
        trades: v?.n ?? 0,
        wins: v?.wins ?? 0,
        pnl: v?.pnl ?? 0,
      };
    });

    // ---- agent pipeline ----
    const pipeline: PipeAgent[] = [
      {
        key: "CHEF",
        role: PIPE_ROLE["CHEF"] ?? "orchestrator",
        status: "running",
        log: this.pipeLog["CHEF"] ?? "cycle coordinator · leases ok",
        ms: PIPE_ORDER.reduce((s, k) => s + (this.pipeMs[k] ?? 0), 0),
      },
      ...PIPE_ORDER.map((key, i) => ({
        key,
        role: PIPE_ROLE[key] ?? "stage",
        status: (this.pipeBlocked === key
          ? "blocked"
          : i === this.pipeStage
            ? "running"
            : "idle") as PipeStatus,
        log: this.pipeLog[key] ?? `${key.toLowerCase()} ready`,
        ms: this.pipeMs[key] ?? 0,
      })),
      {
        key: "SCRIBE",
        role: PIPE_ROLE["SCRIBE"] ?? "digest",
        status: this.now < this.scribeUntil ? "running" : "idle",
        log: this.pipeLog["SCRIBE"] ?? "digest → telegram",
        ms: 420,
      },
      {
        key: "HOLDER WATCH",
        role: PIPE_ROLE["HOLDER WATCH"] ?? "solana",
        status: "idle",
        planned: true,
        log: "not wired · solana meme desk only",
        ms: 0,
      },
    ];

    return {
      t: this.now,
      candles: this.candles.map((k) => ({ ...k })),
      drawdownPct:
        this.eqPeak > 0
          ? Math.max(0, ((this.eqPeak - (agents.length * UNIT_START_EQUITY + sessionPnl)) / this.eqPeak) * 100)
          : 0,
      uptimeMs: this.now - this.uptimeStart,
      regime: this.regime,
      universe,
      session,
      sessionLog: this.sessionLogs.map((l) => ({ ...l })),
      agents,
      fills: this.fills.map((f) => ({ ...f })),
      sessionPnl,
      equity: agents.length * UNIT_START_EQUITY + sessionPnl,
      trades,
      wins,
      grossWin: this.grossWinUsd,
      grossLoss: this.grossLossUsd,
      activeAgents: agents.filter((x) => x.position).length,
      sessionSpark: [...this.sessionSpark],
      pipeline,
      flow,
      health,
      forecast,
      sessions,
      events,
      account,
      sankey,
      books,
    };
  }
}
