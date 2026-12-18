// ─── Auto trade (dry-run) — scan engine, ranking, position book, Telegram ────
//
// The auto engine answers two questions every cycle:
//   1. WHICH pair × timeframe looks best right now?  → scanAll() trains an
//      XGBoost model for EVERY watched pair on EVERY timeframe and ranks the
//      results by a composite quality score.
//   2. SHOULD a dry-run position be opened/closed?   → the best tradeable row
//      (bias ≠ NEUTRAL, auc/acc above thresholds) is traded with a virtual
//      capital; open positions are checked against SL/TP each cycle.
//
// Scan runs use difficulty 0 so every combo faces the SAME task — a fair
// ranking. Manual "Train" still persists + bumps difficulty per pair.

import type { EngineSettings, Kline } from "./types";
import { INTERVALS } from "./types";
import { biasFrom, runXgb, type WhaleReadout, type WhaleTag, type XgbBias, type XgbResult } from "./xgb";
import { LLM_MODEL_DEFAULT, LLM_URL_DEFAULT, type LlmSetup } from "./llm";
import { TRAIL_ROI_ARM, TRAIL_ROI_GIVEBACK, TRAIL_ROI_GIVEBACK_AFTER_TP1 } from "./trade-mgmt";
import {
  CONF_W,
  FLIP_PROB_MIN,
  FLIP_SCORE_EXTRA,
  NEAR_FRAC,
  NOISE_BAND,
  PROB_CAP,
  REGRESS_EPS,
  SIBLING_DISCOUNT,
  SHORT_PROB_MIN,
  SL_ROI_MAX,
  EV_GATE_MIN,
  TP_LEV_MODE,
  TP_LEV_REF,
  TP_LIQ_SAFE,
  clampStake,
  feeRoi,
  pval,
} from "./params";
import { agentGateTuple, agentIconOf, agentPresetOf } from "./agent-presets";
import { hardLev, hardSlRoiCap } from "./hard-limits";

// Knob live o ./params — MOT nguon config; re-export cho cho old not change path.
// feeRoi dinh nghia o ./params tu 0.2.78 (llm.ts need chinh cong thuc that that not
// is import autotrade — autotrade already import llm → vong); re-export to
// engine/tg-msgs/route giu nguyen import old.
export { CONF_W, NEAR_FRAC, REGRESS_EPS, feeRoi } from "./params";
import { fmtPrice } from "./i18n";
// TACH FLASH - lenh methodId=flash (vi lab rieng) khong vao bao cao TG.
// Helper LOCAL - khong import unified-balance: autotrade.ts bi bundle vao client
// (page /ai), unified-balance keo node:fs -> Turbopack build fail app-client chunk.
const isFlashMethod = (m?: string | null): boolean => typeof m === "string" && m.startsWith("flash");

// ─── Scan rows ────────────────────────────────────────────────────────────────

export interface ScanRow {
  symbol: string;
  interval: string;
  scanPrice?: number;
  acc: number;
  auc: number;
  prob: number;
  confidence: number;
  bias: XgbBias;
  slPct: number;
  tpPct: number;
  /** ATR multiplier retrained for this coin — live "dyn" entries re-apply it at entry time */
  atrCoef: number;
  score: number;
  samples: number;
  valSamples: number;
  horizon: number;
  trainedAt: number;
  /** whale footprint at the last closed candle — auto-entry skips "whale" */
  whale: WhaleReadout;
  /** best-ever run of this combo (from the FinetuneRun history) — 0 = no history */
  champAuc: number;
  champAcc: number;
  /** this retrain rolled measurably worse than the combo's best-ever model —
   *  auto-entry skips it until a train matches the champion again */
  regressed: boolean;
}

/**
 * Composite quality score — "how much do we trust this model's edge":
 *   (auc − 0.5) × 100   rank quality beyond a coin flip
 * + (acc − 50)          validation accuracy beyond a coin flip
 * + confidence × CONF_W how decisively the model leans at the last candle
 * (CONF_W = 15 in params.ts §7 — prob dau enter already qua calibration §6c,
 *  should "confidence" is so trung thuc, not con kieu 86% only to roi win 60%.)
 */
export const scoreFrom = (auc: number, acc: number, confidence: number): number =>
  Math.round(((auc - 0.5) * 100 + (acc - 50) + confidence * pval("CONF_W", CONF_W)) * 10) / 10;

export function scoreOf(res: XgbResult): number {
  return scoreFrom(res.auc, res.acc, res.suggestion.confidence);
}

export function rowOf(res: XgbResult, symbol: string, interval: string, scanPrice?: number): ScanRow {
  return {
    symbol,
    interval,
    ...(Number.isFinite(scanPrice) && scanPrice && scanPrice > 0 ? { scanPrice } : {}),
    acc: res.acc,
    auc: res.auc,
    prob: res.suggestion.prob,
    confidence: res.suggestion.confidence,
    bias: res.suggestion.bias,
    slPct: res.suggestion.slPct,
    tpPct: res.suggestion.tpPct,
    atrCoef: res.suggestion.atrCoef ?? 2.5,
    score: scoreOf(res),
    samples: res.samples,
    valSamples: res.valSamples,
    horizon: res.horizon,
    trainedAt: Date.now(),
    whale: res.whale ?? { volZ: 0, risk: 0, tag: "calm" as WhaleTag },
    champAuc: 0,
    champAcc: 0,
    regressed: false,
  };
}

/** Cong tradeable dung chung MOI tang: open trade, bu DCA, best-pick. minScore = 0
 *  nghia is not cham diem (giu backward-compat cho test); engine luon truyen
 *  nguong chung cfg.minScore. Model below nguong nao in ba (AUC/ACC/Diem) then dung
 *  outside — mot setpoint duy most, not has nguong rieng thu hai. */
export const isTradeable = (r: ScanRow, minAuc: number, minAcc: number, minScore = 0): boolean =>
  r.bias !== "NEUTRAL" && r.auc >= minAuc && r.acc >= minAcc && (minScore <= 0 || r.score >= minScore);

export const rankRows = (rows: ScanRow[]): ScanRow[] => [...rows].sort((a, b) => b.score - a.score);

export const bestTradeable = (rows: ScanRow[], minAuc: number, minAcc: number, minScore = 0): ScanRow | null =>
  rankRows(rows.filter((r) => isTradeable(r, minAuc, minAcc, minScore)))[0] ?? null;

/**
 * Chon setup THAT cho nut "Duyet thu" (test LLM) thay because setup gia mid-strength:
 * ung vien tot most current has in scan gan most of engine, loc DUNG nhu
 * auto-cycle (gate minAuc/minAcc/minScore + not regressed + noise band).
 * Not ung vien nao reach gate → roi ve top scan has huong LONG/SHORT, kem nhan
 * "CHUA reach gate" to user biet engine thuc te will KHONG gui combo this di.
 * Scan rong/toan NEUTRAL → null (caller dung setup gia mau lam phuong an cuoi).
 */
export function llmTestSetup(
  rows: ScanRow[],
  cfg: Pick<AutoConfig, "minAuc" | "minAcc" | "minScore" | "tpMode" | "slPct" | "tpPct" | "riskPct">,
  leverage: number,
): { setup: LlmSetup; source: string } | null {
  const cands = rows.filter(
    (r) => isTradeable(r, cfg.minAuc, cfg.minAcc, cfg.minScore) && !r.regressed && Math.abs(r.prob - 0.5) >= pval("NOISE_BAND", NOISE_BAND),
  );
  const pick = rankRows(cands)[0] ?? rankRows(rows.filter((r) => r.bias !== "NEUTRAL"))[0] ?? null;
  if (!pick) return null;
  const gated = cands.includes(pick);
  const setup: LlmSetup = {
    symbol: pick.symbol,
    interval: pick.interval,
    side: pick.bias as "LONG" | "SHORT",
    ...(pick.scanPrice ? { entryPrice: pick.scanPrice } : {}),
    prob: pick.prob,
    confidence: pick.confidence,
    auc: pick.auc,
    acc: pick.acc,
    slPct: cfg.tpMode === "manual" ? cfg.slPct : pick.slPct,
    tpPct: cfg.tpMode === "manual" ? cfg.tpPct : pick.tpPct,
    leverage: hardLev(leverage),
    // RISK ENVELOPE — “Duyet thu” thay stake engine THUC SU will cam (after kep
    // cap RISK_MAX_STAKE), same con so prompt Risk Officer in progress duyet.
    stakePct: clampStake(cfg.riskPct),
    horizon: pick.horizon,
    samples: pick.samples,
    score: pick.score,
    gatePassed: gated,
    // champion–challenger — "Duyet thu" nhin thay Y HET nhung gi engine gui:
    // ke ca khoang cach toi dinh best-ever of cap this (champ_check)
    ...(pick.champAuc ? { champAuc: pick.champAuc, champAcc: pick.champAcc } : {}),
  };
  const id = `${pick.symbol} ${pick.interval}`;
  return {
    setup,
    source: gated
      ? `REAL setup — the engine's best current candidate: ${id} · score ${pick.score.toFixed(2)} · gate passed`
      : `REAL setup — top of scan: ${id} · score ${pick.score.toFixed(2)} · gate NOT passed (no candidate above the gate yet)`,
  };
}

// ─── Confluence pooling — cac model train rieng of CUNG symbol vote chung ───
// Previous here each combo (symbol × khung) is mot hon dao: BTC 15m and BTC 1h train
// rieng, cham rieng, not biet nhau ton tai. Nhung chung is nhung bang chung
// ve CUNG chieu gia — ghep lai bang log-odds pooling (Naive-Bayes):
//
//   p_pool = sigmoid( ( w_self·logit(p_self) + Σ λ·wⱼ·logit(pⱼ) ) / ( w_self + Σ λ·wⱼ ) )
//   wᵢ = max(0.2, (aucᵢ − 0.5) × 4)    model yeu → phieu nhe
//   phieu tu khung KHAC × λ = 0.5       cac khung correlate, not doc lap hoan toan
//
// prob LUON is P(gia di up) should dau logit tu ma hoa huong — pool tho in
// mot he quy chieu duy most, KHONG map theo phia tung row. Cac khung same
// huong → |logit| cong don → Prob tong doi up that su; lech huong → cac
// logit triet tieu nhau → xa ve 0.5 → bias NEUTRAL → not trade. Model
// NEUTRAL (prob ≈ 0.5) tu dong skip phieu trang because logit(0.5) = 0. Safe:
// bat dong too muc has the keo prob vat qua 0.5 → kep ve correct 0.5 (KHONG lat
// chieu call of model goc — hoi dong bat dong then dung outside), and prob cuoi
// kep [0.05, 0.95] — skip phieu correlate not is bien thanh tuyet doi.
// prob/confidence/bias/score after ghep dung DUNG cong thuc goc (biasFrom,
// |p−0.5|×2, scoreFrom) — still only mot thuat toan. SIBLING_DISCOUNT + PROB_CAP
// live o ./params (nhom CONFLUENCE) to finetune mot cho.

const logitC = (p: number): number => {
  const q = Math.min(0.98, Math.max(0.02, p)); // chong ±∞ o dau mut
  return Math.log(q / (1 - q));
};
const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));

export function confluenceBlend(rows: ScanRow[]): ScanRow[] {
  const bySym = new Map<string, ScanRow[]>();
  for (const r of rows) {
    const l = bySym.get(r.symbol);
    if (l) l.push(r);
    else bySym.set(r.symbol, [r]);
  }
  const out = rows.map((r) => ({ ...r }));
  const outByKey = new Map(out.map((r) => [`${r.symbol}|${r.interval}`, r]));
  for (const group of bySym.values()) {
    if (group.length < 2) continue; // not has anh em same symbol → giu nguyen
    for (const r of group) {
      const dev = r.prob - 0.5;
      const band = pval("NOISE_BAND", NOISE_BAND);
      if (Math.abs(dev) < band) continue; // row tu than coin-flip → not muon phieu
      const side = dev > 0 ? 1 : -1;
      const wSelf = Math.max(0.2, (r.auc - 0.5) * 4);
      let num = wSelf * logitC(r.prob);
      let den = wSelf;
      for (const s of group) {
        if (s === r) continue;
        const w = Math.max(0.2, (s.auc - 0.5) * 4) * pval("SIBLING_DISCOUNT", SIBLING_DISCOUNT);
        num += w * logitC(s.prob); // dau logit tu ma hoa huong — pool tho
        den += w;
      }
      const pooled = sigmoid(num / den);
      // bat dong too muc has the keo prob vat qua 0.5 — not bao gio lat chieu
      // call of model goc: kep ve correct 0.5 → bias NEUTRAL → dung outside cuoc
      const kept = side > 0 ? Math.max(pooled, 0.5) : Math.min(pooled, 0.5);
      const cap = pval("PROB_CAP", PROB_CAP);
      const row = outByKey.get(`${r.symbol}|${r.interval}`)!;
      row.prob = Math.round(Math.min(cap, Math.max(1 - cap, kept)) * 10_000) / 10_000;
      row.confidence = Math.min(Math.abs(row.prob - 0.5) * 2, 0.85); // cap 0.85 = prob 92.5% huong ve lenh, chong qua tu tin 85-90 dang lo -4.45 (thong ke 2026-11-27)
      row.bias = biasFrom(row.prob); // 0.5+-NOISE_BAND (0.06 -> 0.56/0.44)
      row.score = scoreFrom(row.auc, row.acc, row.confidence);
    }
  }
  return out;
}

// ─── CONFLUENCE TABLE — Multi-TF dong thuan / xung dot ───
// Doc tu ScanRow[] already blend. Not change prob/score, only tong hop to hien thi.
// Verdict: STRONG (4/4) · LEAN (3/4, khung lech is khung small) · CONFLICT (2/2 or khung large lech)
export function confluenceTable(rows: ScanRow[]): Array<{
  symbol: string; tfs: Record<string, { side: string; score: number; prob: number }>;
  longW: number; shortW: number; agree: string; verdict: "STRONG" | "LEAN" | "CONFLICT"; action: string;
}> {
  const TF_W: Record<string, number> = { "1h": 3, "4h": 3, "15m": 2, "5m": 1, "1m": 1, "30m": 1, "1d": 3, "1w": 3 };
  const bySym = new Map<string, ScanRow[]>();
  for (const r of rows) {
    const l = bySym.get(r.symbol);
    if (l) l.push(r); else bySym.set(r.symbol, [r]);
  }
  const out: ReturnType<typeof confluenceTable> = [];
  for (const [symbol, group] of bySym) {
    const tfs: Record<string, { side: string; score: number; prob: number }> = {};
    let longW = 0, shortW = 0, nLong = 0, nShort = 0;
    for (const r of group) {
      const side = biasFrom(r.prob); // dung 0.5+-NOISE_BAND, khong hardcode 0.56/0.44
      tfs[r.interval] = { side, score: r.score ?? 0, prob: r.prob };
      const w = TF_W[r.interval] ?? 1;
      if (side === "LONG") { longW += w; shortW += 0; nLong++; }
      else if (side === "SHORT") { shortW += w; nShort++; }
    }
    const total = group.length; // moi khung, ke ca NEUTRAL
    const nNeutral = total - nLong - nShort;
    let verdict: "STRONG" | "LEAN" | "CONFLICT" = "CONFLICT";
    let agree = `${Math.max(nLong, nShort)}/${total || 1}`;
    let action = "Stand aside — conflict";
    if (total >= 3 && nNeutral === 0 && (nLong === total || nShort === total)) { verdict = "STRONG"; action = nLong ? "Favor LONG" : "Favor SHORT"; }
    else if (total >= 3 && nNeutral === 0 && Math.max(nLong, nShort) === total - 1) {
      // 3/4 — only LEAN if khung lech is khung small (5m/1m), khung large lech → CONFLICT
      // NEUTRAL = FLAT cu, biasFrom khong bao gio tra FLAT
      const minority = group.find((r) => biasFrom(r.prob) !== (nLong > nShort ? "LONG" : "SHORT") && (biasFrom(r.prob) !== "NEUTRAL"));
      if (!minority || (TF_W[minority.interval] ?? 1) <= 1) { verdict = "LEAN"; action = nLong > nShort ? "Lean LONG" : "Lean SHORT"; }
    }
    out.push({ symbol, tfs, longW, shortW, agree, verdict, action });
  }
  const rank = { STRONG: 0, LEAN: 1, CONFLICT: 2 };
  return out.sort((a, b) => rank[a.verdict] - rank[b.verdict] || b.longW + b.shortW - (a.longW + a.shortW));
}

/**
 * Pick the best tradeable row whose combo is NOT in an SL cooldown. A combo
 * that just stopped out tends to stay hostile — re-entering it immediately is
 * how dry-run books bleed. Cooldown 0 disables the check entirely.
 * trades must be newest-first (as /api/autotrade returns them).
 */
export function slCooldownLeft(
  trades: AutoTradeRow[],
  symbol: string,
  interval: string,
  cooldownMin: number,
  now = Date.now(),
): number {
  if (cooldownMin <= 0) return 0;
  const last = trades.find(
    (t) => t.status === "closed" && t.exitKind === "sl" && t.symbol === symbol && t.interval === interval,
  );
  if (!last?.exitTime) return 0;
  const end = new Date(last.exitTime).getTime() + cooldownMin * 60_000;
  return Math.max(0, Math.ceil((end - now) / 60_000));
}

/** The newest SL-closed trade of a combo (newest-first trades), if any. */
export function lastSlExit(
  trades: AutoTradeRow[],
  symbol: string,
  interval: string,
): AutoTradeRow | null {
  return trades.find(
    (t) => t.status === "closed" && t.exitKind === "sl" && t.symbol === symbol && t.interval === interval,
  ) ?? null;
}

/**
 * FLIP cooldown — phut con lai before when cho phep lat chieu lai above same combo.
 * Anti-churn: model dao chieu lien tuc in thi truong nhieu has the lat trade
 * each 5 phut (each cycle), each lan tra spread + reset SL/TP. Cooldown block nhip
 * lat day too — flip is luan diem MOI should must doi du thoi gian to luan diem old
 * thuc su thanh ly. 0 = tat (giu hanh vi old). trades must newest-first.
 *
 * Pha 1 (control-plane fix): knob tinh + self-improve agent (src/lib/self-improve)
 * will nan `flipCooldownMin` theo flip-expectancy that after du mau.
 */
export function flipCooldownLeft(
  trades: AutoTradeRow[],
  symbol: string,
  interval: string,
  cooldownMin: number,
  now = Date.now(),
): number {
  if (cooldownMin <= 0) return 0;
  const last = trades.find(
    (t) => t.status === "closed" && t.exitKind === "flip" && t.symbol === symbol && t.interval === interval,
  );
  if (!last?.exitTime) return 0;
  const end = new Date(last.exitTime).getTime() + cooldownMin * 60_000;
  return Math.max(0, Math.ceil((end - now) / 60_000));
}

/**
 * Chase guard — the "SL xong enter lai gia high hon" blocker.
 * After an SL exit on the SAME combo, a same-side re-entry is only allowed
 * once the price has reversed back through the exit level (SHORT: price is
 * back BELOW the level that stopped us; LONG: back ABOVE it). Re-entering a
 * SHORT at/above the stop that just fired is fighting the move that broke the
 * thesis — bleed by a thousand cuts. An OPPOSITE-side entry is a fresh thesis
 * and always passes.
 */
export function passesChaseGuard(
  trades: AutoTradeRow[],
  symbol: string,
  interval: string,
  side: string,
  price: number,
): boolean {
  const last = lastSlExit(trades, symbol, interval);
  if (!last?.exitPrice || !price) return true;
  if (side !== last.side) return true; // bias flipped → fresh thesis
  const eps = last.exitPrice * 1e-6;
  return side === "SHORT" ? price < last.exitPrice - eps : price > last.exitPrice + eps;
}

/** AUC drop vs the combo's champion that marks a retrain as a regression —
 *  gia tri live o ./params (re-export dau file). */

/** Attach the combo's champion metrics to a fresh scan row (+ regression flag). */
export function withChampion(r: ScanRow, champAuc: number, champAcc: number): ScanRow {
  return {
    ...r,
    champAuc,
    champAcc,
    regressed: champAuc > 0 && r.auc < champAuc - pval("REGRESS_EPS", REGRESS_EPS),
  };
}

/** 0.3.1 — funnel enter trade must NOI RA ly do: dem so scan rows is TUNG cong
 *  block (phan loai theo cong truot DAU TIEN — mot dong only dem mot lan, correct
 *  thu tu engine check). Client ve tooltip tung dong, server ghep enter status
 *  "no tradeable combo (…)" — het canh bang has signal that not hieu because why
 *  dry-run dung yen. */
export interface GateBlocked {
  /** san chat luong: bias NEUTRAL or AUC/ACC/Diem below cfg.minAuc/minAcc/minScore */
  floor: number;
  /** train new AUC tut below champion (champion–challenger) */
  regress: number;
  /** whale filter: klines khoi luong cuoi ≥4σ */
  whale: number;
  /** noise band XGBoost: |P−0.5| < NOISE_BAND (model not yet dut khoat) */
  band: number;
  /** san SHORT: 1−prob < SHORT_PROB_MIN */
  shortMin: number;
  /** EV gate: ky vong ROI (prob·tp − (1−prob)·sl)·lev − phi < EV_GATE_MIN */
  ev: number;
}

export function bestTradeableAvoid(
  rows: ScanRow[],
  minAuc: number,
  minAcc: number,
  trades: AutoTradeRow[],
  cooldownMin: number,
  whaleFilter = true,
  /** XGBoost noise band — skip coin-flip probs (|P−0.5| < band); 0 = off */
  noiseBand = pval("NOISE_BAND", NOISE_BAND),
  /** nguong diem of same bo setpoint chung — 0 = not cham diem */
  minScore = 0,
  /** don bay cau hinh cho EV gate (0.2.89) — 0 = tat gate (test old dung 0) */
  lev = 0,
  /** manual tpMode: the SL/TP that will actually be executed (cfg) — the EV gate
   *  must judge these, not the scan row's train-time levels. null = use row levels. */
  manualSlTp: { slPct: number; tpPct: number } | null = null,
): { best: ScanRow | null; allInCooldown: boolean; cands: ScanRow[]; regressedCount: number; blocked: GateBlocked } {
  // whaleFilter (default on) skips combos whose last closed candle is a full
  // whale bar (≥4σ volume) — entries opened into those get wicked out.
  // noiseBand skips model probs with no decisive lean (0.5 ± band) — the
  // XGBoost denoiser: an undecided model is statistical noise, not a signal.
  // regressed combos (this retrain measurably worse than the combo's champion)
  // never trade — no gambling on a bad roll.
  // 0.2.87 — SHORT_CHON LOC: enter trade SHORT MOI must chac chan theo phia ngan
  // toi thieu SHORT_PROB_MIN (1−prob ≥ nguong; 0.6 = prob ≤ 0.40). So dry-run
  // chung minh SHORT "vua du gate" is phan loss large most — LONG giu nguyen
  // noise band. Chi ap enter-trade-thuong; flip has FLIP_PROB_MIN rieng already chat hon.
  const shortMin = pval("SHORT_PROB_MIN", SHORT_PROB_MIN);
  // 0.2.89 — EV GATE: ky vong ROI of chinh candidate (prob/tp/sl of no ×
  // don bay cau hinh − phi round-trip) must ≥ EV_GATE_MIN. Trade cau truc am
  // dead o cong thay because doi book phan — audit 08/11: LONG payoff 0.48 voi prob
  // "tu tin" 0.72–0.79 still loss ⇒ prob not bao ve is trade EV am. Save y:
  // dung sl/tp scan rows (train-time); mode "dyn" thay muc live luc enter should
  // gate is xap xi — chap nhan is because same goc ATR. lev ≤ 0 or knob
  // ≤ −100 → tat (tuong thich old, test old not change).
  const evMin = pval("EV_GATE_MIN", EV_GATE_MIN);
  // prob of ScanRow is xac suat chieu LEN (P_UP): LONG win voi prob, SHORT
  // win voi 1−prob — gate must dung xac suat win of chinh phia trade.
  const evOf = (r: ScanRow, lev: number): number => {
    const pWin = r.bias === "SHORT" ? 1 - r.prob : r.prob;
    const tp = manualSlTp ? manualSlTp.tpPct : r.tpPct;
    const sl = manualSlTp ? manualSlTp.slPct : r.slPct;
    return pWin * tp * lev - (1 - pWin) * sl * lev - feeRoi(lev);
  };
  // 0.3.1 — phan loai cong truot DAU TIEN of tung dong (correct thu tu dieu kien
  // below) — tong blocked = so dong is loai, doi chieu 1-1 voi bang scan UI.
  const blocked: GateBlocked = { floor: 0, regress: 0, whale: 0, band: 0, shortMin: 0, ev: 0 };
  // HOT/WARM Combo (Fast Evolve) — tien hoa after each trade, not cho vong evolveRound
  // HOT: closed>=3 + WR>=60% + net>0 + not loss 2 lien tiep
  // WARM: closed>=1 + WR>=50%
  // The tag is informational only: HOT/WARM rows face the SAME effective floors
  // (minScore/minAuc/minAcc passed in) as every other row. The old -5/-0.02/-3 and
  // -2 relaxations let rows trade under the owner's floors and are removed.
  const hotMap = new Map(comboStats(trades).map((c) => [`${c.symbol}|${c.interval}`, c]));
  const last2Lost = (sym: string, itv: string): boolean => {
    const closed = trades.filter((t) => t.symbol === sym && t.interval === itv && t.status === "closed");
    return closed.length >= 2 && (closed[0].pnlPct ?? 0) <= 0 && (closed[1].pnlPct ?? 0) <= 0;
  };
  const effGate = (r: ScanRow): { auc: number; acc: number; score: number; tag: string } => {
    const c = hotMap.get(`${r.symbol}|${r.interval}`);
    if (!c) return { auc: minAuc, acc: minAcc, score: minScore, tag: "" };
    if (c.closed >= 3 && c.winRate >= 60 && c.netPnlPct > 0 && !last2Lost(r.symbol, r.interval))
      return { auc: minAuc, acc: minAcc, score: minScore, tag: "HOT" };
    if (c.closed >= 1 && c.winRate >= 50)
      return { auc: minAuc, acc: minAcc, score: minScore, tag: "WARM" };
    return { auc: minAuc, acc: minAcc, score: minScore, tag: "" };
  };
  const cands = rankRows(
    rows.filter((r) => {
      const eff = effGate(r);
      if (!isTradeable(r, eff.auc, eff.acc, eff.score)) {
        blocked.floor++;
        return false;
      }
      if (r.regressed) {
        blocked.regress++;
        return false;
      }
      if (whaleFilter && r.whale?.tag === "whale") {
        blocked.whale++;
        return false;
      }
      if (noiseBand > 0 && Math.abs(r.prob - 0.5) < noiseBand) {
        blocked.band++;
        return false;
      }
      if (r.bias === "SHORT" && shortMin > 0.5 && 1 - r.prob < shortMin) {
        blocked.shortMin++;
        return false;
      }
      if (lev > 0 && evMin > -100 && evOf(r, lev) < evMin) {
        blocked.ev++;
        return false;
      }
      return true;
    }),
  );
  const hotCount = cands.filter((r) => effGate(r).tag === "HOT").length;
  const warmCount = cands.filter((r) => effGate(r).tag === "WARM").length;
  if (hotCount > 0 || warmCount > 0) console.log(`[engine] HOT/WARM — ${hotCount} HOT / ${warmCount} WARM combo passed (same floors as all rows)`);
  const regressedCount = blocked.regress; // same ngu nghia: reach san but tut vs champion
  const free = cands.find((r) => slCooldownLeft(trades, r.symbol, r.interval, cooldownMin) === 0) ?? null;
  return { best: free, allInCooldown: free == null && cands.length > 0, cands, regressedCount, blocked };
}

// ─── Auto-flip — thi truong luon bien dong, du bao only is du bao ─────────────
// Khi trade in progress open that scan new of CUNG cap/khung dao chieu voi tin hieu DU
// TIN CAY (same nguong chat luong voi enter trade + noise band + not regressed +
// sach klines whale), engine lat trade NGAY thay because om chieu old den SL/TP. Ham
// this is bo LOAI thuan (not IO) — engine goi roi tu close/open; test chay thang.

export interface FlipDecision {
  /** true = du dieu kien lat chieu */
  ok: boolean;
  /** ly do KHONG lat (when ok=false) — log + status line, not am tham */
  why: string;
}

/**
 * Du tin cay to lat chieu trade `open` theo scan row `row` (CUNG symbol+interval)?
 *  • row must has bias NGUOC phia trade (NEUTRAL = model skip cuoc → not lat theo nhieu)
 *  • same NGUONG CHAT LUONG voi enter trade: minAuc/minAcc/minScore (isTradeable)
 *  • not regressed vs champion (each lan lat must tin hieu that, not must model hong)
 *  • outside noise band |P−0.5| ≥ NOISE_BAND — model dut khoat, not coin-flip
 *  • whale filter (if bat): klines khoi luong ≥4σ is bay wick, not lat enter that
 */
export function flipDecision(
  open: Pick<AutoTradeRow, "symbol" | "interval" | "side">,
  row: ScanRow | undefined,
  cfg: Pick<AutoConfig, "minAuc" | "minAcc" | "minScore" | "whaleFilter">,
): FlipDecision {
  if (!row) return { ok: false, why: "scan has no such combo" };
  if (row.bias === "NEUTRAL") return { ok: false, why: "model is NEUTRAL on the open combo" };
  if (row.bias === open.side) return { ok: false, why: "model still confirms the held side" };
  if (!isTradeable(row, cfg.minAuc, cfg.minAcc, cfg.minScore))
    return {
      ok: false,
      why: `opposite signal below the quality gate (AUC ${row.auc.toFixed(2)} / ACC ${row.acc.toFixed(2)}% / score ${row.score.toFixed(2)})`,
    };
  if (row.regressed) return { ok: false, why: "this combo's model is regressed vs its champion" };
  if (Math.abs(row.prob - 0.5) < pval("NOISE_BAND", NOISE_BAND)) return { ok: false, why: "signal inside the coin-flip noise band" };
  if (cfg.whaleFilter && row.whale?.tag === "whale") return { ok: false, why: "last candle is a whale bar — not flipping into a wick trap" };
  // ── FLIP BAT DOI XUNG (0.2.72) — lat chieu must chac chan HON open trade ──
  // Data: ~75 flip net −105% ROI in when TP:SL 16:6 duong — flip theo tin
  // hieu “vua exceed san” is chay mau. Mot flip ton exit + entry new + reset
  // SL/TP should nguong PHAI bat doi xung voi enter trade thuong:
  //   (a) prob THEO PHIA MOI ≥ FLIP_PROB_MIN (enter trade only need exceed noise band)
  //   (b) score ≥ san enter trade + FLIP_SCORE_EXTRA
  // Hai nut chinh runtime /ai; ha 0.5 / 0 = tat (ve hanh vi doi xung old).
  const fpMin = pval("FLIP_PROB_MIN", FLIP_PROB_MIN);
  if (fpMin > 0.5) {
    const toward = row.bias === "LONG" ? row.prob : 1 - row.prob;
    if (toward < fpMin)
      return { ok: false, why: `flip requires probability ≥ ${(fpMin * 100).toFixed(2)}% in the new direction (currently ${(toward * 100).toFixed(2)}%), above the regular-entry threshold` };
  }
  const sx = pval("FLIP_SCORE_EXTRA", FLIP_SCORE_EXTRA);
  if (sx > 0 && row.score < cfg.minScore + sx) {
    return { ok: false, why: `flip requires score ≥ ${cfg.minScore + sx} (entry threshold +${sx}; current ${row.score.toFixed(2)})` };
  }
  return { ok: true, why: "" };
}

// ─── Kline fetch + full scan ──────────────────────────────────────────────────

const sleep = (ms = 0) => new Promise((r) => globalThis.setTimeout(r, ms));

/** `limit` optional — universe scan passes 240 (10 ngay × klines 1h). */
export async function fetchKlines(symbol: string, interval: string, limit?: number): Promise<Kline[]> {
  const q = limit && limit > 0 ? `&limit=${limit}` : "";
  const res = await fetch(`/api/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}${q}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = (await res.json()) as { klines: Kline[] };
  return json.klines;
}

export interface ScanProgress {
  done: number;
  total: number;
  current: string;
}

/**
 * Train a model for EVERY pair × interval combo (sequential so the UI stays
 * alive) and return the ranked scan. Difficulty is pinned to 0 — a fair race.
 * Combos that fail (bad pair, starved dataset) are skipped silently.
 */
export async function scanAll(opts: {
  pairs: string[];
  intervals?: readonly string[];
  settings: EngineSettings;
  onProgress?: (p: ScanProgress) => void;
  shouldAbort?: () => boolean;
}): Promise<ScanRow[]> {
  const intervals = opts.intervals ?? INTERVALS;
  const total = opts.pairs.length * intervals.length;
  const rows: ScanRow[] = [];
  let done = 0;
  for (const symbol of opts.pairs) {
    for (const interval of intervals) {
      if (opts.shouldAbort?.()) return rankRows(rows);
      const label = `${symbol} ${interval}`;
      opts.onProgress?.({ done, total, current: label });
      try {
        const klines = await fetchKlines(symbol, interval);
        // below ~260 candles the model starves (WARMUP 110 + labels) — skip
        if (klines.length >= 260) {
          const res = await runXgb(klines, opts.settings, `${symbol}-${interval}`, interval, undefined, 0);
          rows.push(rowOf(res, symbol, interval));
        }
      } catch {
        // unreachable pair / not enough data → leave this combo out
      }
      done++;
      opts.onProgress?.({ done, total, current: label });
      await sleep(); // yield between combos
    }
  }
  return rankRows(rows);
}

// ─── Position math ────────────────────────────────────────────────────────────

/** Signed ROI % of a position at `price` (leverage applied). */
export function roiOf(side: string, entry: number, price: number, leverage: number): number {
  if (!entry || !price) return 0;
  const move = side === "SHORT" ? ((entry - price) / entry) * 100 : ((price - entry) / entry) * 100;
  return Math.round(move * leverage * 100) / 100;
}

/** "sl" | "tp" | null — has the LIVE price crossed the SL/TP of the position? */
export function slTpHit(side: string, price: number, entry: number, slPct: number, tpPct: number): "sl" | "tp" | null {
  if (!entry || !price) return null;
  const roi = roiOf(side, entry, price, 1); // price-move % (no leverage)
  if (roi <= -Math.abs(slPct)) return "sl";
  if (roi >= Math.abs(tpPct)) return "tp";
  return null;
}

/** Liquidation guard — adverse price move of 100/leverage % wipes the margin. */
export function liquidationHit(side: string, price: number, entry: number, leverage: number): boolean {
  if (leverage <= 1 || !entry || !price) return false;
  const move = side === "SHORT" ? ((entry - price) / entry) * 100 : ((price - entry) / entry) * 100;
  return move <= -(100 / leverage);
}

// ─── SL/TP × LEVERAGE (0.2.72) — doc lap rui ro ROI theo don bay ──────────────

/**
 * He so chuan hoa khoang cach SL/TP theo leverage (TP_LEV_MODE):
 *   off → 1 (legacy) · sqrt → √(ref/lev) · lin → ref/lev (doc lap hoan toan)
 * Chi THU HEP when lev > ref (min 1 voi ca hai mode — lev ≤ ref giu nguyen:
 * rui ro ROI-at-SL only NHO HON baseline, not bao gio TO hon). Gia tri la /
 * lev ≤ 0 → 1 (an toan). ROI-at-SL = slPct × lev ≈ hang so bang baseline.
 */
export function levNormScale(lev: number): number {
  const mode = String(pval("TP_LEV_MODE", TP_LEV_MODE) ?? "off").trim().toLowerCase();
  if (mode !== "lin" && mode !== "sqrt") return 1;
  const ref = pval("TP_LEV_REF", TP_LEV_REF);
  if (!(lev > 0) || !(ref > 0)) return 1;
  const r = ref / lev;
  return Math.min(1, mode === "lin" ? r : Math.sqrt(r));
}

/**
 * May compute SL/TP doc lap leverage — ap up CAP khoang cach (theo % gia) before
 * when write enter trade:
 *  1. nhan `scale` (levNormScale; caller truyen 1 cho tpMode "manual");
 *  2. mui an toan thanh khoan: SL not exceed TP_LIQ_SAFE% quang duong toi gia
 *     thanh ly (100/lev %) — ap MOI mode, manual also not dat SL outside liq;
 *  3. san 0.15% — scale not day SL enter vung spread-noise (when mui cho phep);
 *  moi lan co gian deu keo TP theo CUNG he so → R:R giu nguyen. SL lam tron
 *  XUONG 2 chu so (not bao gio xa hon compute toan — ROI-at-SL not exceed
 *  baseline because lam tron); TP lam tron thuong (only lac ≤ 0.01% khoang cach).
 */
export function levAdjSlTp(sl: number, tp: number, scale: number, lev: number): { slPct: number; tpPct: number } {
  const safe = pval("TP_LIQ_SAFE", TP_LIQ_SAFE);
  // Kep dau enter — SL/TP am / 0 / NaN not bao gio is enter trade (XLM old sl -0.32% is tu here)
  // Fallback an toan: SL 0.8% / TP 1.2% (correct floor 5m), giu R:R 1.5
  if (!isFinite(sl) || sl <= 0) sl = lev > 0 ? Math.max(0.2, 4 / lev) : 0.8;
  if (!isFinite(tp) || tp <= 0) tp = sl * 1.5;
  if (!isFinite(scale) || scale <= 0) scale = 1;
  let s = sl * scale;
  let t = tp * scale;
  const cap = lev > 0 ? (safe / 100) * (100 / lev) : 0; // = safe/lev (% gia)
  if (cap > 0 && s > cap) {
    const k = cap / s;
    s *= k;
    t *= k;
  }
  // MUI TRAN LO ROI (0.2.89) — audit book 08/11: OP −60 ROI o ×20 is hop le
  // theo mui thanh khoan (SL 2.9% gia). TB loss −17.76 ROI in when TB win
  // only +8.49 — payoff 0.48 is nguon chay mau chinh of LONG. Tran ROI-at-SL:
  // s × lev not exceed SL_ROI_MAX, exceed then co SL+TP same he so (R:R giu
  // nguyen, same kieu mui liq phia above). 0 = tat.
  // HARD-LIMITS — SL_ROI_MAX 0/off no longer disables it; never above HARD_MAX_SL_ROI_PCT.
  const roiCap = hardSlRoiCap(pval("SL_ROI_MAX", SL_ROI_MAX));
  if (roiCap > 0 && lev > 0 && s * lev > roiCap) {
    const k = roiCap / (s * lev);
    s *= k;
    t *= k;
  }
  if (s > 0 && s < 0.15 && cap >= 0.15) {
    const k = 0.15 / s;
    s *= k;
    t *= k;
  }
  // Kep dau exit — not bao gio tra SL/TP <= 0 du cap/roiCap has co toi where
  if (!isFinite(s) || s <= 0) s = 0.15;
  if (!isFinite(t) || t <= 0) t = s * 1.5;
  return { slPct: Math.floor(s * 100) / 100, tpPct: Math.round(t * 100) / 100 };
}

/** Warn once the price has covered this share of the way to TP/SL (0..1) —
 *  gia tri live o ./params (re-export dau file). */

/** "tp" | "sl" | null — gia in progress NAM TRONG dai sap cham TP/SL but CHUA exceed. */
export function nearHit(side: string, price: number, entry: number, slPct: number, tpPct: number): "tp" | "sl" | null {
  if (!entry || !price) return null;
  const roi = roiOf(side, entry, price, 1); // price-move % (no leverage)
  const tp = Math.abs(tpPct);
  const sl = Math.abs(slPct);
  if (roi >= tp * NEAR_FRAC && roi < tp) return "tp";
  if (roi <= -sl * NEAR_FRAC && roi > -sl) return "sl";
  return null;
}

// ─── Trailing stop — dung trade di dong bao ve loi nhuan ───────────────────────

/** Dinh/gay new cho trailing: LONG giu gia high most seen, SHORT giu bottom low most.
 *  prevPeak = 0 (new open) → fetch gia current; caller khoi tao peak = entry. */
export function trailNextPeak(side: string, prevPeak: number, price: number): number {
  if (!price) return prevPeak;
  if (!prevPeak) return price;
  return side === "SHORT" ? Math.min(prevPeak, price) : Math.max(prevPeak, price);
}

/** Loi current has of dinh so voi entry — % DI CHUYEN GIA (not yet nhan don bay,
 *  same don vi slPct/tpPct; ROI = so this × leverage). */
export function trailMovePct(side: string, entry: number, peak: number): number {
  if (!entry || !peak) return 0;
  return side === "SHORT" ? ((entry - peak) / entry) * 100 : ((peak - entry) / entry) * 100;
}

/** Gia stop trailing current hanh — null = CHUA armed (dinh not yet reach muc kich hoat).
 *  LONG: stop = dinh × (1 − dist%); SHORT: stop = bottom × (1 + dist%).
 *  Khi vua armed, stop ≈ hoa von or tot hon if dist ≤ act — correct tinh than
 *  "lock profit"; before that SL tinh goc still is luoi an toan duy most. */

/** Trail ROI (B) — trail exit must win >= 3% NET. Gross floor = 3% + round-trip fee.
 *  Tra ve gia stop tuong ung: LONG entry*(1+(stopROI)/lev/100),
 *  SHORT entry*(1-(stopROI)/lev/100). ROI o day la % (vd 8.91 = +8.91%). */
export function trailRoiStopPrice(side: string, entry: number, peakRoi: number, leverage: number, tp1Roi: number | null = null, arm = TRAIL_ROI_ARM, giveback = TRAIL_ROI_GIVEBACK, givebackAfterTp1 = TRAIL_ROI_GIVEBACK_AFTER_TP1): number | null {
  if (!entry || !leverage || peakRoi < arm) return null;
  const gb = tp1Roi != null && peakRoi > tp1Roi ? givebackAfterTp1 : giveback;
  const stopRoi = peakRoi - gb;
  if (stopRoi <= 0) return null;
  const m = stopRoi / leverage / 100;
  return side === "SHORT" ? entry * (1 - m) : entry * (1 + m);
}

export function trailStopPrice(side: string, entry: number, peak: number, actPct: number, distPct: number, leverage?: number): number | null {
  if (!entry || !peak) return null;
  // ROI-based: moi so sanh deu bang ROI, khong dung % gia tho.
  const lev = leverage && leverage > 0 ? leverage : 1;
  const peakRoi = trailMovePct(side, entry, peak) * lev;
  const actRoi = Math.abs(actPct) * lev;
  const distRoi = Math.abs(distPct) * lev;
  if (peakRoi < actRoi) return null;
  const fee = feeRoi(lev);
  const minStopRoi = 3 + fee;
  if (peakRoi < minStopRoi + distRoi) return null;
  const stopRoi = Math.max(peakRoi - distRoi, minStopRoi);
  const m = stopRoi / lev / 100;
  return side === "SHORT" ? entry * (1 - m) : entry * (1 + m);
}

/** TU DE XUAT thong so trailing RIENG cho tung trade theo 3 yeu to (0.2.63):
 *  • pair × khung gio — atrPct = ATR(14) klines already close / gia close × 100 do above
 *    chinh khung giao dich of trade: cap nong (PEPE, DOGE…) hay khung large
 *    (4h/1d) has ATR% large → de xuat rong hon; cap em/khung small → sat hon.
 *  • don bay — levScale = √(10/leverage) kep [0.5, 2]: don high hon tham chieu
 *    ×10 → siet lock profit chat hon (bao ve ROI), don low → noi room cho gia chay.
 *  • cong thuc: act = atrPct × 1.2 × levScale (di is ~1.2 ATR new coi is xu
 *    huong has thit to khoa), dist = atrPct × 0.9 × levScale (nhuong ~0.9 ATR
 *    duong ve; vua armed stop ≈ hoa von/lai nhe).
 *  Vi du: BTC 15m em (ATR 0.3%, lev 10) → act 0.36 / dist 0.27; PEPE 15m nong
 *  (ATR 1.5%) → act 1.8 / dist 1.35; same cap lev 20 → siet con ×0.71. */
export function trailAutoLevels(atrPct: number, leverage: number): { actPct: number; distPct: number; levScale: number; actRoi: number; distRoi: number } {
  const r2 = (v: number) => Math.round(v * 100) / 100;
  // ROI-based: act/dist gia = ATR * he so (khong phu thuoc lev). ROI = gia * lev.
  const cl = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, r2(v)));
  const actPct = cl(atrPct * 1.2, 0.2, 6);
  const distPct = cl(atrPct * 0.9, 0.15, 5);
  return { actPct, distPct, levScale: 1, actRoi: r2(actPct * Math.max(1, leverage)), distRoi: r2(distPct * Math.max(1, leverage)) };
}

// ─── Per-combo win-rate stats ────────────────────────────────────────────────

export interface ComboStat {
  symbol: string;
  interval: string;
  closed: number;
  wins: number;
  /** wins / closed, % (1 decimal) */
  winRate: number;
  /** sum of ROI % over closed trades */
  netPnlPct: number;
  /** netPnlPct / closed */
  avgPnlPct: number;
}

/** Aggregate closed trades into per (pair × timeframe) win-rate rows. */
export function comboStats(rows: Pick<AutoTradeRow, "symbol" | "interval" | "status" | "pnlPct">[]): ComboStat[] {
  const map = new Map<string, ComboStat>();
  for (const r of rows) {
    if (r.status !== "closed") continue;
    const key = `${r.symbol}|${r.interval}`;
    const s = map.get(key) ?? { symbol: r.symbol, interval: r.interval, closed: 0, wins: 0, winRate: 0, netPnlPct: 0, avgPnlPct: 0 };
    s.closed += 1;
    if ((r.pnlPct ?? 0) > 0) s.wins += 1;
    s.netPnlPct += r.pnlPct ?? 0;
    map.set(key, s);
  }
  const out = [...map.values()];
  for (const s of out) {
    s.netPnlPct = Math.round(s.netPnlPct * 100) / 100;
    s.winRate = s.closed > 0 ? Math.round((s.wins / s.closed) * 1000) / 10 : 0;
    s.avgPnlPct = s.closed > 0 ? Math.round((s.netPnlPct / s.closed) * 100) / 100 : 0;
  }
  return out.sort((a, b) => b.closed - a.closed || b.winRate - a.winRate);
}

// ─── Combo memory — phan hoi THAT tu book dry-run (0.2.86) ─────────────────────
// AUC/ACC of model not do is hieu qua LIVE of combo; book dry-run new is
// su that. Ham thuan (not IO) read danh sach trade NEWEST-FIRST (correct thu tu
// AutoState.trades tra ve) and tra ve:
//   • streak — so trade LO lien tiep new most of combo (0 = trade new most win)
//   • net / n — tong ROI % and so trade in cua book `lookback` closed trade gan most
// engine dung comboMemoryReason() to tam loai combo in progress chay mau khoi vong
// chon trade — tu hoc khep kin, not need doi ai train lai.

export interface ComboMemory {
  /** consecutive newest-first losses (0 = newest closed trade won / none) */
  streak: number;
  /** sum of ROI % over the last `lookback` closed trades of the combo */
  net: number;
  /** how many closed trades fell inside the window */
  n: number;
}

export function comboMemoryOf(
  trades: Pick<AutoTradeRow, "symbol" | "interval" | "status" | "pnlPct">[],
  symbol: string,
  interval: string,
  lookback = 8,
): ComboMemory {
  let streak = 0;
  let streakDone = false;
  let net = 0;
  let n = 0;
  for (const t of trades) {
    if (t.status !== "closed" || t.symbol !== symbol || t.interval !== interval) continue;
    const pnl = t.pnlPct ?? 0;
    if (!streakDone) {
      if (pnl < 0) streak += 1;
      else streakDone = true; // first non-loss breaks the streak (0-pnl counts as non-loss)
    }
    if (n < Math.max(0, lookback)) {
      net += pnl;
      n += 1;
    }
    if (streakDone && n >= Math.max(0, lookback)) break;
  }
  return { streak, net: Math.round(net * 100) / 100, n };
}

/**
 * Gate "write nho combo" — null = combo is phep enter trade; string = ly do is
 * tam loai (current o status line + pm2 log, not am tham). loseStreak/netFloor
 * = 0 → tat tang tuong ung.
 */
export function comboMemoryReason(
  mem: ComboMemory,
  loseStreak: number,
  netFloor: number,
): string | null {
  if (loseStreak > 0 && mem.streak >= loseStreak)
    return `${mem.streak} consecutive losses (threshold ${loseStreak})`;
  if (netFloor < 0 && mem.n >= 3 && mem.net <= netFloor)
    return `net ${mem.net.toFixed(2)}% across the last ${mem.n} trades ≤ ${netFloor}%`;
  return null;
}

// ─── Rolling champion — champion CONG BANG theo cua book (0.2.86) ──────────────
// Champion old is best-ever SUOT DOI moi run: mot lan train "trung so" (dac
// biet train tay difficulty high — dead-zone/horizon different han quet) nang thanh
// ngang vinh vien, moi lan quet after is gan regressed → combo not bao gio
// is trade lai. Champion new:
//   • only dem run difficulty 0 (quet so quet — same thang do, cong bang);
//   • only nhin N run gan most each combo (CHAMP_WINDOW) — dinh old xat down
//     theo thoi gian, combo tu thoat an han when quet tro lai muc tot of no.
// `runs` must NEWEST-FIRST (correct thu tu orderBy createdAt desc of DB).
// window ≤ 0 → giu hanh vi legacy (all-time, moi difficulty).

export interface ChampRun {
  symbol: string;
  interval: string;
  acc: number;
  auc: number;
  /** difficulty of run — only run lv 0 (quet) du tu cach lam champion */
  lv: number;
}

export function rollingChampions(
  runs: ChampRun[],
  window: number,
): Map<string, { auc: number; acc: number }> {
  const seen = new Map<string, number>(); // per-combo run counter (newest-first)
  const champ = new Map<string, { auc: number; acc: number }>();
  const win = Math.max(0, Math.round(window));
  for (const r of runs) {
    const k = `${r.symbol}|${r.interval}`;
    if (win > 0) {
      const c = seen.get(k) ?? 0;
      if (c >= win) continue; // outside cua book N run gan most
      seen.set(k, c + 1);
      if (r.lv !== 0) continue; // train tay difficulty high — different thang do quet
    }
    // legacy (window 0): all-time, MOI difficulty du tu cach — correct hanh vi old
    const cur = champ.get(k);
    if (!cur || r.auc > cur.auc || (r.auc === cur.auc && r.acc > cur.acc)) champ.set(k, { auc: r.auc, acc: r.acc });
  }
  return champ;
}

/** Parse difficulty `lv` tu cot params (JSON) of FinetuneRun — hong/thieu → 0. */
export function lvOfRunParams(params: string | null | undefined): number {
  try {
    const n = Number((JSON.parse(params ?? "{}") as { lv?: unknown }).lv);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  } catch {
    return 0;
  }
}

// ─── Position book (SQLite via /api/autotrade) ────────────────────────────────

export interface AutoTradeRow {
  id: string;
  symbol: string;
  interval: string;
  side: string;
  entryPrice: number;
  entryTime: string;
  slPct: number;
  tpPct: number;
  leverage: number;
  /** share of equity staked on this trade, % (100 = all-in) */
  stakePct: number | null;
  status: string;
  exitPrice: number | null;
  exitTime: string | null;
  pnlPct: number | null;
  exitKind: string | null;
  prob: number | null;
  acc: number | null;
  auc: number | null;
  score: number | null;
  capitalBefore: number | null;
  capitalAfter: number | null;
  /** M6/single-ledger — margin (USDT) already khoa luc open; PnL$ chuan = stakeAmt × pnlPct/100 (null = row co) */
  stakeAmt?: number | null;
  /** verdict LLM luc enter trade — go | skip | unreachable (null = before 0.2.28) */
  llmVerdict: string | null;
  /** ly do dau tien of verdict luc enter trade */
  llmReason: string | null;
  /** JSON giai phau trade (autopsy) after when close — xem src/lib/autopsy.ts */
  autopsy: string | null;
  /** entry-policy fingerprint for self-improve agent */
  methodId: string | null;
  // ── 0.3.3 · TP1 partial → runner (trade-mgmt.ts) ──
  /** ROI % SAU PHI already bank tai TP1 (null = trade thuong not yet qua TP1) */
  p1Pct: number | null;
  /** phan stake already bank tai TP1, 0..1 */
  p1Share: number | null;
  /** TP open rong of runner (price move %) — null = not yet enter runner phase */
  tp2Pct: number | null;
  /** muc lock profit current of trail runner (price move %, ≥0; 0 = breakeven) */
  trailPct: number | null;
  createdAt: string;
}

export interface AutoStats {
  closed: number;
  wins: number;
  winRate: number;
  netPnlPct: number;
}

// ── ANALYTICS CHI TIET (0.2.97) — dich tu lich su close, compute 1 nguon o
// autostate.readAutoState (server) → /api/autotrade GET → bang Analytics /auto.
export type BookKey = 'ALL' | 'A' | 'B' | 'C' | 'D';

export interface BookRecent {
  id: string;
  symbol: string;
  interval: string;
  side: string;
  pnlPct: number | null;
  exitKind: string | null;
  exitTime: string | null;
  entryTime: string;
  entryPrice: number;
}

export interface AutoAnalytics {
  /** tong % ROI tru phi, trung binh above closed trade — diem ky vong each trade */
  expectancy: number;
  /** sum(pnl>0) / |sum(pnl<=0)| — ≥1 = he thong has lai */
  profitFactor: number;
  /** do sau sut von large most (% tu dinh von, theo chuoi capitalAfter) */
  maxDrawdownPct: number;
  /** phut giu trung binh (exitTime − entryTime) */
  avgHoldMin: number;
  /** chuoi win/loss current + ky luc */
  streak: { current: number; currentKind: "win" | "loss" | "none"; maxWin: number; maxLoss: number };
  /** net + n + WR theo ly do thoat (tp/sl/manual/flip/trail…) */
  byExitKind: Array<{ kind: string; n: number; net: number; wr: number }>;
  /** net + n theo symbol (top 8 theo so trade) */
  bySymbol: Array<{ symbol: string; n: number; net: number; wr: number }>;
  /** net + n theo khung thoi gian */
  byInterval: Array<{ interval: string; n: number; net: number; wr: number }>;
  /** net + n theo chieu */
  bySide: Array<{ side: string; n: number; net: number; wr: number }>;
  /** duong von tu chuoi capitalAfter (old → new) */
  equity: Array<{ t: string; capital: number; pnl?: number; symbol?: string; side?: string; exitKind?: string | null }>;
  closed: number;
  wins: number;
  winRate: number;
  netPnlPct: number;
}

export interface AutoState {
  trades: AutoTradeRow[];
  open: AutoTradeRow | null;
  /** multi-position: tat ca lenh dang mo (open = opens[0] de tuong thich cu) */
  opens?: AutoTradeRow[];
  pendings?: AutoTradeRow[];
  capital: number | null;
  balance: number; // = capital (LOCK 1 von, frontend doc balance truoc)
  /** thoi diem lan "Reset von" gan most (null = not yet tung reset qua vi DryRunState) */
  resetAt?: string | null;
  /** von goc after lan reset gan most — hien thi canh von current (0.2.86) */
  walletCapital?: number | null;
  stats: AutoStats;
  /** win-rate table grouped by pair × timeframe (all closed history) */
  byCombo?: ComboStat[];
  /** 0.2.97 — phan tich chi tiet theo ly do thoat / symbol / khung / streak */
  analytics?: AutoAnalytics;
  analyticsByBook?: Record<BookKey, AutoAnalytics>;
  recentByBook?: Record<BookKey, Array<BookRecent>>;
}

const jsonHeaders = { "Content-Type": "application/json" };

export async function fetchAutoState(): Promise<AutoState> {
  const res = await fetch("/api/autotrade");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as AutoState;
}

export async function openAutoTrade(payload: {
  symbol: string;
  interval: string;
  side: string;
  entryPrice: number;
  slPct: number;
  tpPct: number;
  leverage: number;
  /** equity share staked on this trade, % */
  stakePct: number;
  prob: number;
  acc: number;
  auc: number;
  score: number;
  capitalBefore: number;
}): Promise<AutoTradeRow | null> {
  try {
    const res = await fetch("/api/autotrade", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ action: "open", ...payload }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { trade: AutoTradeRow };
    return json.trade;
  } catch {
    return null;
  }
}

export async function closeAutoTrade(id: string, exitPrice: number, exitKind: string): Promise<AutoTradeRow | null> {
  try {
    const book = String(id ?? "").startsWith("D-") ? "liquid" : String(id ?? "").startsWith("A-") ? "vulcan" : String(id ?? "").startsWith("C-") ? "wyckoff" : "autotrade";
    const res = await fetch(`/api/${book}`, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ action: "close", id, exitPrice, exitKind }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { trade: AutoTradeRow };
    return json.trade;
  } catch {
    return null;
  }
}

export async function resetAutoTrades(): Promise<boolean> {
  try {
    const res = await fetch("/api/autotrade", {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ action: "reset" }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * LENH RESET VON DRY-RUN (0.2.86) — xoa sach book trade + dat von ve `capital`
 * (thieu → giu von vi current has / 1000). Capital write enter vi DryRunState should UI thay
 * NGAY after reset, live qua restart; trade ke open voi capitalBefore correct con so that.
 */
export async function resetAutoCapital(
  capital?: number,
  note?: string,
): Promise<{ ok: boolean; capital?: number; error?: string }> {
  try {
    const res = await fetch("/api/autotrade", {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ action: "reset_capital", ...(capital != null ? { capital } : {}), ...(note ? { note } : {}) }),
    });
    const json = (await res.json().catch(() => null)) as
      | { ok?: boolean; capital?: number; error?: string; message?: string }
      | null;
    // 0.2.92 — db_corrupt tra 503 kem `message` (hint .recover) — uu tien current no
    if (!res.ok) return { ok: false, error: json?.message ?? json?.error ?? `HTTP ${res.status}` };
    return { ok: json?.ok === true, capital: json?.capital };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "fetch failed" };
  }
}

// ─── RA SO DRY-RUN (0.2.87) — client helper cho panel Auto ────────────────────

/** Ket qua audit UI need — gon hon AuditReport day du (issues only fetch top N). */
export interface AutoAuditResult {
  ok: boolean;
  repaired: boolean;
  pnlFixed?: number;
  capitalRefixed?: number;
  finalCapital?: number | null;
  report?: {
    total: number;
    closed: number;
    ok: number;
    issues: { id: string; side: string; symbol?: string; interval?: string; exitKind: string | null; stored: number; expected: number; diff: number }[];
    sides: {
      before: { side: string; closed: number; wins: number; winRate: number; netPnl: number; mismatched: number }[];
      after: { side: string; closed: number; wins: number; winRate: number; netPnl: number; mismatched: number }[];
    };
    netBefore: number;
    netAfter: number;
  };
  error?: string;
}

/** Ra lai toan bo book dry-run: repair=false → only bao cao; true → sua ROI +
 *  chay lai chuoi von (PATCH /api/autotrade action "audit"). */
export async function auditAutoBook(repair: boolean): Promise<AutoAuditResult> {
  try {
    const res = await fetch("/api/autotrade", {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ action: "audit", repair }),
    });
    const json = (await res.json().catch(() => null)) as AutoAuditResult | null;
    if (!res.ok) return { ok: false, repaired: false, error: json?.error ?? `HTTP ${res.status}` };
    return json ?? { ok: false, repaired: false, error: "empty response" };
  } catch (e) {
    return { ok: false, repaired: false, error: e instanceof Error ? e.message : "fetch failed" };
  }
}

// ─── Telegram relay ───────────────────────────────────────────────────────────

export async function telegramConfigured(): Promise<boolean> {
  try {
    const res = await fetch("/api/telegram");
    if (!res.ok) return false;
    const json = (await res.json()) as { configured: boolean };
    return json.configured;
  } catch {
    return false;
  }
}

export interface TgStatus {
  configured: boolean;
  chatId: string | null;
  /** where the config came from — always "env" (or null when unset) */
  source: "env" | null;
}

/** Current telegram wiring (effective chat id included). */
export async function telegramStatus(): Promise<TgStatus> {
  try {
    const res = await fetch("/api/telegram");
    if (!res.ok) return { configured: false, chatId: null, source: null };
    return (await res.json()) as TgStatus;
  } catch {
    return { configured: false, chatId: null, source: null };
  }
}

/** Consume a one-time ?tg=<secret> connect link (POST /api/telegram/link/connect) —
 *  installs the bound bot token server-side; the link burns after one use. */
export async function telegramLinkConnect(
  secret: string,
): Promise<{ ok: boolean; bot?: string | null; detail?: string }> {
  try {
    const res = await fetch("/api/telegram/link/connect", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ secret }),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; bot?: string | null; error?: string } | null;
    if (!res.ok) return { ok: false, detail: json?.error ?? `HTTP ${res.status}` };
    return { ok: json?.ok === true, bot: json?.bot ?? null };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : "fetch failed" };
  }
}

/**
 * Fire-and-forget notification — resolves {ok:false, detail} instead of throwing.
 * `html: true` (default) sends with parse_mode HTML — templates must escape
 * raw < > & themselves (pair names / numbers never contain them).
 * `key` — semantic dedupe id (open:<tradeId>, near:<id>:tp, top:<5min-bucket>, …):
 * many tabs/devices share one Telegram channel, the SERVER suppresses repeats
 * of the same event (TG_DEDUPE_MS window) — 20 sessions → one message.
 * `dedupe: false` — bypass for manual sends (the "Kiem tra" test button).
 */
export async function sendTelegram(
  text: string,
  opts?: { html?: boolean; key?: string; dedupe?: boolean },
): Promise<{ ok: boolean; detail?: string }> {
  try {
    const res = await fetch("/api/telegram", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        text,
        parse_mode: opts?.html === false ? undefined : "HTML",
        key: opts?.key,
        dedupe: opts?.dedupe,
      }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as { detail?: string } | null;
      return { ok: false, detail: json?.detail ?? `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : "fetch failed" };
  }
}

// ─── Periodic stats digest (hourly / daily Telegram reports) ────────────────

const DIGEST_HR = "━━━━━━━━━━━━━━━━━━";
const sideTag = (side: string): string => (side === "LONG" ? "LONG 🟢" : side === "SHORT" ? "SHORT 🔴" : "NEUTRAL ⚪");
/** So dong toi da of bang trade — giu digest below tran 4096 ky tu Telegram */
const DIGEST_LIST_MAX = 40;
/** exitKind → icon ket qua dung DAU dong bang (each dong correct 1 icon → cot thang) */
const DIGEST_KIND: Record<string, string> = { tp: "✅", sl: "❌", flip: "🔄", manual: "✋", trail: "🚉" };
/** exitKind → ma 2 ky tu in bang monospace */
const DIGEST_KIND_CODE: Record<string, string> = { tp: "TP", sl: "SL", flip: "FL", manual: "MN", trail: "TL" };
/** skip duoi USDT cho gon bang (DOGEUSDT → DOGE) */
const baseSym = (s: string): string => s.replace(/USDT$/, "");

/**
 * Digest body — 0.2.70 redesign read fast:
 *  - khoi trang thai gon: window stats → equity → best combo → position in progress giu
 *  - bang trade monospace CO COT: icon ket qua dau dong, PnL thang cot, side L/S,
 *    ma exit (TP/SL/FL/MN), nhom theo ngay
 *  - CHI liet ke closed trade TRONG CUA SO bao cao (hourly = 1h, daily = 24h) —
 *    het kieu hourly do ca lich su 28 trade old exit each gio; cua book trong → 1 dong 😴
 * Van dem OPENS in cua book (bao "0 trade" ngay after when vua open trade read nhu
 * hong) and current "—" thay because 0% win-rate gia when not yet has trade nao chot.
 */
export function statLines(st: AutoState, sinceMs: number, title: string, periodLabel: string, floor?: { minScore: number; minAuc: number; minAcc: number; src: string }): string[] {
  // TACH FLASH - flash co desk rieng /desk, khong vao digest TG.
  const recent = st.trades
    .filter((x) => x.status === "closed" && x.exitTime && new Date(x.exitTime).getTime() >= sinceMs && !isFlashMethod(x.methodId))
    .sort((a, b) => new Date(b.exitTime ?? b.entryTime).getTime() - new Date(a.exitTime ?? a.entryTime).getTime());
  const opened = st.trades.filter((x) => !isFlashMethod(x.methodId) && new Date(x.entryTime).getTime() >= sinceMs);
  const wins = recent.filter((x) => (x.pnlPct ?? 0) > 0).length;
  const net = recent.reduce((a, x) => a + (x.pnlPct ?? 0), 0); // tong ROI-margin, KHONG phai Equity ROI
  // PnL$ CHUAN single ledger: S × pnlPct/100 — block bay Number(null)=0 tung bia
  // "+0.00 USDT" (capitalBefore/After already ngung write → null). Row co con chuoi THAT
  // (different null) then fallback chuoi; ca hai deu not has → "PnL —" (thanh that).
  const pnlParts = recent.map((x) => {
    const s = Number((x as any).stakeAmt);
    const p = Number(x.pnlPct);
    if (Number.isFinite(s) && s > 0 && Number.isFinite(p)) return (s * p) / 100;
    // stake/unstake only: no capitalBefore/After fallback
    return null;
  });
  const pnlUsd: number = pnlParts.reduce((a: number, v) => a + (v ?? 0), 0);
  const pnlTxt = pnlParts.some((v) => v != null) ? `PnL <b>${pnlUsd >= 0 ? "+" : ""}${pnlUsd.toFixed(2)} USDT</b>` : "PnL —";
  const wr = recent.length ? `${Math.round((wins / recent.length) * 100)}%` : "—";
  // Balance Δ derived from standard delta: start = balance current − Σ PnL cua so
  const eqEnd = Number(st.capital);
  const eqStart = eqEnd - pnlUsd;
  const eqDelta = Number.isFinite(eqEnd) && eqEnd > 0 && eqStart > 0 && pnlParts.some((v) => v != null) ? (pnlUsd / eqStart) * 100 : null;
  const roi = recent.length ? `ΣROI ${net >= 0 ? "+" : ""}${net.toFixed(2)}%` : "—";
  const eqTxt2 = eqDelta != null ? ` · Balance Δ ${eqDelta >= 0 ? "+" : ""}${eqDelta.toFixed(2)}%` : "";
  const capLabel = periodLabel.charAt(0).toUpperCase() + periodLabel.slice(1);
  const eq = st.capital != null ? st.capital.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
  // Total PNL (all-time) = Total - Start. Start = wallet capital (1000) from DB.
  const startCap = 1000;
  const totalPnl = Number.isFinite(eqEnd) ? eqEnd - startCap : 0;
  const totalPnlPct = startCap > 0 ? (totalPnl / startCap) * 100 : 0;
  const totalPnlTxt = `${totalPnl >= 0 ? "+" : ""}${totalPnl.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT (${totalPnlPct >= 0 ? "+" : ""}${totalPnlPct.toFixed(2)}%)`;
  // TG UPGRADE — Agent header: fetch agent from state if present, fallback HERCULES
  const anySt0 = st as any;
  const agentId = (anySt0.agent || anySt0.cfg?.agent || "HERCULES") as string;
  const ag = agentGateTuple(agentId); // [risk, score, auc, acc] — same nguon engine/UI
  const agentIcon = agentIconOf(agentId);
  const rp = agentPresetOf(agentId);
  const runnerTxt = `${rp.runnerSharePct}/${rp.runnerTpMult}/${rp.runnerTrailLock}`;
  const lines = [
    title,
    `${agentIcon} Agent: <b>${agentId}</b> · Risk ${ag[0]}% · ${floor ? `Gate ${floor.src}: Score ${floor.minScore} / AUC ${floor.minAuc.toFixed(2)} / ACC ${floor.minAcc}%` : "Gate: see /ai"} · Runner ${runnerTxt}`,
    DIGEST_HR,
    `📊 <b>${capLabel}</b>: ${opened.length} opened · ${recent.length} closed · WR <b>${wr}</b>${eqTxt2} · ${roi} · ${pnlTxt}`,
    `💰 BALANCE <b>${eq}</b> USDT · ${st.stats.closed} closed all-time | Total PNL <b>${totalPnlTxt}</b>${st.open ? " · 1 open" : ""} · WR ${st.stats.closed ? `${st.stats.winRate.toFixed(2)}%` : "—"}`,
  ];
  const best = (st.byCombo ?? []).filter((c) => c.closed >= 3).sort((a, b) => b.winRate - a.winRate)[0];
  if (best && recent.length > 0) lines.push(`🏆 Best: <b>#${baseSym(best.symbol)}</b> ${best.interval} · WR ${best.winRate.toFixed(2)}% (${best.closed} trades)`);
  if (st.open)
    lines.push(`🔓 Holding: <b>#${baseSym(st.open.symbol)}</b> ${st.open.interval} ${sideTag(st.open.side)} @ ${fmtPrice(st.open.entryPrice)}`);

  lines.push("");
  if (recent.length === 0) {
    // HOURLY 0 trades: only 1 reason line — do not stuff Best/Books/Scan/Did/Sleep (filler lap moi gio).
    // Lesson/autopsy does NOT live here: only send when autopsy that su xong (tin AUTOPSY rieng).
    // 0.3.35 — not gop cung "noise guard": ly do that nam o status engine
    const why = (anySt0.lastCycleStatus || anySt0.cfg?.lastCycleStatus || "").toString().slice(0, 120);
    lines.push(
      why
        ? `❌ No trades in this window — gate Score ${ag[1]} / AUC ${ag[2]} / ACC ${ag[3]}% · ${why}`
        : `❌ No trades in this window — no combo passed gate Score ${ag[1]} / AUC ${ag[2]} / ACC ${ag[3]}% (see engine status: floor / regression / whale / noise)`,
    );
    return lines;
  }

  // 📋 Top 5 biggest wins + Top 5 biggest losses — condensed, not do full 40 trade
  const fmtT = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hour12: false });
  const rowOf = (x: (typeof recent)[number]) => {
    const at = new Date(x.exitTime ?? x.entryTime);
    const pnl = x.pnlPct ?? 0;
    const cell = `${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}%`.padStart(6);
    const side = x.side === "LONG" ? "L" : x.side === "SHORT" ? "S" : "—";
    const code = DIGEST_KIND_CODE[x.exitKind ?? ""] ?? "—";
    return `${DIGEST_KIND[x.exitKind ?? ""] ?? "✋"} ${cell}  ${baseSym(x.symbol).padEnd(9)} ${x.interval.padStart(3)} ${side} ${code}  ${fmtT.format(at)}`;
  };
  const byPnlDesc = [...recent].sort((a, b) => (b.pnlPct ?? 0) - (a.pnlPct ?? 0));
  const winners = byPnlDesc.slice(0, 10);
  const losers = [...recent].sort((a, b) => (a.pnlPct ?? 0) - (b.pnlPct ?? 0)).slice(0, 10).filter((x) => !winners.includes(x));
  lines.push(`📋 Trades closed ${periodLabel} — Top 5 winners / Bottom 5 losers (${recent.length} total):`);
  const winRows = winners.map(rowOf);
  const loseRows = losers.map(rowOf);
  lines.push(`<code>📈 Top 5 winners:\n${winRows.join("\n")}${loseRows.length ? `\n\n📉 Bottom 5 losers:\n${loseRows.join("\n")}` : ""}</code>`);
  if (recent.length > winners.length + losers.length) lines.push(`…+${recent.length - winners.length - losers.length} other trades`);

  // 💡 Lesson rollup (0.2.71) — when per-trade AUTOPSY is mute (TG_MUTE), bai
  // hoc VAN lot enter digest: fetch autopsy LATEST in cua book, gon 1 dong.
  // Broken / empty JSON → skip silently; not has trade nao → not in gi them.
  if ((st.stats?.closed ?? 0) < 10) {
    lines.push("", `💡 Lesson: Not enough samples (n=${st.stats?.closed ?? 0}/10); at least 10 closed trades are required.`);
  } else if (recent.slice(0, 10).every((x) => (x.pnlPct ?? 0) <= 0)) for (const x of recent) {
    if (!x.autopsy) continue;
    try {
      const a = JSON.parse(x.autopsy) as { lesson?: string };
      const raw = (a.lesson ?? "").trim();
      if (!raw) continue;
      const esc = raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      lines.push("", `💡 Lesson (#${baseSym(x.symbol)} ${x.interval}): ${esc.length > 130 ? `${esc.slice(0, 130)}…` : esc}`);
      break; // new most before — only 1 bai hoc each digest
    } catch {
      continue;
    }
  }
  return lines;
}

/** Trigger the server-side digest sender — dedupe/boundary logic lives there. */
export async function pushAutoStats(body: { hourly?: boolean; daily?: boolean; force?: boolean }): Promise<boolean> {
  try {
    const res = await fetch("/api/autotrade/push", { method: "POST", headers: jsonHeaders, body: JSON.stringify(body) });
    return res.ok;
  } catch {
    return false;
  }
}

// ─── Config (localStorage) ────────────────────────────────────────────────────

export const AUTO_LS_KEY = "utp.auto";

export interface AutoConfig {
  /** Agent — ATHENA | HERCULES | ZEUS | OLYMPUS (OLYMPUS locked) */
  agent?: "ATHENA" | "HERCULES" | "ZEUS" | "OLYMPUS";
  on: boolean;
  /** dry-run starting equity, USDT */
  capital: number;
  /** share of equity staked per trade, % (100 = all-in) — DAY CHINH LA
   *  stakePct write enter each trade row (MOT num, hai ten goi: riskPct above
   *  panel = stakePct in DB/prompt LLM). Engine kep bang tran runtime
   *  RISK_MAX_STAKE (params.ts §4e) luc enter trade/lat chieu; trade write so already
   *  kep, moi thong ke after that correct theo so thuc cam. */
  riskPct: number;
  /** TP/SL source: "dyn" = dynamic calculator pair × time × volume measured
   *  at entry time (default, 0.2.74 — ATR% × heat(TR 5 klines gan vs ATR) × vol(20
   *  vs 100 klines); degenerates to the legacy ATR mode when the regime is
   *  neutral), "auto" = the scan row's train-time ATR levels, "manual" = fixed */
  tpMode: "dyn" | "auto" | "manual";
  /** manual SL % (price move, before leverage) — used when tpMode = manual */
  slPct: number;
  /** manual TP % (price move, before leverage) — used when tpMode = manual */
  tpPct: number;
  /** ATR × multiplier for live entry levels — used when tpMode is "dyn" and the
   *  scan row carries no retrained coef; 1.5 ≈ the classic ATR stop (the
   *  heat/volume multipliers modulate AROUND this backbone) */
  atrCoef: number;
  /** cycle interval, minutes */
  cycleMin: number;
  /** cac khung gio engine CHAY (scan + train + enter trade) — bat tat above panel;
   *  khung tat is skip han khoi vong quet/train ke tiep */
  runTf: string[];
  /** NGUONG CHAT LUONG CHUNG — mot bo ba setpoint duy most ap cho MOI tang: open
   *  trade, bu DCA and dang broadcast (gateRow). Chinh mot cho above Auto panel. */
  minAuc: number;
  minAcc: number;
  /** min score (= (AUC−0.5)×100 + (ACC−50) + tin cay×15) — loc model reach nguong
   *  metrics but thieu tu tin */
  minScore: number;
  /** wait after an SL exit on the same combo, minutes (0 = off) */
  cooldownMin: number;
  /** max DCA adds into a losing position while the model still confirms the
   *  direction — each add averages the entry and re-anchors SL/TP on the new
   *  average (0 = off; the SL then closes the position as before) */
  dcaMax: number;
  /** auto-post a stats digest to Telegram at the top of every hour */
  statHourly: boolean;
  /** auto-post a stats digest to Telegram once a day */
  statDaily: boolean;
  /** base URL of the the LLM pool endpoint, e.g. http://127.0.0.1:8888 —
   *  the risk officer runs silently in the backend (no UI toggle) */
  llmUrl: string;
  /** model name sent with each request (informational — the server binds one model) */
  llmModel: string;
  /** Legacy panel timeout, retained for settings compatibility; entry review is capped at 10s. */
  llmTimeoutSec: number;
  /** Risk officer outage always blocks entry; this is normalized to true. */
  llmFailClosed: boolean;
  /** skip auto-entries whose last closed candle is a whale bar (≥4σ volume) */
  whaleFilter: boolean;
  /** broadcast the "TOP coin tiem nang" scan digest to Telegram every 5 min */
  broadcast: boolean;
  /** LAT CHIEU TU DONG — when trade in progress open and scan new of CUNG cap/khung dao
   *  chieu voi tin hieu reach du nguong chat luong (same gate enter trade + noise band
   *  + not regressed), engine close trade old (exitKind "flip") and open trade
   *  nguoc chieu NGAY in chu ky that. Thi truong luon bien dong — du bao only
   *  is du bao; flip is cach bot theo kich. false = giu trade toi TP/SL. */
  autoFlip: boolean;
  /** FLIP COOLDOWN — phut block lat chieu lai above same combo after lan flip gan
   *  most (exitKind="flip"). Anti-churn: model dao chieu lien tuc in thi
   *  truong nhieu has the lat each cycle (5 phut), each lan tra spread + reset
   *  SL/TP. 0 = tat (giu hanh vi old). Self-improve agent tu nan theo flip-
   *  expectancy that. */
  flipCooldownMin: number;
  /** TRAILING STOP — dung trade di dong bao ve loi nhuan: when loi (theo % di
   *  chuyen gia, not yet nhan don bay) reach trailActPct then stop bam theo dinh
   *  (LONG) / bottom (SHORT) cach trailDistPct%; gia lui du khoang cach is chot
   *  loi tai cho (exitKind "trail"). TP/SL tinh still hieu luc nhu luoi an toan. */
  trailOn: boolean;
  /** 🤖 TU DE XUAT thong so trailing theo pair × don bay × khung gio (0.2.63):
   *  each trade when open is do ATR(14)% above chinh khung giao dich, nhan he so
   *  don bay √(10/lev) roi khoa act/dist rieng (xem trailAutoLevels). Khi in progress
   *  bat, 2 o thu cong ben below is skip. false = dung 2 so thu cong chung
   *  cho moi cap nhu ban 0.2.62. */
  trailAuto: boolean;
  /** % di chuyen gia (not yet nhan don bay) need reach before when stop bat dau bam */
  trailActPct: number;
  /** khoang cach % tu dinh/bottom tot most toi stop trailing */
  trailDistPct: number;
  /** Trail ROI arm - peak ROI above this starts trailing, % ROI */
  trailRoiArm: number;
  /** Trail ROI giveback - stop follows peak minus this, % ROI */
  trailRoiGiveback: number;
  /** trail net after when already bank TP1, % ROI net */
  trailRoiGivebackAfterTp1: number;
  /** Extra SL distance on DCA and TP1, % price */
  dcaTp1SlExtra: number;
  /** 0.3.3 — TP1 PARTIAL → RUNNER: cham TP lan dau only chot runnerSharePct% stake
   *  (after phi), phan con lai chay tiep voi SL ve breakeven (BE), TP open rong
   *  ×runnerTpMult and trail ratchet lock profit runnerTrailLock × quang di. false =
   *  close toan bo tai TP nhu old. Tra loi "chot som" — mot nua still chay tiep,
   *  muon RR high hon not need day TP xa toi muc not con trade nao cham. */
  runnerOn: boolean;
  /** phan chot tai TP1, % stake (30/50/70 — 50 = nua chot, nua chay) */
  runnerSharePct: number;
  /** TP runner open rong = tpPct × he so this (1..5) */
  runnerTpMult: number;
  /** trail runner khoa each lan quang di thuan × he so this (0..1), CHI TANG */
  runnerTrailLock: number;
  /** 0.3.3 — SL CONFIRM: SL must is thay exceed lien tuc N nhip watcher (20s/nhip)
   *  HOAC exceed sau ≥ 15% be rong stop new chot — wick quet SL mot nhip roi quay
   *  dau not con quet sach stop ("SL non"). 0 = tat, hanh vi old cham is close. */
  slConfirmTicks: number;
}

export const AUTO_DEFAULTS: AutoConfig = {
  on: false,
  agent: "HERCULES",
  capital: 1000,
  // audit 04/11: 25% von/trade is nguyen nhan −40% net ROI hoa small thanh
  // swing von large; khuyen nghi 2-3%/trade — mac dinh 3, cap RISK_MAX_STAKE
  // (params §4e) kep bat ke panel dat gi. SET CUNG [10,20,30,50] o RISK_CHOICES.
  riskPct: 5,
  tpMode: "dyn",
  slPct: 1,
  tpPct: 1.5,
  atrCoef: 2.5,
  cycleMin: 5,
  runTf: [...INTERVALS],
  // nguong chung mac dinh = setpoint broadcast 31/10 (60 / 0.8 / 70) — dong bo
  // BCAST_* in bcast-gate.ts; migration tu 0.55/55 thoi "no UI" nam o
  // loadAutoConfig + engine.loadEngine
  minAuc: 0.8,
  minAcc: 70,
  minScore: 60,
  cooldownMin: 30,
  dcaMax: 1,
  statHourly: true,
  statDaily: true,
  llmUrl: LLM_URL_DEFAULT,
  llmModel: LLM_MODEL_DEFAULT,
  llmTimeoutSec: 90,
  llmFailClosed: true,
  whaleFilter: true,
  broadcast: true,
  autoFlip: true,
  // flip cooldown — tat mac dinh (0) to giu hanh vi old; self-improve agent will
  // bat when flip-expectancy that am (xem decidePatch @ self-improve.ts).
  flipCooldownMin: 0,
  // trailing stop - always ON, locked, cannot be turned off. trailAuto defaults
  // ON: each trade auto-proposes act/dist from ATR(pair x timeframe) x leverage (0.2.63);
  // the 2 numbers below are manual fallback when trailAuto=false and when klines fail.
  trailOn: true,
  trailAuto: true,
  trailActPct: 1,
  trailDistPct: 0.8,
  trailRoiArm: 4,
  trailRoiGiveback: 1,
  trailRoiGivebackAfterTp1: 2,
  dcaTp1SlExtra: 1,
  // 0.3.3 — TP1→runner + SL confirm: bat san because sua correct hai pain user bao:
  // "cac trade is chot som and SL non… increase RR then ko bat trade dc nua" — TP1 bank
  // nua, runner chay exit RR high hon; SL doi confirm, wick nong not quet sach.
  runnerOn: true,
  runnerSharePct: 50,
  runnerTpMult: 2,
  runnerTrailLock: 0.5,
  slConfirmTicks: 2,
};
export const COOLDOWN_CHOICES = [0, 15, 30, 60] as const;
/** phan chot TP1 cho runner — choices panel (0.3.3) */
export const RUNNER_SHARE_CHOICES = [30, 50, 70] as const;
/** nhip confirm SL — choices panel, don vi nhip watcher 20s (0.3.3; 0 = tat) */
export const SL_CONFIRM_CHOICES = [0, 2, 3, 5] as const;
/** FLIP cooldown choices — dong bo voi COOLDOWN_CHOICES. 0 = tat. */
export const FLIP_COOLDOWN_CHOICES = [0, 15, 30, 60] as const;
/** DCA adds allowed into a losing position (model still confirming) */
export const DCA_CHOICES = [0, 1, 2] as const;
/** Stake/trade chon above panel — them 2/3/5% (audit khuyen nghi) giu nguyen
 *  cac muc old; engine still kep bang RISK_MAX_STAKE cho du chon muc nao. */
export const RISK_CHOICES = [10, 20, 30, 50] as const; // SET CUNG min 10% / max 50%
export const TP_MODES = ["dyn", "auto", "manual"] as const;

/** Chuan hoa tpMode — MOT nguon cho localStorage (loadAutoConfig), engine.json
 *  (loadEngine) and browser sync (syncEngine). 0.2.74 nang mode "atr" (ATR thuan,
 *  default not yet tung has UI rieng) thanh "dyn" — calculator dong pair × time ×
 *  volume; gia tri "atr" old in config/engine.json map thang sang "dyn"
 *  (cong thuc old chinh is truong hop suy bien heatMul = volMul = 1). Gia tri la
 *  / thieu also roi ve "dyn" — an toan mac dinh. */
export function sanitizeTpMode(v: unknown): "dyn" | "auto" | "manual" {
  return v === "manual" ? "manual" : v === "auto" ? "auto" : "dyn";
}

/** auto-trade rescan cycle choices — minutes + display label ("1w" = 1 tuan) */
export const CYCLE_CHOICES = [
  { m: 5, label: "5" },
  { m: 10, label: "10" },
  { m: 15, label: "15" },
  { m: 30, label: "30" },
  { m: 60, label: "1h" },
  { m: 240, label: "4h" },
  { m: 1440, label: "1d" },
  { m: 10080, label: "1w" },
] as const;

/** Chuan hoa danh sach khung gio chay: only nhan member hop le of INTERVALS,
 *  sap theo thu tu goc, trung then gop — rong/toan wrong then tra ve all
 *  (not bao gio to engine chay 0 khung). */
export function sanitizeRunTf(v: unknown): string[] {
  const set = new Set(
    (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && (INTERVALS as readonly string[]).includes(x)),
  );
  const list = INTERVALS.filter((i) => set.has(i));
  return list.length ? [...list] : [...INTERVALS];
}

/** Kep bo ba NGUONG CHAT LUONG CHUNG enter vung hop le — dung o MOI cua nhan cfg
 *  (localStorage, engine.json, POST /api/engine sync) to not duong nao danh
 *  lot gia tri lech. Migration: bo 0.55/55 is default thoi minAuc/minAcc con
 *  "no UI" (before 1/11) — not yet tung is chinh tay should nang thang up nguong
 *  chung new thay because giu lai. */
export function sanitizeFloors(
  auc: unknown,
  acc: unknown,
  score: unknown,
): { minAuc: number; minAcc: number; minScore: number } {
  const legacy = auc === 0.55 && acc === 55;
  const num = (x: unknown, lo: number, hi: number, dflt: number): number =>
    typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : dflt;
  return {
    minAuc: legacy ? AUTO_DEFAULTS.minAuc : num(auc, 0.5, 0.95, AUTO_DEFAULTS.minAuc),
    minAcc: legacy ? AUTO_DEFAULTS.minAcc : num(acc, 50, 90, AUTO_DEFAULTS.minAcc),
    minScore: num(score, 0, 95, AUTO_DEFAULTS.minScore),
  };
}

export function loadAutoConfig(): AutoConfig {
  try {
    const raw = localStorage.getItem(AUTO_LS_KEY);
    if (!raw) return AUTO_DEFAULTS;
    const p = JSON.parse(raw) as Partial<AutoConfig>;
    return {
      on: p.on === true,
      agent: (["ATHENA","HERCULES","ZEUS","OLYMPUS"] as const).includes(p.agent as any) ? (p.agent as "ATHENA"|"HERCULES"|"ZEUS"|"OLYMPUS") : AUTO_DEFAULTS.agent,
      capital: typeof p.capital === "number" && p.capital > 0 ? p.capital : AUTO_DEFAULTS.capital,
      riskPct: RISK_CHOICES.includes(p.riskPct as (typeof RISK_CHOICES)[number]) ? (p.riskPct as number) : AUTO_DEFAULTS.riskPct,
      tpMode: sanitizeTpMode(p.tpMode),
      slPct: typeof p.slPct === "number" ? Math.min(20, Math.max(0.2, p.slPct)) : AUTO_DEFAULTS.slPct,
      tpPct: typeof p.tpPct === "number" ? Math.min(30, Math.max(0.2, p.tpPct)) : AUTO_DEFAULTS.tpPct,
      atrCoef: typeof p.atrCoef === "number" && p.atrCoef > 0 ? Math.min(5, Math.max(0.5, p.atrCoef)) : AUTO_DEFAULTS.atrCoef,
      cycleMin: CYCLE_CHOICES.some((c) => c.m === p.cycleMin) ? (p.cycleMin as number) : AUTO_DEFAULTS.cycleMin,
      // nguong chung — kep + migration legacy in sanitizeFloors (mot nguon)
      ...sanitizeFloors(p.minAuc, p.minAcc, p.minScore),
      cooldownMin: COOLDOWN_CHOICES.includes(p.cooldownMin as 0 | 15 | 30 | 60)
        ? (p.cooldownMin as number)
        : AUTO_DEFAULTS.cooldownMin,
      dcaMax: DCA_CHOICES.includes(p.dcaMax as 0 | 1 | 2) ? (p.dcaMax as number) : AUTO_DEFAULTS.dcaMax,
      runTf: sanitizeRunTf(p.runTf),
      statHourly: p.statHourly !== false,
      statDaily: p.statDaily !== false,
      llmUrl:
        typeof p.llmUrl === "string" && /^https?:\/\/\S{1,120}$/.test(p.llmUrl.trim()) ? p.llmUrl.trim() : AUTO_DEFAULTS.llmUrl,
      llmModel: typeof p.llmModel === "string" && p.llmModel.length <= 60 ? p.llmModel : AUTO_DEFAULTS.llmModel,
      llmTimeoutSec:
        typeof p.llmTimeoutSec === "number" && p.llmTimeoutSec >= 10 && p.llmTimeoutSec <= 600
          ? Math.round(p.llmTimeoutSec)
          : AUTO_DEFAULTS.llmTimeoutSec,
      // FAILCLOSED-TOGGLE — honor the saved panel toggle instead of forcing
      // fail-closed; the default stays true when the field was never set.
      llmFailClosed: p.llmFailClosed !== false,
      whaleFilter: p.whaleFilter !== false,
      broadcast: p.broadcast !== false,
      autoFlip: p.autoFlip !== false,
      flipCooldownMin: FLIP_COOLDOWN_CHOICES.includes(p.flipCooldownMin as 0 | 15 | 30 | 60)
        ? (p.flipCooldownMin as number)
        : AUTO_DEFAULTS.flipCooldownMin,
      trailOn: true, // Locked ON - ignore saved/API value, never allow OFF.
      trailAuto: p.trailAuto !== false,
      trailActPct:
        typeof p.trailActPct === "number" && p.trailActPct > 0 ? Math.min(10, Math.max(0.2, p.trailActPct)) : AUTO_DEFAULTS.trailActPct,
      trailDistPct:
        typeof p.trailDistPct === "number" && p.trailDistPct > 0 ? Math.min(10, Math.max(0.1, p.trailDistPct)) : AUTO_DEFAULTS.trailDistPct,
      trailRoiGivebackAfterTp1:
        typeof p.trailRoiGivebackAfterTp1 === "number" && p.trailRoiGivebackAfterTp1 >= 0
          ? Math.min(10, Math.max(0, p.trailRoiGivebackAfterTp1)) : AUTO_DEFAULTS.trailRoiGivebackAfterTp1,
      trailRoiArm:
        typeof p.trailRoiArm === "number" && p.trailRoiArm > 0 ? Math.min(20, Math.max(0.5, p.trailRoiArm)) : AUTO_DEFAULTS.trailRoiArm,
      trailRoiGiveback:
        typeof p.trailRoiGiveback === "number" && p.trailRoiGiveback >= 0 ? Math.min(10, Math.max(0, p.trailRoiGiveback)) : AUTO_DEFAULTS.trailRoiGiveback,
      dcaTp1SlExtra:
        typeof p.dcaTp1SlExtra === "number" && p.dcaTp1SlExtra >= 0 ? Math.min(5, Math.max(0, p.dcaTp1SlExtra)) : AUTO_DEFAULTS.dcaTp1SlExtra,
      // 0.3.3 — TP1→runner + SL confirm: thieu field (cfg old) → mac dinh BAT
      runnerOn: p.runnerOn !== false,
      runnerSharePct: RUNNER_SHARE_CHOICES.includes(p.runnerSharePct as (typeof RUNNER_SHARE_CHOICES)[number])
        ? (p.runnerSharePct as number)
        : AUTO_DEFAULTS.runnerSharePct,
      runnerTpMult:
        typeof p.runnerTpMult === "number" && p.runnerTpMult >= 1 && p.runnerTpMult <= 5 ? p.runnerTpMult : AUTO_DEFAULTS.runnerTpMult,
      runnerTrailLock:
        typeof p.runnerTrailLock === "number" && p.runnerTrailLock > 0 && p.runnerTrailLock <= 1
          ? p.runnerTrailLock
          : AUTO_DEFAULTS.runnerTrailLock,
      slConfirmTicks: SL_CONFIRM_CHOICES.includes(p.slConfirmTicks as (typeof SL_CONFIRM_CHOICES)[number])
        ? (p.slConfirmTicks as number)
        : AUTO_DEFAULTS.slConfirmTicks,
    };
  } catch {
    return AUTO_DEFAULTS;
  }
}

export function saveAutoConfig(cfg: AutoConfig): void {
  try {
    localStorage.setItem(AUTO_LS_KEY, JSON.stringify(cfg));
  } catch {
    // storage blocked — config lives for this session only
  }
}
