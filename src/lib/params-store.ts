// ─── params-store — override runtime cho tham so params.ts (SERVER-ONLY) ─────
// "hay open setting o panel in hinh 2" — trang "System parameters" von
// read-only (chinh = sua params.ts + deploy). File this cho phep chinh MOT TAP
// AN TOAN ngay panel /ai, not need build lai:
//
//   • Nguon chan ly: db/params-override.json (DATA_DIR, same noi telegram.json)
//     — only chua key nam in EDITABLE ben below, con lai is skip.
//   • hydrateParams() nap file enter globalThis.__elliotParams (boot + each lan
//     luu); moi noi dung pval(key, def) of params.ts should has hieu luc NGAY
//     tick ke tiep of engine, not need restart.
//   • Client KHONG is import file this (fs!) — client thay catalog qua
//     GET /api/params. File nam outside client graph should not dinh error
//     "Can't resolve 'fs'" kieu 0.2.55.
//
// KhONG dua enter danh sach chinh-runtime: LIVE_* (nhip SSE/poll — client graph
// build-time) and LLM_URL/MODEL (cfg.llmUrl/llmModel Auto panel + env already phu,
// dua enter panel will hai cho chinh mot gia tri). UNIVERSE_TOP/SESS_SYMBOL tung
// is coi is "read mot luc boot" — thuc te rankUniverse() and session-broadcast
// read tai cho goi (0.2.59 pval-ify), should chinh runtime is.

import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { DATA_DIR, dataFile } from "./data-dir";
import {
  AUTOPSY_ON,
  BCAST_ACC_MIN,
  BCAST_AUC_MIN,
  BCAST_PL1_MIN,
  BCAST_REPEAT_MS,
  BCAST_SCORE_MIN,
  BCAST_TOP_N,
  BCAST_VOL_MIN,
  CHAMP_WINDOW,
  CONF_W,
  CYCLE_DAYS,
  LESSON_WEIGHT,
  MEM_LOSE_STREAK,
  MEM_LOOKBACK,
  MEM_NET_FLOOR,
  RISK_TIER_MIN,
  RISK_TIER_SCORE,
  LLM_TIMEOUT_MS,
  MAX_DIFFICULTY,
  NOISE_BAND,
  PRESSURE_CAP_SHORT,
  PRESSURE_FLOOR_LONG,
  PROB_CAP,
  REGRESS_EPS,
  SCAN_DIGEST_EVERY_MS,
  SCAN_DIGEST_TOP_N,
  SESS_BULL_LONG_MIN,
  SESS_BULL_SHORT_MAX,
  SESS_CALL_BAND,
  SESS_LIQ_WEIGHT,
  SESS_SYMBOL,
  SIBLING_DISCOUNT,
  TG_DD_ALERT,
  TG_MUTE,
  TG_STREAK_ALERT,
  TP_LEV_MODE,
  TP_LEV_REF,
  TP_LIQ_SAFE,
  RISK_MAX_LEV,
  RISK_MAX_STAKE,
  HARD_MAX_LEV,
  HARD_MAX_STAKE_PCT,
  FEE_PCT,
  FLIP_PROB_MIN,
  FLIP_SCORE_EXTRA,
  SHORT_PROB_MIN,
  AGENT_FALLBACK_N,
  CALIBRATE,
  TUNE_GRID,
  UNIVERSE_TOP,
  XGB_BASE,
  WYCKOFF_GATE,
  WY_RANGE_LOOKBACK,
  WY_RANGE_MIN_W,
  WY_RANGE_MAX_W,
  WY_DRIFT_MAX,
  WY_SPRING_VOL,
  WY_SOS_PCT,
  WY_SOS_VOL,
  WY_BREADTH_MIN,
  WY_UPTHRUST_VETO,
  WY_BREADTH_TTL_MS,
  RR_TP_RATIO,
  VUL_ATR_STOP_MULT,
  VUL_VOL_FACTOR,
  WYC_EXIT_SL_PCT,
  WYC_RPS50_MIN,
  WYC_RPS120_MIN,
  pval,
} from "./params";

// ── Catalog — meta cho UI + validator ────────────────────────────────────────

export interface ParamMeta {
  key: string;
  /** nhom hien thi above panel (same nhom voi the knobs old) */
  group:
    | "Quality gate"
    | "5-minute broadcast"
    | "Scan digest"
    | "Train / Prob"
    | "Champion–challenger"
    | "LLM Risk Officer"
    | "Universe / sessions"
    | "Telegram notify"
    | "Flip / SL-TP"
    | "Wyckoff gate"
    | "Books A/C · RR & floor";
  type: "number" | "bool" | "string";
  def: number | boolean | string;
  min?: number;
  max?: number;
  /** buoc nhap (number) */
  step?: number;
  /** so nguyen bat buoc (number) */
  int?: boolean;
  /** gia tri nhap/hien thi = raw / scale (BCAST_VOL_MIN theo trieu $, REPEAT theo gio, LLM_TIMEOUT theo giay) */
  scale?: number;
  /** don vi hien thi canh gia tri */
  unit?: string;
  /** (string) chieu dai toi da after trim */
  maxLen?: number;
  /** (string) regex nguon that gia tri must khop — not khop tu choi luu */
  pattern?: string;
  /** chu thich ngan below input — tieng Anh (ngon ngu chinh of app) */
  note: string;
}

export const EDITABLE: ParamMeta[] = [
  // Quality gate — cong chat luong fallback cho broadcast (engine has the truyen
  // setpoint rieng tu Auto panel — cfg.minScore/minAuc/minAcc still uu tien).
  { key: "BCAST_SCORE_MIN", group: "Quality gate", type: "number", def: BCAST_SCORE_MIN, min: 0, max: 95, step: 1, int: true, note: "Min score for a combo to pass the quality gate (broadcast fallback — Auto panel cfg overrides per-run)." },
  { key: "BCAST_AUC_MIN", group: "Quality gate", type: "number", def: BCAST_AUC_MIN, min: 0.5, max: 0.95, step: 0.01, note: "Min out-of-sample AUC. 0.8 = model must rank clearly better than a coin flip." },
  { key: "BCAST_ACC_MIN", group: "Quality gate", type: "number", def: BCAST_ACC_MIN, min: 50, max: 90, step: 1, int: true, unit: "%", note: "Min validation accuracy. Lower = more signals, noisier channel." },
  // 5-minute broadcast
  { key: "BCAST_VOL_MIN", group: "5-minute broadcast", type: "number", def: BCAST_VOL_MIN, min: 0, max: 2_000, step: 0.5, scale: 1e6, unit: "M USDT", note: "24h quote-volume floor — below this the coin is a desert, not worth posting." },
  { key: "BCAST_PL1_MIN", group: "5-minute broadcast", type: "number", def: BCAST_PL1_MIN, min: 0, max: 50, step: 0.5, unit: "%", note: "TP1 must be ≥ this % from entry — the signal still needs road to run." },
  { key: "BCAST_TOP_N", group: "5-minute broadcast", type: "number", def: BCAST_TOP_N, min: 1, max: 10, step: 1, int: true, note: "Max coins per TOP-coin broadcast message." },
  { key: "BCAST_REPEAT_MS", group: "5-minute broadcast", type: "number", def: BCAST_REPEAT_MS, min: 0, max: 24, step: 0.5, scale: 3_600_000, unit: "h", note: "Anti-repeat: one symbol can only be broadcast again after this long. 0 = off." },
  { key: "PRESSURE_FLOOR_LONG", group: "5-minute broadcast", type: "number", def: PRESSURE_FLOOR_LONG, min: 0, max: 49, step: 1, int: true, unit: "%", note: "Block BUY when taker buy-pressure ≤ this — never trade into the overwhelming side." },
  { key: "PRESSURE_CAP_SHORT", group: "5-minute broadcast", type: "number", def: PRESSURE_CAP_SHORT, min: 51, max: 100, step: 1, int: true, unit: "%", note: "Block SELL when taker buy-pressure ≥ this." },
  // Scan digest (tin QUET LENH 8h/lan)
  { key: "SCAN_DIGEST_TOP_N", group: "Scan digest", type: "number", def: SCAN_DIGEST_TOP_N, min: 3, max: 20, step: 1, int: true, note: "Rows in the 8-hour scan digest message." },
  { key: "SCAN_DIGEST_EVERY_MS", group: "Scan digest", type: "number", def: SCAN_DIGEST_EVERY_MS, min: 1, max: 24, step: 1, scale: 3_600_000, unit: "h", note: "Scan digest cadence in hours (phase-shifted to avoid stacking with other long messages)." },
  // Train / Prob
  { key: "MAX_DIFFICULTY", group: "Train / Prob", type: "number", def: MAX_DIFFICULTY, min: 1, max: 20, step: 1, int: true, note: "Max training difficulty tier. Don't exceed ~20: samples get too thin." },
  { key: "NOISE_BAND", group: "Train / Prob", type: "number", def: NOISE_BAND, min: 0, max: 0.2, step: 0.01, note: "Prob within 0.5±band = coin flip: no entry, no DCA, no sibling vote. 0 = off." },
  { key: "LESSON_WEIGHT", group: "Train / Prob", type: "number", def: LESSON_WEIGHT, min: 0, max: 32, step: 1, int: true, note: "Each closed trade is repeated this many times in the TRAIN split — model learns its own track record." },
  { key: "CALIBRATE", group: "Train / Prob", type: "bool", def: CALIBRATE, note: "Platt calibration on validation split — keeps Prob honest. Off = raw booster prob." },
  // Champion–challenger / confluence
  { key: "PROB_CAP", group: "Champion–challenger", type: "number", def: PROB_CAP, min: 0.5, max: 0.99, step: 0.01, note: "Ceiling/floor after multi-timeframe pooling — correlated votes can't make Prob absolute." },
  { key: "SIBLING_DISCOUNT", group: "Champion–challenger", type: "number", def: SIBLING_DISCOUNT, min: 0, max: 1, step: 0.05, note: "Vote weight of other timeframes. Higher = stronger consensus boost, more double-counting risk." },
  { key: "CONF_W", group: "Champion–challenger", type: "number", def: CONF_W, min: 0, max: 30, step: 1, int: true, note: "Weight of the confidence term in scoreOf. Lower it if Prob looks inflated." },
  { key: "REGRESS_EPS", group: "Champion–challenger", type: "number", def: REGRESS_EPS, min: 0, max: 0.1, step: 0.01, note: "AUC drop vs the combo champion that marks a retrain as a regression." },
  // 0.2.86 — champion ROLLING theo cua book + memory co combo in progress chay mau +
  // stake theo tin cay: ba vong phan hoi lam train/xgb TAC DUNG enter trade ke.
  { key: "CHAMP_WINDOW", group: "Champion–challenger", type: "number", def: CHAMP_WINDOW, min: 0, max: 100, step: 1, int: true, unit: "runs", note: "Rolling champion: the gate compares a fresh scan against the best difficulty-0 run of the LAST N runs of that combo (scan-vs-scan, same measuring scale). A lucky old train can no longer lock a combo forever. 0 = legacy all-time champion." },
  { key: "MEM_LOSE_STREAK", group: "Champion–challenger", type: "number", def: MEM_LOSE_STREAK, min: 0, max: 15, step: 1, int: true, unit: "losses", note: "Combo memory: skip combos whose newest consecutive dry-run losses ≥ this — a combo losing 4 in a row is out of regime, do not feed it another trade. 0 = off." },
  { key: "MEM_NET_FLOOR", group: "Champion–challenger", type: "number", def: MEM_NET_FLOOR, min: -50, max: 0, step: 1, unit: "%", note: "Combo memory net floor: skip combos whose net ROI over the last MEM_LOOKBACK closed trades ≤ this (catches choppy bleed even without a clean streak). Needs ≥ 3 closed trades in the window. 0 = off." },
  { key: "MEM_LOOKBACK", group: "Champion–challenger", type: "number", def: MEM_LOOKBACK, min: 3, max: 30, step: 1, int: true, unit: "trades", note: "Window (closed trades per combo) used by MEM_NET_FLOOR." },
  { key: "RISK_TIER_SCORE", group: "Champion–challenger", type: "number", def: RISK_TIER_SCORE, min: 0, max: 40, step: 1, int: true, note: "Conviction sizing: score ≥ minScore + this earns the full Auto-panel stake; below it, stake drops to RISK_TIER_MIN. 0 = off (flat stake)." },
  { key: "RISK_TIER_MIN", group: "Champion–challenger", type: "number", def: 5, min: 5, max: 10, step: 0.5, unit: "%", note: "Stake floor for just-passed-gate entries (% of equity). Stake range 5-10% per trade." },
  // XGB booster hyper — override runtime cho XGB_BASE (params.ts xgbBase()).
  // Hieu luc o lan RETRAIN ke tiep (champion–challenger tu chay dinh ky);
  // grid ung vien still patch de up base should "base" new is moc is change.
  { key: "TUNE_GRID", group: "Champion–challenger", type: "bool", def: TUNE_GRID, note: "Champion–challenger grid: on = every retrain races the candidate hyper set; off = train the base set only (faster, no exploration)." },
  { key: "XGB_TREES", group: "Champion–challenger", type: "number", def: XGB_BASE.trees, min: 40, max: 600, step: 10, int: true, note: "Boosting rounds of the base model. More = smoother prob, slower train; too many overfit the short history." },
  { key: "XGB_LR", group: "Champion–challenger", type: "number", def: XGB_BASE.lr, min: 0.005, max: 0.5, step: 0.005, note: "Shrinkage per tree. Lower = calmer prob that needs more trees; higher = jumpy." },
  { key: "XGB_DEPTH", group: "Champion–challenger", type: "number", def: XGB_BASE.depth, min: 2, max: 10, step: 1, int: true, note: "Tree depth. 2–3 keeps interactions simple; deeper memorises noise." },
  { key: "XGB_LAMBDA", group: "Champion–challenger", type: "number", def: XGB_BASE.lambda, min: 0, max: 20, step: 0.5, note: "L2 leaf-weight penalty. Higher = flatter leaves, more conservative prob." },
  { key: "XGB_ROWSUB", group: "Champion–challenger", type: "number", def: XGB_BASE.rowSub, min: 0.3, max: 1, step: 0.05, note: "Row subsample per tree. Lower = more decorrelation but noisier." },
  { key: "XGB_COLSUB", group: "Champion–challenger", type: "number", def: XGB_BASE.colSub, min: 0.3, max: 1, step: 0.05, note: "Column (feature) subsample per tree." },
  { key: "XGB_MINCHILD", group: "Champion–challenger", type: "number", def: XGB_BASE.minChild, min: 1, max: 64, step: 1, int: true, note: "Min samples per leaf. Higher = fewer, safer leaves." },
  { key: "XGB_BINS", group: "Champion–challenger", type: "number", def: XGB_BASE.bins, min: 8, max: 256, step: 8, int: true, note: "Histogram bins for feature quantisation. 32 is fine — touch only with a reason." },
  // Self-improve fallback (0.2.75) — same nhom champion–challenger o tang CHINH SACH:
  // measure methods → promote/rollback config, correct triet ly nhom this.
  { key: "AGENT_FALLBACK_N", group: "Champion–challenger", type: "number", def: AGENT_FALLBACK_N, min: 0, max: 30, step: 1, int: true, unit: "trades", note: "Self-improve fallback: when the active methodId is too young to vote (every knob change mints a new id and restarts its sample), the last-30-closed-trades window (any method) may tighten gates/cut risk if it holds ≥ this many trades with negative expectancy. Tighten-only — it NEVER restores risk. 0 = method-pure only (pre-0.2.75 behavior)." },
  // LLM Risk Officer — AUTOPSY_ON + LLM_TIMEOUT_MS is runtime-is: timeout
  // is read pval tai MOI cho goi (autopsy, review/test/stats-dive route,
  // llm.ts default args). Fail-closed live in cfg.llmFailClosed (Auto
  // panel); endpoint/model is cfg.llmUrl/llmModel (Auto panel) + env — ba lop
  // that win gia tri mac dinh should not dua enter panel to tranh hai cho chinh
  // mot gia tri.
  { key: "AUTOPSY_ON", group: "LLM Risk Officer", type: "bool", def: AUTOPSY_ON, note: "Trade autopsy — LLM dissects every closed trade and stores the lesson for future reviews." },
  { key: "LLM_TIMEOUT_MS", group: "LLM Risk Officer", type: "number", def: LLM_TIMEOUT_MS, min: 10, max: 600, step: 5, scale: 1000, unit: "s", note: "Budget for ONE LLM call (verdict / autopsy / stats-dive), default 300s. The engine risk-review uses the Auto panel llmTimeoutSec instead. Env LLM_TIMEOUT_MS still works as a fallback." },
  // Universe / sessions — before here is khoa because tuong read mot luc boot; that exit
  // rankUniverse and session-broadcast deu read tai cho goi should runtime is.
  { key: "UNIVERSE_TOP", group: "Universe / sessions", type: "number", def: UNIVERSE_TOP, min: 5, max: 100, step: 1, int: true, note: "Top N trending pairs the universe scan publishes (UI card + Telegram + fallback watchlist)." },
  { key: "SESS_SYMBOL", group: "Universe / sessions", type: "string", def: SESS_SYMBOL, maxLen: 20, pattern: "^[A-Z0-9]{5,20}$", note: "Reference symbol for session-open stats (Bull%/drift) and the squeeze radar — a Binance USDT-M futures symbol like BTCUSDT / ETHUSDT." },
  // Session forecast v2 (0.2.60) — composite verdict + chu ky lich
  { key: "SESS_BULL_LONG_MIN", group: "Universe / sessions", type: "number", def: SESS_BULL_LONG_MIN, min: 51, max: 90, step: 1, int: true, unit: "%", note: "Telegram session bias: Bull% ≥ this → LONG. Legacy single-rule threshold, composite verdict uses SESS_CALL_BAND instead." },
  { key: "SESS_BULL_SHORT_MAX", group: "Universe / sessions", type: "number", def: SESS_BULL_SHORT_MAX, min: 10, max: 49, step: 1, int: true, unit: "%", note: "Telegram session bias: Bull% ≤ this → SHORT." },
  { key: "SESS_CALL_BAND", group: "Universe / sessions", type: "number", def: SESS_CALL_BAND, min: 10, max: 45, step: 1, int: true, note: "Composite session verdict: |score| ≥ band → BULL/BEAR, else NEUTRAL. Lower = more decisive calls (and more noise)." },
  { key: "SESS_LIQ_WEIGHT", group: "Universe / sessions", type: "number", def: SESS_LIQ_WEIGHT, min: 0, max: 4, step: 0.1, note: "Weight of the liquidation-cascade ballot (squeeze radar: OI + L/S + taker + funding) in the composite session verdict. Default 2.5 = the largest single ballot. 0 = disable (the ⛓ Telegram line still shows); 4 ≈ 25% of the total vote." },
  { key: "CYCLE_DAYS", group: "Universe / sessions", type: "number", def: CYCLE_DAYS, min: 100, max: 2000, step: 50, int: true, unit: "d", note: "Daily candles fetched for calendar-cycle stats (weekday / month / quarter). 2000 ≈ 5.5 years; Binance futures history starts ~Sep 2019." },
  // Telegram notify (0.2.71) — 3 tang: ALERT (streak/drawdown, not tat is)
  // + DIGEST (hourly/daily already gop) + MUTE (tin rom theo loai o TG_MUTE).
  { key: "TG_MUTE", group: "Telegram notify", type: "string", def: TG_MUTE, maxLen: 40, pattern: "^(near|veto|autopsy|scan|close)?(,(near|veto|autopsy|scan|close))*$", note: "Silence noisy Telegram categories (comma-separated): near, veto, autopsy, scan, close. Empty = everything on. Alerts (loss streak / drawdown) are NEVER muted. Results still roll into the hourly/daily digest." },
  { key: "TG_STREAK_ALERT", group: "Telegram notify", type: "number", def: TG_STREAK_ALERT, min: 0, max: 10, step: 1, int: true, unit: "losses", note: "🔴 Alert after every N consecutive losses (fires at N, 2N, 3N…; a win resets). Streak = regime mismatch — review gates or pause auto. 0 = off." },
  { key: "TG_DD_ALERT", group: "Telegram notify", type: "number", def: TG_DD_ALERT, min: 0, max: 50, step: 0.5, unit: "%", note: "🔴 Alert the moment equity crosses below (24h peak × (1 − x%)). Fires once per crossing. 0 = off." },
  // Flip / SL-TP (0.2.72) — flip bat doi xung + SL/TP doc lap don bay
  { key: "FLIP_PROB_MIN", group: "Flip / SL-TP", type: "number", def: FLIP_PROB_MIN, min: 0.5, max: 0.9, step: 0.01, note: "Asymmetric flip gate: prob toward the NEW side must be ≥ this to flip an open position (entry only needs the noise band). 0.5 = off. Data 0.2.71: 75 flips net −105% ROI while TP:SL was 16:6 — flips needed a higher bar." },
  { key: "SHORT_PROB_MIN", group: "Flip / SL-TP", type: "number", def: SHORT_PROB_MIN, min: 0.5, max: 0.9, step: 0.01, note: "0.2.87 SHORT selectivity: a FRESH short entry needs confidence-toward-short (1 − prob) ≥ this (0.60 = prob ≤ 0.40) — longs keep the plain noise band. Book evidence: shorts entered just past the gate are the biggest loss bucket; the market drifts up. Only fresh entries — flips already have FLIP_PROB_MIN. ≤ 0.5 = off (symmetric)." },
  { key: "FLIP_SCORE_EXTRA", group: "Flip / SL-TP", type: "number", def: FLIP_SCORE_EXTRA, min: 0, max: 40, step: 1, int: true, note: "Flip also needs score ≥ entry floor (Auto panel minScore) + this. 0 = off (same floor as entry)." },
  { key: "TP_LEV_MODE", group: "Flip / SL-TP", type: "string", def: TP_LEV_MODE, maxLen: 4, pattern: "^(off|sqrt|lin)$", note: "Leverage-independent SL/TP: shrink price distance as leverage grows so ROI-at-SL stops scaling with lev. off = legacy · sqrt = √(ref/lev) (matches trailing 0.2.63) · lin = ref/lev (fully independent). Only shrinks when lev > ref. Manual tpMode skips the scale (still liq-capped)." },
  { key: "TP_LEV_REF", group: "Flip / SL-TP", type: "number", def: TP_LEV_REF, min: 1, max: 50, step: 1, int: true, unit: "×", note: "Reference leverage where the scale = 1 (set to the leverage you actually run). lin at lev 20 / ref 10 → SL/TP × 0.5." },
  { key: "TP_LIQ_SAFE", group: "Flip / SL-TP", type: "number", def: TP_LIQ_SAFE, min: 10, max: 90, step: 5, int: true, unit: "%", note: "Liquidation safety roof: SL never sits further than this % of the way to the liquidation price (100/lev %). Applies to EVERY tpMode incl. manual; TP follows to keep R:R." },
  // Phi giao dich in ROI (0.2.77) — same nhom position-math because no chinh
  // muc ROI realised of MOI trade chot, same tang voi SL/TP × leverage.
  // 0.2.78: same tham so this also cap so lieu cho prompt LLM (fee_check +
  // ROI tai SL/TP after phi) — mot nguon, change mot cho an ca settlement lan review.
  { key: "FEE_PCT", group: "Flip / SL-TP", type: "number", def: FEE_PCT, min: 0, max: 0.5, step: 0.01, unit: "%/side", note: "Trading fee per side, % of notional (Binance USDT-M taker = 0.05, maker 0.02). Every settled trade subtracts a round trip: fee drag = 2 × FEE_PCT × leverage in ROI % — at ×10 that is −1.0% per trade even if price never moves. Realized ROI / net ROI / WR / equity chain are all net of fees, and the LLM Risk Officer prompt carries the same drag (fee_check + fee-net ROI at SL/TP). 0 = off (gross, pre-0.2.77)." },
  // Risk envelope (0.2.79) — same nhom position-math: hai tran this kep exposure
  // of MOT vi the (engine don vi the) bat ke Auto panel dat gi.
  { key: "RISK_MAX_LEV", group: "Flip / SL-TP", type: "number", def: RISK_MAX_LEV, min: 0, max: HARD_MAX_LEV, step: 1, int: true, unit: "×", note: "Leverage ceiling: the engine clamps its effective leverage to this at load and on every browser sync (audit 04/11 recommended ×3-5 — at ×10 a 4% adverse move is −40% ROI and round-trip taker fees eat ~1% per trade). Open positions keep the leverage they were opened with. Can only lower the code-level HARD_MAX_LEV (×5); 0 = use the hard cap." },
  { key: "RR_TP_RATIO", group: "Flip / SL-TP", type: "number", def: RR_TP_RATIO, min: 1, max: 2.5, step: 0.1, unit: ":1", note: "Book-B dyn TP = SL × this (was hardcoded 1.4 before 0.3.0). Raise = winners sized bigger vs risk (needs WR to hold); lower = take profits sooner. Tune-2 level-2 proposals write this same key." },
  { key: "RISK_MAX_STAKE", group: "Flip / SL-TP", type: "number", def: RISK_MAX_STAKE, min: 0.5, max: HARD_MAX_STAKE_PCT, step: 0.5, unit: "%", note: "Total-stake ceiling for the single open position: entries are clamped to this share of equity, and DCA adds that would push the committed stake past the roof are rejected (averaging down at full size is martingale). Audit 04/11: stake 10% × lev 10 × dcaMax 2 ≈ 300% notional — now stake ≤ 3% means liquidation costs at most 3% of equity. Can only lower the code-level HARD_MAX_STAKE_PCT (3%)." },
  // Wyckoff gate (0.2.96) — cong cau truc LONG book B, port DUNG nguong already
  // walk-forward verify above klines ngay crypto (scripts/verify-wyckoff-crypto.py):
  // gate Spring|SOS + breadth≥50 = +3.87%/58.7% vs baseline −0.14%/45.6%.
  { key: "WYCKOFF_GATE", group: "Wyckoff gate", type: "bool", def: WYCKOFF_GATE, note: "Structural Wyckoff gate for BOOK-B LONG entries: a LONG only opens inside a valid 90-day trading range with a Spring/SOS trigger on the last closed daily candle and market breadth ≥ WY_BREADTH_MIN. Shorts are untouched. Fail-open on data errors. Off = 0.2.95 behavior." },
  { key: "WY_RANGE_LOOKBACK", group: "Wyckoff gate", type: "number", def: WY_RANGE_LOOKBACK, min: 40, max: 200, step: 5, int: true, unit: "d", note: "Daily candles in the accumulation-zone window used to build the trading range (verified value 90)." },
  { key: "WY_RANGE_MIN_W", group: "Wyckoff gate", type: "number", def: WY_RANGE_MIN_W, min: 2, max: 20, step: 0.5, unit: "%", note: "Minimum range width (resistance vs support). Below this the coin is trending tight, not accumulating (verified 4)." },
  { key: "WY_RANGE_MAX_W", group: "Wyckoff gate", type: "number", def: WY_RANGE_MAX_W, min: 20, max: 55, step: 1, unit: "%", note: "Maximum range width — beyond this it is chaos, not a range (verified 45)." },
  { key: "WY_DRIFT_MAX", group: "Wyckoff gate", type: "number", def: WY_DRIFT_MAX, min: 5, max: 40, step: 1, unit: "%", note: "Max |first→last| close drift inside the zone (verified 18). Higher drift = trend, not accumulation." },
  { key: "WY_SPRING_VOL", group: "Wyckoff gate", type: "number", def: WY_SPRING_VOL, min: 1, max: 5, step: 0.1, unit: "×", note: "Spring: last closed daily volume ≥ ×mean of the previous 5 dailies (verified 1.3)." },
  { key: "WY_SOS_PCT", group: "Wyckoff gate", type: "number", def: WY_SOS_PCT, min: 2, max: 15, step: 0.5, unit: "%", note: "SOS: last closed daily candle must close ≥ +this % vs the previous daily (verified 6 — DAILY candle, never rescale to 15m)." },
  { key: "WY_SOS_VOL", group: "Wyckoff gate", type: "number", def: WY_SOS_VOL, min: 1, max: 8, step: 0.1, unit: "×", note: "SOS: last daily volume ≥ ×mean of the previous 20 dailies (verified 3). Rare — ~0.6/symbol/year, that scarcity IS the edge." },
  { key: "WY_BREADTH_MIN", group: "Wyckoff gate", type: "number", def: WY_BREADTH_MIN, min: 0, max: 100, step: 5, int: true, unit: "%", note: "Regime gate: % of universe symbols with daily close ≥ MA20 must be ≥ this for LONG (verified 50 — below it SOS made −1.77% vs +7.10% above)." },
  { key: "WY_UPTHRUST_VETO", group: "Wyckoff gate", type: "bool", def: WY_UPTHRUST_VETO, note: "L5 veto: the last daily pierced above range resistance and closed back under it (failed breakout) — block LONGs that would chase it." },
  { key: "WY_BREADTH_TTL_MS", group: "Wyckoff gate", type: "number", def: WY_BREADTH_TTL_MS, min: 5, max: 240, step: 5, int: true, scale: 60_000, unit: "min", note: "Breadth cache TTL — each refresh fetches 1d×25 candles per universe symbol (≤40 symbols)." },
  // Tune-2 "nang cap cap 2" (0.3.0) — correct 2 nhom num RR + quality floor of book
  // A (Vulcan) and book C (Wyckoff goc); book B dung RR_TP_RATIO (nhom Flip / SL-TP)
  // and bo ba minScore/minAuc/minAcc of Auto panel. De xuat tu dong sinh tu so
  // that of tung book (GET /api/tune2) — ap mot num o here also chinh is ap de xuat.
  { key: "VUL_ATR_STOP_MULT", group: "Books A/C · RR & floor", type: "number", def: VUL_ATR_STOP_MULT, min: 1.2, max: 3, step: 0.1, unit: "×ATR", note: "Book A (Vulcan) stop distance: stop = entry ∓ mult × ATR. Smaller = tighter stop = higher effective R:R but more stop-outs. Applies to NEW trades only — an open position keeps the stop it was opened with." },
  { key: "VUL_VOL_FACTOR", group: "Books A/C · RR & floor", type: "number", def: VUL_VOL_FACTOR, min: 1, max: 3, step: 0.1, unit: "×volMA20", note: "Book A quality floor: breakout volume must be ≥ volMA20 × this. Higher = fewer but stronger breakouts (filters no-liquidity pushes)." },
  { key: "WYC_EXIT_SL_PCT", group: "Books A/C · RR & floor", type: "number", def: WYC_EXIT_SL_PCT, min: 3, max: 12, step: 0.5, unit: "%", note: "Book C (Wyckoff) structural stop: accumulation-low − this %. Smaller = tighter structural stop = higher R:R but earlier stop-outs. Applies to newly armed stops." },
  { key: "WYC_RPS50_MIN", group: "Books A/C · RR & floor", type: "number", def: WYC_RPS50_MIN, min: 50, max: 85, step: 1, int: true, unit: "pt", note: "Book C quality floor: 20-day return percentile (RPS50) must be ≥ this (65 = top 35% of the universe). Raise = only strongest coins pass L2." },
  { key: "WYC_RPS120_MIN", group: "Books A/C · RR & floor", type: "number", def: WYC_RPS120_MIN, min: 55, max: 90, step: 1, int: true, unit: "pt", note: "Book C quality floor: 120-day return percentile (RPS120) must be ≥ this (70). Raise = stricter trend-strength filter on the 5-layer funnel." },
];

const GROUPS: ParamMeta["group"][] = ["Quality gate", "5-minute broadcast", "Scan digest", "Train / Prob", "Champion–challenger", "LLM Risk Officer", "Universe / sessions", "Telegram notify", "Flip / SL-TP", "Wyckoff gate", "Books A/C · RR & floor"];

// ── Store (db/params-override.json) ──────────────────────────────────────────

type Overrides = Record<string, number | boolean | string>;

const OVERRIDE_FILE = "params-override.json";

const readOverrides = (): Overrides => {
  try {
    const raw = JSON.parse(readFileSync(dataFile(OVERRIDE_FILE), "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Overrides = {};
    for (const meta of EDITABLE) {
      const v = (raw as Record<string, unknown>)[meta.key];
      if (meta.type === "number" && typeof v === "number" && Number.isFinite(v)) {
        out[meta.key] = clampNum(meta, v);
      } else if (meta.type === "bool" && typeof v === "boolean") {
        out[meta.key] = v;
      } else if (meta.type === "string" && typeof v === "string") {
        const s = sanitizeStr(meta, v);
        if (s !== null) out[meta.key] = s; // hong pattern/maxLen → skip, dung mac dinh
      }
    }
    return out;
  } catch {
    return {}; // not yet has file / JSON hong → dung toan bo mac dinh
  }
};

/** (string) trim + khong che maxLen/pattern — null = tu choi. */
const sanitizeStr = (meta: ParamMeta, raw: string): string | null => {
  const s = raw.trim();
  if (!s) {
    // rong = gia tri HOP LE only when pattern chu dich cho phep (TG_MUTE=""
    // nghia is "bat lai all"); param mac dinh non-empty still is block nhu old.
    if (meta.pattern) {
      try {
        return new RegExp(meta.pattern).test("") ? "" : null;
      } catch {
        return null;
      }
    }
    return null;
  }
  if (meta.maxLen != null && s.length > meta.maxLen) return null;
  if (meta.pattern) {
    try {
      if (!new RegExp(meta.pattern).test(s)) return null;
    } catch {
      return null; // pattern hong (error dev) → an toan hon is chap nhan
    }
  }
  return s;
};

const clampNum = (meta: ParamMeta, raw: number): number => {
  // min/max/step of meta theo DON VI HIEN THI (view) — raw luu in file is
  // gia tri already × scale (VD: nhap 5 M USDT → raw 5e6). Quy ve view to kep bien.
  let n = meta.scale ? raw / meta.scale : raw;
  if (meta.min != null) n = Math.max(meta.min, n);
  if (meta.max != null) n = Math.min(meta.max, n);
  if (meta.int) n = Math.round(n);
  // tranh so thuc ban kieu 0.060000000000000005 after nhan scale
  return Math.round(n * (meta.scale ?? 1) * 1e9) / 1e9;
};

const writeOverrides = (ov: Overrides): void => {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(dataFile(OVERRIDE_FILE), `${JSON.stringify(ov, null, 2)}\n`, "utf8");
  } catch {
    // read-only FS — override only live in bo nho of phien this
  }
};

/** Nap override enter globalThis — goi luc boot (engine) and after MOI lan luu. */
export function hydrateParams(): void {
  (globalThis as { __elliotParams?: Record<string, unknown> }).__elliotParams = readOverrides();
}

/** Override in progress luu (rong = toan bo mac dinh). */
export function getOverrides(): Overrides {
  return readOverrides();
}

/** Gia tri DANG HIEU LUC of mot tham so (override ?? mac dinh) — cho UI. */
export function effectiveValue(meta: ParamMeta): number | boolean | string {
  return pval(meta.key, meta.def);
}

export interface SetResult {
  ok: boolean;
  error?: string;
  overrides: Overrides;
}

/** Dat / xoa mot override. value = null → tra ve mac dinh. Save xong hydrate ngay. */
export function setOverride(key: string, value: number | boolean | string | null): SetResult {
  const meta = EDITABLE.find((m) => m.key === key);
  if (!meta) return { ok: false, error: `Unknown parameter: ${key}`, overrides: getOverrides() };
  const ov = getOverrides();
  if (value === null) {
    delete ov[key];
  } else if (meta.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { ok: false, error: `${key}: not a finite number`, overrides: ov };
    }
    const scaled = meta.scale ? value * meta.scale : value;
    ov[key] = clampNum(meta, scaled);
  } else if (meta.type === "string") {
    if (typeof value !== "string") return { ok: false, error: `${key}: expected a string`, overrides: ov };
    const s = sanitizeStr(meta, value);
    if (s === null) return { ok: false, error: `${key}: invalid value (must match ${meta.pattern ?? "non-empty"})`, overrides: ov };
    ov[key] = s;
  } else {
    if (typeof value !== "boolean") return { ok: false, error: `${key}: expected boolean`, overrides: ov };
    ov[key] = value;
  }
  writeOverrides(ov);
  hydrateParams();
  return { ok: true, overrides: ov };
}

// ── Catalog cho GET /api/params ──────────────────────────────────────────────

export interface ParamGroupOut {
  name: ParamMeta["group"];
  items: {
    key: string;
    type: ParamMeta["type"];
    /** gia tri in progress hieu luc (raw + scaled-view) */
    value: number | boolean | string;
    view: number | boolean | string;
    def: number | boolean | string;
    /** override in progress dat (null = dung mac dinh) */
    override: number | boolean | string | null;
    min?: number;
    max?: number;
    step?: number;
    int?: boolean;
    scale?: number;
    unit?: string;
    maxLen?: number;
    pattern?: string;
    note: string;
  }[];
}

export function paramCatalog(): { groups: ParamGroupOut[]; file: string } {
  const ov = getOverrides();
  const groups = GROUPS.map<ParamGroupOut>((name) => ({
    name,
    items: EDITABLE.filter((m) => m.group === name).map((m) => {
      const value = effectiveValue(m);
      const scale = m.scale ?? 1;
      return {
        key: m.key,
        type: m.type,
        value,
        view: typeof value === "number" ? Math.round((value / scale) * 1e6) / 1e6 : value,
        def: m.def,
        override: ov[m.key] ?? null,
        min: m.min,
        max: m.max,
        step: m.step,
        int: m.int,
        scale: m.scale,
        unit: m.unit,
        maxLen: m.maxLen,
        pattern: m.pattern,
        note: m.note,
      };
    }),
  }));
  return { groups, file: dataFile(OVERRIDE_FILE) };
}
