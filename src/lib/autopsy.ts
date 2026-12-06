// ─── autopsy — giai phau trade DA DONG (ca win lan loss) ────────────────────
//
// Vong hoc khep kin that user dat exit: "cai toi need is nhung trade enter win loss
// and hieu tai why loss tai why win tu that dua exit phan doan tot hon". Moi trade
// paper close (tp/sl/manual) will:
//   1. Code compute SAN bang chung tu klines that (klines Binance) in thoi gian
//      giu trade — MFE/MAE (gia tung di thuan/bat loi bao xa), R-multiple,
//      thoi gian giu, do nhieu each klines so voi SL. Day is khoi "path" — chuan
//      nhu checks block o prompt duyet trade: LLM KHONG is mau thuan/bia so.
//   2. LLM (same the LLM pool voi Risk Officer) read entry snapshot + outcome +
//      khoi path, tra ve {"tag","why[]","lesson"} — tag is nhan che do
//      win/loss (sl_too_tight, good_entry, whipsaw…), why trich field=value,
//      lesson is MOT cau hanh dong cho cac trade after.
//   3. Ket qua luu JSON enter cot AutoTrade.autopsy + day tin Telegram.
//   4. Khi engine chuan is enter trade new, recentAutopsyLessons() nap toi da 5
//      bai gan most of CHINH cap that enter prompt duyet (LlmSetup.lessons) →
//      Risk Officer phan above hau qua that, not only metrics train.
//
// Fail-safe: autopsy chay fire-and-forget (not block cycle/watcher), error
// fetch/DB/parse only log, not bao gio anh huong trade hay von.

import { db } from "./db";
import { isFlashMethod } from "./unified-balance";
// TACH FLASH - flash la vi lab rieng: khong autopsy (LLM + TG) lenh flash.
import { fetchKlinesDirect } from "./klines-direct";
import { msgAutopsy } from "./tg-msgs";
import { effectiveChatId, effectiveToken, tgSendMessage } from "./telegram-store";
import { tgMuted } from "./tg-alerts";
import type { Kline } from "./types";
import {
  AUTOPSY_ON,
  LLM_MODEL_DEFAULT,
  LLM_TIMEOUT_MS,
  LLM_URL_DEFAULT,
  pval,
} from "./params";
import {
  llmEnvEndpoint,
  llmMaxTokens,
  poolPrimary,
  resolveLlmModel,
  stripThink,
  TF_MINUTES,
} from "./llm";
import { chatWithPool } from "./llm-pool";

/** telegram san sang not yet — same cong thuc engine.ts (token + chat-id effective). */
const tgReady = (): boolean => Boolean(effectiveToken().token && effectiveChatId().id);

// ─── types ────────────────────────────────────────────────────────────────────

/** Bang chung duong gia compute bang code — ground truth cho LLM. */
export interface AutopsyEvidence {
  /** max favorable excursion % gia theo phia trade — gia tung di thuan xa most */
  mfePct: number;
  /** max adverse excursion % gia theo phia trade — gia tung di nguoc sau most */
  maePct: number;
  /** pnl ROI % / (sl% × leverage) — win/loss bao nhieu lan R already risking */
  rMultiple: number;
  /** so phut giu trade */
  durMin: number;
  /** bien do klines trung binh % gia in thoi gian giu (do nhieu vs SL) */
  noisePct: number;
  /** so klines in cua book giu trade */
  candles: number;
  /** cua book klines has phu toi luc enter trade not (false = du lieu thieu — LLM
   *  must phan above entry/outcome thoi) */
  covered: boolean;
  regime: string;
  /** SL price from entry +/- slPct */
  slPrice: number;
  /** adverse extreme price (min low LONG / max high SHORT) */
  maePrice: number;
  /** how far price went beyond SL in price (0 if SL never touched) */
  slOvershootPrice: number;
  /** how far price went beyond SL in % price (maePct - slPct) */
  slOvershootPct: number;
  /** overshoot as % of SL distance */
  slOvershootOfSl: number;
  slExceeded: boolean;
  /** minutes entry -> first candle touching SL (-1 if never) */
  timeToSlMin: number;
  /** MFE in first 3 candles after entry */
  earlyMfePct: number;
  /** minutes entry -> first reach 0.3x SL favorable (-1 if never) */
  timeToFavorableMin: number;
  /** forward SL tag */
  slTag: string;
  /** forward candles after exit */
  forwardCandles: number;
  /** minutes exit -> price back to entry (-1 if never) */
  timeToReversalMin: number;
  /** minutes exit -> price to TP (-1 if never) */
  timeToTpAfterSlMin: number;
}

/** JSON luu enter AutoTrade.autopsy. */
export interface AutopsyJson {
  outcome: "win" | "loss";
  exitKind: string;
  entryOrig: number;
  entryAvg: number;
  dcaCount: number;
  dcaPrices: number[];
  slOrigPct: number;
  slAfterDcaPct: number;
  slExceeded: boolean;
  /** nhan 1-3 tu snake_case — che do win/loss (sl_too_tight, good_entry…) */
  tag: string;
  /** toi da 3 ly do, each ly do trich field=value */
  why: string[];
  /** MOT cau hanh dong cho cac trade after */
  lesson: string;
  edgeEligible: boolean;
  ev: AutopsyEvidence;
  ms: number;
  at: number;
  model: string;
}

/** Du lieu trade need autopsy — copy tu prisma row (Date → epoch ms) tai caller. */
export interface AutopsyTradeInput {
  id: string;
  symbol: string;
  interval: string;
  side: string; // LONG | SHORT
  /** Original entry before any DCA; entryPrice remains the persisted current average. */
  entryPrice: number;
  entryOrig?: number;
  entryAvg?: number;
  dcaCount?: number;
  dcaPrices?: number[];
  slOrigPct?: number;
  slAfterDcaPct?: number;
  slExceeded?: boolean;
  entryTime: number; // epoch ms
  exitPrice: number;
  exitTime: number; // epoch ms
  slPct: number;
  tpPct: number;
  leverage: number;
  stakePct: number | null;
  pnlPct: number | null;
  exitKind: string | null;
  prob: number | null;
  acc: number | null;
  auc: number | null;
  score: number | null;
  llmVerdict: string | null;
  llmReason: string | null;
  methodId?: string | null;
}

// ─── evidence — compute tu klines that, not cho LLM dung enter ─────────────────────

/**
 * MFE/MAE/nhieu/R tu mang klines (already loc cua book giu trade o caller). Klines nap
 * limited should `covered` do caller quyet dinh (klines dau has phu before entry?).
 * Gia tri % luon kep duong [0, 999] — klines h/l lech entry theo phia thuan/nguoc.
 */
export function computeRegime(klines: Array<Kline>): string {
  if (klines.length < 10) return "unknown";
  const closes = klines.map((k) => k.c).filter((c) => c > 0);
  if (closes.length < 10) return "unknown";
  const avg = (a: Array<number>): number => a.reduce((s, v) => s + v, 0) / a.length;
  const last10 = closes.slice(-10);
  const prev10 = closes.slice(-20, -10);
  const sma10 = avg(last10);
  const sma20 = closes.length >= 20 ? avg(closes.slice(-20)) : avg(closes);
  const prevSma = prev10.length >= 10 ? avg(prev10) : sma10;
  const slope = prevSma > 0 ? ((sma10 - prevSma) / prevSma) * 100 : 0;
  const last = closes.at(-1) ?? 0;
  let hi = 0;
  let lo = Number.POSITIVE_INFINITY;
  for (const k of klines.slice(-20)) {
    if (k.h > hi) hi = k.h;
    if (k.l < lo) lo = k.l;
  }
  const rangePct = last > 0 ? ((hi - lo) / last) * 100 : 0;
  if (sma10 > sma20 * 1.001 && slope > 0.15) return "trend_up";
  if (sma10 < sma20 * 0.999 && slope < -0.15) return "trend_down";
  if (rangePct < 1.0) return "chop";
  return "range";
}

export function computeEvidence(klines: Kline[], input: AutopsyTradeInput): AutopsyEvidence {
  const long = input.side !== "SHORT";
  const entry = (input.entryOrig ?? input.entryPrice) > 0 ? (input.entryOrig ?? input.entryPrice) : klines[0]?.o ?? 0;
  let mfe = 0;
  let mae = 0;
  let noiseSum = 0;
  let n = 0;
  const slPctVal = input.slOrigPct ?? input.slPct ?? 0;
  const slPrice = entry > 0 ? (long ? entry * (1 - slPctVal / 100) : entry * (1 + slPctVal / 100)) : 0;
  let maePrice = entry;
  let timeToSlMin = -1;
  let earlyMfe = 0;
  let timeToFavorableMin = -1;
  const favThreshold = slPctVal * 0.3;
  let kIdx = 0;
  for (const k of klines) {
    if (entry <= 0) break;
    // thuan = gia di THEO PHIA trade (LONG up / SHORT down); bat loi = nguoc lai.
    // Save y SIGN: SHORT adverse is gia VUOT entry up above → (h−entry), not
    // must (entry−h) — ban dau viet nguoc lam MAE SHORT luon 0 (test bat is).
    const fav = long ? ((k.h - entry) / entry) * 100 : ((entry - k.l) / entry) * 100;
    const adv = long ? ((entry - k.l) / entry) * 100 : ((k.h - entry) / entry) * 100;
    if (fav > mfe) mfe = fav;
    if (kIdx < 3 && fav > earlyMfe) earlyMfe = fav;
    if (timeToFavorableMin < 0 && favThreshold > 0 && fav >= favThreshold) {
      timeToFavorableMin = Math.max(0, Math.round(((k.t - input.entryTime) / 60_000) * 10) / 10);
    }
    if (adv > mae) {
      mae = adv;
      maePrice = long ? k.l : k.h;
    }
    if (timeToSlMin < 0 && slPctVal > 0 && adv >= slPctVal) {
      timeToSlMin = Math.max(0, Math.round(((k.t - input.entryTime) / 60_000) * 10) / 10);
    }
    if (k.c > 0) {
      noiseSum += ((k.h - k.l) / k.c) * 100;
      n += 1;
    }
    kIdx += 1;
  }
  const clamp = (x: number): number => Math.min(999, Math.max(0, Math.round(x * 100) / 100));
  const slRoi = Math.abs(input.slPct) * input.leverage;
  const slOvershootPctRaw = Math.max(0, mae - slPctVal);
  const slOvershootPriceRaw = entry > 0 ? (long ? Math.max(0, slPrice - maePrice) : Math.max(0, maePrice - slPrice)) : 0;
  const slOvershootOfSlRaw = slPctVal > 0 ? (slOvershootPctRaw / slPctVal) * 100 : 0;
  const pnl = input.pnlPct ?? 0;
  return {
    mfePct: clamp(mfe),
    maePct: clamp(mae),
    rMultiple: slRoi > 0 ? Math.round((pnl / slRoi) * 100) / 100 : 0,
    durMin: Math.max(0, Math.round(((input.exitTime - input.entryTime) / 60_000) * 10) / 10),
    noisePct: n > 0 ? clamp(noiseSum / n) : 0,
    candles: klines.length,
    covered: false, // caller set,
    regime: computeRegime(klines),
    slPrice: Math.round(slPrice * 1000000) / 1000000,
    maePrice: Math.round(maePrice * 1000000) / 1000000,
    slOvershootPrice: Math.round(slOvershootPriceRaw * 1000000) / 1000000,
    slOvershootPct: clamp(slOvershootPctRaw),
    slOvershootOfSl: clamp(slOvershootOfSlRaw),
    slExceeded: entry > 0 && slPctVal > 0 && mae > slPctVal,
    timeToSlMin,
    earlyMfePct: clamp(earlyMfe),
    timeToFavorableMin,
    slTag: "NOT_SL",
    forwardCandles: 0,
    timeToReversalMin: -1,
    timeToTpAfterSlMin: -1
  };
}

/** Filter klines for the book holding the trade (bao ca klines chua entry) + tu cham `covered`. */
export function klinesInWindow(klines: Kline[], input: AutopsyTradeInput): { ks: Kline[]; covered: boolean } {
  const tfMin = TF_MINUTES[input.interval] ?? 15;
  const from = input.entryTime - tfMin * 60_000; // klines chua entry
  const to = input.exitTime;
  const ks = klines.filter((k) => k.t >= from && k.t <= to);
  const covered = ks.length > 0 && ks[0].t <= input.entryTime;
  return { ks, covered };
}

/** Forward 10 candles after SL — REVERSED / CONTINUED / UNKNOWN / NOT_SL. */
export function computeForwardTag(fwdKs: Kline[], input: AutopsyTradeInput, ev: AutopsyEvidence): { slTag: string; forwardCandles: number; timeToReversalMin: number; timeToTpAfterSlMin: number } {
  const long = input.side !== "SHORT";
  const entry = (input.entryOrig ?? input.entryPrice) > 0 ? (input.entryOrig ?? input.entryPrice) : 0;
  const slPctVal2 = input.slOrigPct ?? input.slPct ?? 0;
  const tpPctVal = input.tpPct ?? 0;
  if (!entry || input.exitKind !== "sl" || ev.timeToSlMin < 0) return { slTag: "NOT_SL", forwardCandles: fwdKs.length, timeToReversalMin: -1, timeToTpAfterSlMin: -1 };
  if (fwdKs.length < 3) return { slTag: "UNKNOWN", forwardCandles: fwdKs.length, timeToReversalMin: -1, timeToTpAfterSlMin: -1 };
  let timeToReversalMin = -1;
  let timeToTpAfterSlMin = -1;
  let continued = false;
  for (const k of fwdKs) {
    const backToEntry = long ? k.l <= entry : k.h >= entry;
    if (backToEntry && timeToReversalMin < 0) timeToReversalMin = Math.max(0, Math.round(((k.t - input.exitTime) / 60_000) * 10) / 10);
    const toTp = long ? k.h >= entry * (1 + tpPctVal / 100) : k.l <= entry * (1 - tpPctVal / 100);
    if (toTp && timeToTpAfterSlMin < 0) timeToTpAfterSlMin = Math.max(0, Math.round(((k.t - input.exitTime) / 60_000) * 10) / 10);
    const fwdAdv = long ? ((entry - k.l) / entry) * 100 : ((k.h - entry) / entry) * 100;
    if (fwdAdv >= slPctVal2 * 2) continued = true;
  }
  if (timeToReversalMin >= 0) return { slTag: timeToTpAfterSlMin >= 0 ? "REVERSED_TO_TP" : "REVERSED", forwardCandles: fwdKs.length, timeToReversalMin, timeToTpAfterSlMin };
  if (continued) return { slTag: "CONTINUED", forwardCandles: fwdKs.length, timeToReversalMin: -1, timeToTpAfterSlMin: -1 };
  return { slTag: "UNKNOWN", forwardCandles: fwdKs.length, timeToReversalMin: -1, timeToTpAfterSlMin: -1 };
}

// ─── prompt — evidence block chen san, LLM only dien giai ─────────────────────

const AUTOPSY_SYSTEM_PROMPT = [
  "You are the post-mortem analyst of a crypto futures paper-trading bot. Treat entryOrig, original SL, DCA count, slExceeded, duration and path as ground truth. Never let a positive PnL hide an SL violation, DCA rescue, invalid duration, or noise wider than 2x original SL. Code enforces these risk tags and lessons after your response.",
  'The "path" block is computed by code from real candles: treat it as ground truth — never contradict it, never invent numbers absent from it.',
  "Reply with ONLY one JSON object:",
  '{"tag":"...","why":["..."],"lesson":"..."}',
  "Suggested tags: good_entry, winners_watch, wrong_dir, noise_stop, normal_sl, trail_early, manual, unknown. Do not label every trail exit a win.",
  "why = max 3 bullets, each under 120 characters, each quoting the exact field=value it relies on (entry/outcome/path blocks). No markdown.",
  "lesson = ONE actionable sentence under 160 characters about what to do differently for FUTURE entries on similar setups (SL placement, timing, side, model quality, noise) — concrete, not generic advice.",
  "Do not propose changing the bot's code, do not mention being an AI, English only.",
].join(" ");

const AUTOPSY_SCHEMA = {
  type: "object",
  properties: {
    tag: { type: "string" },
    why: { type: "array", items: { type: "string" } },
    lesson: { type: "string" },
  },
  required: ["tag", "why", "lesson"],
};

/** prompt giai phau — export cho test kiem evidence block that not need server. */
export function autopsyPrompt(input: AutopsyTradeInput, ev: AutopsyEvidence): { system: string; user: string } {
  const entryOrig = input.entryOrig ?? input.entryPrice;
  const entryAvg = input.entryAvg ?? input.entryPrice;
  const slOrigPct = input.slOrigPct ?? input.slPct;
  const rr = slOrigPct > 0 ? input.tpPct / slOrigPct : 0;
  const pnl = input.pnlPct ?? 0;
  const outcome = pnl > 0 ? "WIN" : "LOSS";
  const modelLine =
    input.prob != null
      ? `model: prob=${input.prob.toFixed(2)} (P up) val_acc=${(input.acc ?? 0).toFixed(2)}% val_auc=${(input.auc ?? 0).toFixed(2)} score=${(input.score ?? 0).toFixed(2)}`
      : "model: not recorded (manual/legacy entry)";
  const officer =
    input.llmVerdict != null
      ? `risk_officer: verdict=${input.llmVerdict}${input.llmReason ? ` reason="${input.llmReason.slice(0, 120)}"` : ""}`
      : "risk_officer: not reviewed";
  const isForce = input.methodId === "force";
  const isPlaceholder = isForce && input.prob === 0.5 && (input.acc ?? 0) === 0 && input.auc === 0.5;
  const forceLine = isForce
    ? "entry_type=FORCE — user force-opened because engine MISSED this setup. Engine non-entry was WRONG. Lesson must state: when the same confluence reappears, engine should ENTER, do not wait/block."
    : "";
  const modelLineEff = isPlaceholder
    ? "model: placeholder (force) — real scan prob/acc/auc were not passed at force time, do not trust prob 0.5 / acc 0 / auc 0.5"
    : modelLine;
  const pathLines: string[] =
    ev.candles > 0
      ? [
          `mfe_check: max favorable ${ev.mfePct.toFixed(2)}% vs tp ${input.tpPct.toFixed(2)}% — price ${ev.mfePct >= input.tpPct ? "DID reach the TP zone" : "NEVER reached the TP zone"}`,
          `mae_check: max adverse ${ev.maePct.toFixed(2)}% vs original sl ${slOrigPct.toFixed(2)}% — the SL zone was ${ev.maePct >= slOrigPct ? "touched" : "never touched"}`,
          `sl_check: slPrice=${ev.slPrice} originalSl=${slOrigPct.toFixed(2)}%price afterDcaSl=${(input.slAfterDcaPct ?? input.slPct).toFixed(2)}%price mae=${ev.maePct.toFixed(2)}%price overshoot=${ev.slOvershootPct.toFixed(2)}%price (${ev.slOvershootOfSl.toFixed(0)}% of original SL) slExceeded=${input.slExceeded === true || ev.slExceeded} timeToSl=${ev.timeToSlMin >= 0 ? ev.timeToSlMin.toFixed(1) + "min" : "never"}`,
          `early_check: earlyMFE=${ev.earlyMfePct.toFixed(2)}%price in first 3 candles, timeToFavorable=${ev.timeToFavorableMin >= 0 ? ev.timeToFavorableMin.toFixed(1) + "min" : "never"} (need ${(slOrigPct * 0.3).toFixed(2)}%price = 0.3x original SL) — entry ${ev.timeToFavorableMin >= 0 ? "DID go favorable immediately" : "did NOT go favorable immediately"}`,
          `sl_forward: slTag=${ev.slTag} forward=${ev.forwardCandles} candles reversed=${ev.timeToReversalMin >= 0 ? ev.timeToReversalMin.toFixed(1) + "min to entry" : "never"} toTP=${ev.timeToTpAfterSlMin >= 0 ? ev.timeToTpAfterSlMin.toFixed(1) + "min" : "never"}` ,
          `noise_check: avg candle range ${ev.noisePct.toFixed(2)}% vs original sl ${slOrigPct.toFixed(2)}% — per-candle noise is ${slOrigPct > 0 ? (ev.noisePct / slOrigPct).toFixed(2) : "0"}x the stop`,
          `path_check: ${ev.candles} candles over ${ev.durMin.toFixed(2)}min${ev.covered ? ", window fully covered" : ", window PARTIALLY covered (data missing near entry)"}`,
        ]
      : ["path_check: candle data unavailable — rely on entry/outcome only"];
  const user = [
    `POST-MORTEM of a CLOSED paper trade — outcome ${outcome}. Explain why and give one lesson.`,
    `pair=${input.symbol} tf=${input.interval} side=${input.side}`,
    `entry: entryOrig=${entryOrig} entryAvg=${entryAvg} dcaCount=${input.dcaCount ?? 0} dcaPrices=${(input.dcaPrices ?? []).join(",") || "none"} slOrig=${slOrigPct.toFixed(2)}%price slAfterDCA=${(input.slAfterDcaPct ?? input.slPct).toFixed(2)}%price exit=${input.exitPrice} sl=${slOrigPct.toFixed(2)}%price tp=${input.tpPct.toFixed(2)}%price lev=x${input.leverage} rr=1:${rr.toFixed(2)} stake=${input.stakePct ?? 100}%equity`,
    ...(forceLine ? [forceLine] : []),
    modelLineEff,
    officer,
    `outcome: exit=${input.exitPrice} kind=${input.exitKind ?? "manual"} pnl_roi=${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}% r=${ev.rMultiple >= 0 ? "+" : ""}${ev.rMultiple.toFixed(2)}x held=${ev.durMin.toFixed(2)}min`,
    "path (computed by code from candles — ground truth, do NOT recompute or contradict):",
    ...pathLines,
    'Reply ONLY one JSON object: {"tag":"...","why":["..."],"lesson":"..."}',
  ].join("\n");
  return { system: AUTOPSY_SYSTEM_PROMPT, user };
}

// ─── sanitize — dau exit model not is tin tuong ─────────────────────────────

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);

/** Ep dau exit LLM ve hinh dang an toan; lesson rong → null (coi nhu hong). */
export function sanitizeAutopsy(raw: unknown, model: string, ms: number, input: AutopsyTradeInput, ev: AutopsyEvidence): AutopsyJson | null {
  const o = (raw ?? {}) as { tag?: unknown; why?: unknown; lesson?: unknown };
  const tag = typeof o.tag === "string" ? slugify(o.tag) : "";
  const why = Array.isArray(o.why)
    ? o.why
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .slice(0, 3)
        .map((x) => x.trim().slice(0, 160))
    : [];
  let lesson = typeof o.lesson === "string" ? o.lesson.trim().slice(0, 360) : "";
  if (!lesson) return null;
  const outcome = (input.pnlPct ?? 0) > 0 ? "win" : "loss";
  let finalTag = tag || "unlabeled";
  const originalSl = input.slOrigPct ?? input.slPct;
  const slExceeded = input.slExceeded === true || ev.slExceeded || (originalSl > 0 && ev.maePct > originalSl);
  const tfMin = TF_MINUTES[input.interval] ?? 15;
  const invalidDuration = ev.durMin < Math.max(1, tfMin * 0.01);
  const slTooTight = originalSl > 0 && ev.noisePct > originalSl * 2;
  const dcaCount = Math.max(0, input.dcaCount ?? 0);
  const edgeEligible = !slExceeded && dcaCount === 0 && !invalidDuration && !slTooTight;
  const entryOrig = input.entryOrig ?? input.entryPrice;
  const entryAvg = input.entryAvg ?? input.entryPrice;
  const dcaDetail = dcaCount > 0
    ? `, DCA x${dcaCount} to avg ${entryAvg}, stake ${input.stakePct ?? 100}%`
    : "";
  if (slExceeded) {
    finalTag = "sl_violation";
    lesson = `${input.symbol} ${input.interval} ${input.side}: entryOrig=${entryOrig}, MAE +${ev.maePct.toFixed(2)}% > SL ${originalSl.toFixed(2)}%;${dcaDetail || " no DCA"} closed ${input.exitKind ?? "manual"} after ${Math.round(ev.durMin * 60)}s. Noise ${ev.noisePct.toFixed(2)}% (${originalSl > 0 ? (ev.noisePct / originalSl).toFixed(1) : "n/a"}x SL): SL too tight; skip if SL needs > param, never widen by DCA.`;
  } else if (dcaCount > 0 && outcome === "win") {
    finalTag = "dca_rescue";
    lesson = `DCA rescued a losing path with ${dcaCount} adds (risk x${dcaCount + 1}); this is recovery, not entry edge. Do not widen SL with DCA.`;
  } else if (invalidDuration) {
    finalTag = "invalid_duration";
    lesson = `Duration ${Math.round(ev.durMin * 60)}s is invalid for ${input.interval}; exclude this trade from edge samples.`;
  } else if (slTooTight) {
    finalTag = "sl_too_tight";
    lesson = `Noise ${ev.noisePct.toFixed(2)}% is ${(ev.noisePct / originalSl).toFixed(1)}x SL ${originalSl.toFixed(2)}%; skip if SL needs to exceed the parameter. Do not widen SL with DCA.`;
  }
  const deterministicRiskTag = ["sl_violation", "dca_rescue", "invalid_duration", "sl_too_tight"].includes(finalTag);
  // Code-enforce: WIN not is de xuat SL/TP, LOSS noise_stop not is change SL/TP
  const isForceWin = input.methodId === "force" && outcome === "win";
  if (outcome === "win" && !isForceWin && !deterministicRiskTag && /\bsl\b|stop|\btp\b|take-profit|tighten|increase.*stop|adjust.*sl/i.test(lesson)) {
    lesson = "winners_watch: keep SL/TP unchanged, winning setup, no config change";
  }
  if (isForceWin && !lesson.startsWith("FORCE_MISSED")) {
    lesson = `FORCE_MISSED: engine missed this setup, user had to force-open, next time with same confluence ENTER do not wait/block. ${lesson}`;
  }
  if (outcome === "win" && !deterministicRiskTag && (finalTag === "noise_stop" || finalTag === "wrong_dir" || finalTag === "sl_too_tight")) finalTag = "good_entry";
  if (outcome === "loss" && finalTag === "noise_stop" && /tighten|increase|adjust|change.*sl|change.*tp/i.test(lesson)) {
    lesson = "noise_stop: price hit SL then reversed, noise, do not change SL/TP";
  }
  // EVIDENCE CHECK — XRP 30m LONG -21.18%: held 164min / 6 candles, MAE 2.02% = SL, MFE <50% TP
  // => normal SL hit, KHONG phai wrong_dir. wrong_dir chi when chet in nen 1 + MFE <20% TP.
  if (outcome === "loss" && finalTag === "wrong_dir") {
    const isImmediate = ev.candles <= 2 && ev.durMin <= tfMin * 1.5;
    const mfeRatio = input.tpPct > 0 ? ev.mfePct / input.tpPct : 0;
    if (!isImmediate || mfeRatio >= 0.2) {
      finalTag = "normal_sl";
      lesson = `normal_sl: hit SL after ${ev.durMin.toFixed(0)}min / ${ev.candles} candles, MFE ${ev.mfePct.toFixed(2)}% vs TP ${input.tpPct.toFixed(2)}% — normal SL hit, not wrong_dir, do not change SL/TP`;
    }
  }
  // TRAIL-EXIT: trade thoat bang trailing stop not must SL — not gan normal_sl/wrong_dir
  if (input.exitKind === "trail" && !deterministicRiskTag) {
    finalTag = outcome === "win" ? "winners_watch" : "trail_exit";
    lesson = outcome === "win"
      ? `Trail exit closed at ROI ${(input.pnlPct ?? 0).toFixed(2)}%; monitor the setup, but this alone does not establish an entry edge.`
      : `Trail exit closed at ROI ${(input.pnlPct ?? 0).toFixed(2)}%; review the original entry path before treating it as a stop-loss sample.`;
  }
  return {
    outcome,
    exitKind: input.exitKind ?? "manual",
    entryOrig,
    entryAvg,
    dcaCount,
    dcaPrices: input.dcaPrices ?? [],
    slOrigPct: originalSl,
    slAfterDcaPct: input.slAfterDcaPct ?? input.slPct,
    slExceeded,
    tag: finalTag,
    why,
    lesson: lesson.slice(0, 360),
    edgeEligible,
    ev,
    ms,
    at: Date.now(),
    model: model.slice(0, 60),
  };
}

// ─── chay giai phau — fetch klines → goi LLM → luu DB → Telegram ────────────────

/** goi llama — same nhip /v1/chat/completions voi llm.ts (schema + retry 400).
 *  Export cho test (test-autopsy.mts gui enter mock server, kiem correct payload). */
export async function autopsyLlmCall(url: string, model: string, system: string, user: string): Promise<{ text: string; ms: number } | null> {
  const started = Date.now();
  try {
    const modelId = await resolveLlmModel(url, model);
    const primary = poolPrimary(url, modelId);
    const pr = await chatWithPool(
      {
        system,
        user,
        temperature: 0,
        maxTokens: llmMaxTokens(),
        schema: AUTOPSY_SCHEMA,
        schemaName: "autopsy",
      },
      {
        primary,
        timeoutMs: pval("LLM_TIMEOUT_MS", LLM_TIMEOUT_MS),
        schemaRetry: true,
        schemaFirst: true,
      },
    );
    if (!pr.ok || !pr.res) return null;
    const j = (await pr.res.json()) as { choices?: { message?: { content?: string; reasoning_content?: string; reasoning?: string } }[] };
    const msg = j.choices?.[0]?.message;
    const content = (msg?.content ?? "").trim();
    const reasoning = (msg?.reasoning_content ?? msg?.reasoning ?? "").trim();
    const text = content || (reasoning ? `[think-only — ${reasoning.length} chars of reasoning, no JSON; disable think: --jinja --reasoning-budget 0] ${reasoning.slice(0, 300)}` : "");
    return { text, ms: Date.now() - started };
  } catch {
    return null;
  }
}

/** Regex + JSON.parse + sanitize mot phan hoi llama — export cho test.
 *  (0.2.90) strip <think> before when match — model think-mode nhet reasoning
 *  has dau {} enter content khien regex greedy bat nham cap ngoac of think. */
export function parseAutopsyText(text: string, model: string, ms: number, input: AutopsyTradeInput, ev: AutopsyEvidence): AutopsyJson | null {
  const clean = stripThink(text);
  const candidates: string[] = [];
  const greedy = clean.match(/\{[\s\S]*\}/);
  if (greedy) candidates.push(greedy[0]);
  const lazy = clean.match(/\{[\s\S]*?\}/);
  if (lazy) candidates.push(lazy[0]);
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] !== '{') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < clean.length; j++) {
      const c = clean[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else {
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}') {
          depth--;
          if (depth === 0) { candidates.push(clean.slice(i, j + 1)); break; }
        }
      }
    }
  }
  const sorted = [...new Set(candidates)].sort((a, b) => b.length - a.length);
  for (const cand of sorted) {
    try {
      const parsed = JSON.parse(cand);
      const out = sanitizeAutopsy(parsed, model, ms, input, ev);
      if (out) return out;
    } catch {}
  }
  return null;
}

const inflight = new Set<string>(); // prevent double-run same mot trade (watcher + route)

/**
 * Giai phau mot trade DA DONG (win lan loss) — fire-and-forget, KHONG nem.
 * Caller: engine.closeTradeDirect + PATCH /api/autotrade close. Idempotent:
 * trade already has autopsy is skip; toi da AUTOPSY_TAKE klines 1000 is nap.
 */
export async function autopsyClosedTrade(row: {
  id: string;
  symbol: string;
  interval: string;
  side: string;
  entryPrice: number;
  entryOrig?: number;
  entryAvg?: number;
  dcaCount?: number;
  dcaPrices?: number[];
  slOrigPct?: number;
  slAfterDcaPct?: number;
  slExceeded?: boolean;
  entryTime: Date;
  slPct: number;
  tpPct: number;
  leverage: number;
  stakePct: number | null;
  status: string;
  exitPrice: number | null;
  exitTime: Date | null;
  pnlPct: number | null;
  exitKind: string | null;
  prob: number | null;
  acc: number | null;
  auc: number | null;
  score: number | null;
  llmVerdict: string | null;
  llmReason: string | null;
  methodId?: string | null;
  autopsy: string | null;
}, opts?: { url?: string; model?: string; force?: boolean }): Promise<AutopsyJson | null> {
  if (!pval("AUTOPSY_ON", AUTOPSY_ON)) return null;
  if (row.status !== "closed" || !row.exitTime) return null;
  if (row.autopsy && !opts?.force) return null; // already autopsied — do not re-autopsy (force thi mo lai)
  if (inflight.has(row.id)) return null;
  inflight.add(row.id);
  try {
    const input: AutopsyTradeInput = {
      ...row,
      entryAvg: row.entryAvg ?? row.entryPrice,
      entryTime: row.entryTime.getTime(),
      exitTime: row.exitTime.getTime(),
      exitPrice: row.exitPrice ?? 0,
    };
    // endpoint: ENV TRUOC (chuan chung ca app — llmEnvEndpoint read LLM_URL/
    // LLAMA_SERVER_URL) → opts (cfg engine luu in DB) → default.
    // 0.2.33 sua error that 01/11: thu tu old "opts → env" to cfg.llmUrl CU in
    // DB (vd http://127.0.0.8:8888 — settting still tu setup dau) win env, LLM
    // not tra loi → "skip luot autopsy this" — autopsy is write-once should MOI trade
    // close tu that not bao gio has bai hoc, /ai current "no autopsy yet"
    // du DB day trade. Env-first also is thu tu tai lieu o /api/ai-info
    // ("env win → cfg engine → default").
    const env = llmEnvEndpoint();
    const url = env.url || opts?.url?.trim() || LLM_URL_DEFAULT;
    const model = env.model || opts?.model?.trim() || LLM_MODEL_DEFAULT;
    // klines for the book holding the trade — thieu then still autopsy but path_check bao data thieu
    let ks: Kline[] = [];
    let covered = false;
    const tfMin = TF_MINUTES[input.interval] ?? 15;
    const durMin = Math.max(1, (input.exitTime - input.entryTime) / 60_000);
    const needed = Math.ceil(durMin / tfMin) + 10;
    const limit = Math.min(1000, Math.max(60, needed));
    try {
      ks = await fetchKlinesDirect(input.symbol, input.interval, limit, { endTime: input.exitTime });
      ({ ks, covered } = klinesInWindow(ks, input));
    } catch {
      // failed to fetch klines — autopsy on entry/outcome only
    }
    const baseEv = { ...computeEvidence(ks, input), covered };
    let fwdKs: Kline[] = [];
    try {
      const fwdEnd = input.exitTime + 10 * tfMin * 60_000;
      const allFwd = await fetchKlinesDirect(input.symbol, input.interval, 20, { endTime: fwdEnd });
      fwdKs = allFwd.filter((k) => k.t > input.exitTime);
    } catch {}
    const fwd = computeForwardTag(fwdKs, input, baseEv);
    const ev = { ...baseEv, ...fwd };
    const { system, user } = autopsyPrompt(input, ev);
    const call = await autopsyLlmCall(url, model, system, user);
    if (!call) {
      console.warn(`[autopsy] ${input.symbol} ${input.interval} — LLM no reply, rule-based fallback autopsy`);
      const fallback = sanitizeAutopsy(
        { tag: "unknown", why: [], lesson: "LLM unavailable; classify from verified trade evidence only." },
        model,
        0,
        input,
        ev,
      );
      if (!fallback) return null;
      await db.autoTrade.update({ where: { id: input.id }, data: { autopsy: JSON.stringify(fallback) } });
      return fallback;
    }
    const json = parseAutopsyText(call.text, model, call.ms, input, ev);
    if (json && json.outcome === "win" && json.edgeEligible && /\bsl\b|\btp\b|stop loss|take profit/i.test(json.lesson)) {
      json.lesson = "winners_watch: keep SL/TP unchanged, winning setup, no config change";
    }
    if (!json) {
      console.warn(`[autopsy] ${input.symbol} ${input.interval} — JSON/lesson corrupt, skip autopsy (${call.text.slice(0, 120)})`);
      return null;
    }
    await db.autoTrade.update({ where: { id: input.id }, data: { autopsy: JSON.stringify(json) } });
    console.log(
      `[autopsy] ${input.symbol} ${input.interval} ${input.side} ${json.outcome.toUpperCase()} · tag=${json.tag} · ${call.ms}ms — lesson: ${json.lesson}`,
    );
    if (tgReady() && !tgMuted("autopsy")) {
      try {
        await tgSendMessage(msgAutopsy(input, json), "HTML");
      } catch {
        // telegram is phu — not block
      }
    }
    return json;
  } catch (e) {
    console.error(`[autopsy] failed: ${e instanceof Error ? e.message : e}`);
    return null;
  } finally {
    inflight.delete(row.id);
  }
}

// ─── backfill — hoi dong bo autopsy cho closed trade luc LLM dead ───────────

/**
 * Autopsy BO SUNG toi da `max` trade DONG that cot autopsy still TRONG (new most before).
 * Previous 0.2.33 autopsy is write-once: closed trade correct luc LLM dead/tunnel dut
 * is skip luot VINH VIEN (not retry) → /ai current "no autopsy yet" du
 * DB day closed trade — user hoi "in database already has du lieu but not yet dong
 * bo?" correct ban chat. Backfill is vong eventually-consistent: idempotent
 * (autopsyClosedTrade tu skip trade already autopsy + in progress autopsy), bound (toi da `max` each
 * luot × LLM_TIMEOUT_MS), chay dinh ky tu engine scheduler — not dung trade
 * hay von, LLM dead only is luot this skip, luot after autopsy tiep.
 */
export async function autopsyBackfill(max = 3): Promise<number> {
  if (!pval("AUTOPSY_ON", AUTOPSY_ON)) return 0;
  const rows = await db.autoTrade.findMany({
    // exitTime not null: row "closed" di dang thieu exitTime will not bao gio
    // autopsy is (autopsyClosedTrade skip) — not loai then no chiem cho take:max
    // and block cac trade that new hon toi vo han
    // TACH FLASH - bo qua row flash (da co autopsy rieng, khong can them).
    where: { status: "closed", autopsy: null, exitTime: { not: null }, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
    orderBy: { exitTime: "desc" },
    take: max,
  });
  if (rows.length === 0) return 0;
  let done = 0;
  for (const r of rows) {
    const json = await autopsyClosedTrade(r).catch(() => null);
    if (json) done += 1;
  }
  const left = await db.autoTrade
    .count({ where: { status: "closed", autopsy: null, exitTime: { not: null }, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } })
    .catch(() => -1);
  console.log(
    `[autopsy] backfill — ${done}/${rows.length} trades autopsied (backfill)${left >= 0 ? ` · still ${left} trades waiting` : ""}`,
  );
  return done;
}

// ─── lessons — nap bai hoc enter prompt duyet trade new ──────────────────────────

/**
 * Toi da `take` bai hoc gan most of CHINH cap this (moi khung — khung different
 * same cap still is same con duong gia), new most before. Moi bai ≤ 440 ky tu,
 * kem ket qua that to Risk Officer thay hau qua, not only loi khuyen suong.
 * Error DB tra [] — prompt duyet still chay nhu 0.2.27.
 */
export async function recentAutopsyLessons(symbol: string, take = 5): Promise<string[]> {
  try {
    const rows = await db.autoTrade.findMany({
      where: { symbol: symbol.toUpperCase(), status: "closed", autopsy: { not: null } },
      orderBy: { exitTime: "desc" },
      take,
      select: { interval: true, side: true, exitKind: true, pnlPct: true, autopsy: true, methodId: true },
    });
    const out: string[] = [];
    for (const r of rows) {
      if (!r.autopsy) continue;
      try {
        const a = JSON.parse(r.autopsy) as Partial<AutopsyJson>;
        if (!a.lesson) continue;
        if (a.tag === "trail_win" && a.edgeEligible === undefined) continue;
        const pnl = r.pnlPct ?? 0;
        const forceTag = (r as { methodId?: string | null }).methodId === "force" ? " [FORCE-MISSED]" : "";
        const head = `[${r.interval} ${r.side} ${r.exitKind ?? "manual"}${forceTag} ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}% ROI · tag=${a.tag ?? "?"}]`;
        out.push(`${head} ${a.lesson}`.slice(0, 440));
      } catch {
        // JSON hong — skip bai this
      }
    }
    const evo = await spyEvolutionSummary().catch(() => [] as string[]);
    return [...evo, ...out];
  } catch {
    return [];
  }
}

/**
 * Toi da `take` bai hoc giai phau of cac trade DA DONG BANG FLIP (exitKind="flip")
 * of CHINH cap this — vong hoc RIENG cho flip gate. Bai hoc chung (recentAutopsy
 * Lessons) tron moi exitKind should tin hieu flip is pha loang boi entry wins/losses;
 * ham this only giu flip outcomes → Risk Officer phan flip above bang chung flip.
 * Moi most before, each bai ≤ 220 ky tu kem ket qua that. Error DB tra [].
 *
 * Pha 1 (LLM-side fix): tach nguon bai hoc flip khoi entry. Pha 2 will them label
 * counterfactual cho XGBoost (xem TODO @ xgb.ts:tradeLessonsToSamples).
 */
export async function spyEvolutionSummary(): Promise<string[]> {
  try {
    const rows = await db.autoTrade.findMany({
      where: { status: "closed", autopsy: { not: null } },
      orderBy: { exitTime: "desc" },
      take: 100,
      select: { autopsy: true },
    });
    let win = 0, lose = 0, wrong = 0, noise = 0, neverTp = 0, opposite = 0, winners = 0;
    for (const r of rows) {
      try {
        const a = JSON.parse(r.autopsy || "{}") as Partial<AutopsyJson>;
        if (a.edgeEligible === false || (a.tag === "trail_win" && a.edgeEligible === undefined)) continue;
        const why = (a.why || []).join(" ");
        if (a.outcome === "win") win++; else if (a.outcome === "loss") lose++;
        if (a.tag === "wrong_dir") {
          wrong++;
          if (why.includes("noise")) noise++;
          if (why.includes("NEVER")) neverTp++;
          if (why.includes("opposite immediately")) opposite++;
        }
        if (a.tag === "winners_watch") winners++;
      } catch {}
    }
    // 24h that - de tien hoa tu 3 wrong tro len, khong doi 100 lenh
    let g24 = 0;
    try {
      const cutoff = new Date(Date.now() - 24*60*60*1000);
      const gRows = await db.autoTrade.findMany({ where: { status: "closed", exitTime: { gte: cutoff }, autopsy: { not: null } }, orderBy: { exitTime: "desc" }, take: 30, select: { autopsy: true, methodId: true } });
      for (const gr of gRows) {
        if ((gr as any).methodId === "force") continue;
        try {
          const a = JSON.parse(gr.autopsy || "{}") as Partial<AutopsyJson>;
          if (a.edgeEligible !== false && !(a.tag === "trail_win" && a.edgeEligible === undefined) && a.tag === "wrong_dir") g24++;
        } catch {}
      }
    } catch {}
    if (!rows.length) return [];
    const wrongRate = lose > 0 ? Math.round((wrong / lose) * 100) : 0;
    const evoLv = g24 >= 8 ? `EVOLUTION LV2 REQUIRE_CONFIRM - 24h wrong ${g24}>=8` : g24 >= 3 ? `EVOLUTION LV1 - 24h wrong ${g24}>=3 bat dau tien hoa` : `EVOLUTION LV0 - 24h wrong ${g24}<3 chua tien hoa`;
    return [`[SPY EVOLUTION - ${rows.length} lenh gan nhat: win ${win} / lose ${lose} - wrong_dir ${wrong} (${wrongRate}% so loss) - noise>SL ${noise} - NEVER TP ${neverTp} - opposite immediately ${opposite} - winners_watch ${winners} | 24h: wrong ${g24}/30 - ${evoLv}] Neu wrong_dir high: doi 1 nen dong dung huong + trend 5m dong thuan, khong vao nguoc song, khong vao when noise > SL`];
  } catch { return []; }
}

export async function recentFlipLessons(symbol: string, take = 5): Promise<string[]> {
  try {
    const rows = await db.autoTrade.findMany({
      where: {
        symbol: symbol.toUpperCase(),
        status: "closed",
        exitKind: "flip",
        autopsy: { not: null },
      },
      orderBy: { exitTime: "desc" },
      take,
      select: { interval: true, side: true, pnlPct: true, autopsy: true },
    });
    const out: string[] = [];
    for (const r of rows) {
      if (!r.autopsy) continue;
      try {
        const a = JSON.parse(r.autopsy) as Partial<AutopsyJson>;
        if (!a.lesson) continue;
        const pnl = r.pnlPct ?? 0;
        const head = `[${r.interval} ${r.side} FLIP ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}% ROI · tag=${a.tag ?? "?"}]`;
        out.push(`${head} ${a.lesson}`.slice(0, 220));
      } catch {
        // JSON hong — skip bai this
      }
    }
    return out;
  } catch {
    return [];
  }
}

// ─── autopsy gate — lesson thanh gate chan that ─────────────────────────────
// >=2 wrong_dir LIEN TIEP gan nhat (24h, cung symbol+interval) -> BLOCK
// ==1 wrong_dir -> REQUIRE_CONFIRM (log + nhet canh bao vao prompt LLM)
// Con lai -> PASS. Loi DB -> PASS (fail-open, khong chan het lenh vi DB loi).
// Bo methodId=force (lenh tay) — chi tinh lenh engine.
export type AutopsyGateDecision = "PASS" | "BLOCK" | "REQUIRE_CONFIRM";
export interface AutopsyGateResult { decision: AutopsyGateDecision; wrongCount: number; reason: string; lessons: string[]; stats?: { total100: number; wrong100: number; wrongRate100: number; g24: number; win100: number; lose100: number }; }
export async function autopsyGate(symbol: string, interval: string): Promise<AutopsyGateResult> {
  try {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const rows = await db.autoTrade.findMany({
      where: { symbol: symbol.toUpperCase(), interval, status: "closed", exitTime: { gte: cutoff }, autopsy: { not: null } },
      orderBy: { exitTime: "desc" },
      take: 5,
      select: { interval: true, side: true, exitKind: true, pnlPct: true, autopsy: true, exitTime: true, methodId: true },
    });
    const filtered = rows.filter((r: any) => r.methodId !== "force");
    let consecutive = 0;
    const lessons: string[] = [];
    for (const r of filtered) {
      if (!r.autopsy) break;
      try {
        const parsed = JSON.parse(r.autopsy) as Partial<AutopsyJson>;
        if (parsed.edgeEligible === false || (parsed.tag === "trail_win" && parsed.edgeEligible === undefined)) continue;
        if (parsed.tag !== "wrong_dir") break;
        consecutive++;
        if (parsed.lesson) lessons.push(`[${r.interval} ${r.side} ${(r.pnlPct ?? 0).toFixed(2)}% tag=wrong_dir] ${parsed.lesson}`.slice(0, 220));
      } catch { break; }
    }
    if (consecutive >= 2) return { decision: "BLOCK", wrongCount: consecutive, reason: `${consecutive} wrong_dir lien tiep 24h ${symbol.toUpperCase()} ${interval} — ${lessons[0] ?? ""}`, lessons };
    if (consecutive === 1) return { decision: "REQUIRE_CONFIRM", wrongCount: 1, reason: `1 wrong_dir 24h ${symbol.toUpperCase()} ${interval} — ${lessons[0] ?? ""}`, lessons };
    // GLOBAL gate - wrong_dir revolution: thi truong dang wrong huong thi chan ca loai, khong chi tung cap
    try {
      const gRows = await db.autoTrade.findMany({
        where: { status: "closed", exitTime: { gte: cutoff }, autopsy: { not: null } },
        orderBy: { exitTime: "desc" },
        take: 30,
        select: { autopsy: true, methodId: true },
      });
      let gWrong = 0;
      for (const gr of gRows) {
        if ((gr as any).methodId === "force") continue;
        try {
          const a = JSON.parse(gr.autopsy || "{}") as Partial<AutopsyJson>;
          if (a.edgeEligible !== false && !(a.tag === "trail_win" && a.edgeEligible === undefined) && a.tag === "wrong_dir") gWrong++;
        } catch {}
      }
      // Thong ke that 100 lenh gan nhat (khong force) - thay hardcode 38/97%
      let total100 = 0, wrong100 = 0, win100 = 0, lose100 = 0;
      try {
        const hRows = await db.autoTrade.findMany({ where: { status: "closed", autopsy: { not: null } }, orderBy: { exitTime: "desc" }, take: 100, select: { autopsy: true, methodId: true } });
        for (const hr of hRows) {
          if ((hr as any).methodId === "force") continue;
          try {
            const pa = JSON.parse(hr.autopsy || "{}") as Partial<AutopsyJson>;
            if (pa.edgeEligible === false || (pa.tag === "trail_win" && pa.edgeEligible === undefined)) continue;
            total100++;
            if (pa.outcome === "win") win100++; else if (pa.outcome === "loss") lose100++;
            if (pa.tag === "wrong_dir") wrong100++;
          } catch {}
        }
      } catch {}
      const wrongRate100 = lose100 > 0 ? Math.round((wrong100 / lose100) * 100) : 0;
      const stats = { total100, wrong100, wrongRate100, g24: gWrong, win100, lose100 };
      if (gWrong >= 8) return { decision: "REQUIRE_CONFIRM", wrongCount: gWrong, reason: `EVOLUTION LV2 - GLOBAL wrong_dir ${gWrong}/30 lenh 24h (>=8 | thong ke 100 lenh: wrong_dir ${wrong100}/${total100}, ${wrongRate100}% so loss) - thi truong dang nguoc song, dung vao`, lessons, stats };
      if (gWrong >= 3) return { decision: "REQUIRE_CONFIRM", wrongCount: gWrong, reason: `EVOLUTION LV1 - GLOBAL wrong_dir ${gWrong}/30 lenh 24h (>=3 bat dau tien hoa | 100 lenh: wrong_dir ${wrong100}/${total100}) - can 1 nen dong dung huong + trend 5m dong thuan moi cho qua, khong vao nguoc song`, lessons, stats };
    } catch {}
    return { decision: "PASS", wrongCount: 0, reason: "", lessons: [] };
  } catch { return { decision: "PASS", wrongCount: 0, reason: "", lessons: [] }; }
}
