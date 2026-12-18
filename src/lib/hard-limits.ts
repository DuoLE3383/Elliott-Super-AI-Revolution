// ─── hard-limits — code-level risk ceilings (cannot be raised by config) ─────
//
// These are the absolute safety ceilings for every position the app opens or
// mirrors to a venue. Runtime params (/ai RISK_MAX_LEV / RISK_MAX_STAKE /
// SL_ROI_MAX), engine.json, env vars, agent presets, the browser sync and the
// force-open APIs can only LOWER the effective values — never exceed them.
// Changing these numbers requires a code change + review.
//
// This module is dependency-free on purpose: params.ts, llm.ts, engines and
// live-order modules all import it, and the offline tests load it directly.

/** Absolute leverage ceiling (x). */
export const HARD_MAX_LEV = 5;
/** Absolute per-trade stake ceiling, % of capital/equity. */
export const HARD_MAX_STAKE_PCT = 3;
/** Absolute ROI-at-SL ceiling (slPct x leverage), % — matches SL_ROI_MAX default. */
export const HARD_MAX_SL_ROI_PCT = 20;
/** Minimum reward:risk (tp/sl) the code gate accepts. */
export const HARD_MIN_RR = 1;
/** Liquidation distance must be at least this multiple of the SL distance. */
export const HARD_MIN_LIQ_SL_RATIO = 2;

/** Clamp a leverage to [1, HARD_MAX_LEV]. Non-finite / < 1 → 1. */
export function hardLev(lev: number): number {
  const n = Number(lev);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(HARD_MAX_LEV, n);
}

/** Clamp a stake % to [0, HARD_MAX_STAKE_PCT]. Non-finite / <= 0 → 0. */
export function hardStake(pct: number): number {
  const n = Number(pct);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(HARD_MAX_STAKE_PCT, n);
}

/** Effective ROI-at-SL cap: configured cap (0 = off) can only tighten the hard cap. */
export function hardSlRoiCap(configured: number): number {
  const n = Number(configured);
  return Number.isFinite(n) && n > 0 ? Math.min(n, HARD_MAX_SL_ROI_PCT) : HARD_MAX_SL_ROI_PCT;
}

/**
 * Live collateral (margin) for one venue order. Slot sizing (available x ratio
 * / free slots) is kept, but it can never exceed HARD_MAX_STAKE_PCT of the
 * wallet balance (capital), nor the requested stake %.
 */
export function liveCollateral(opts: {
  available: number;
  balance: number;
  ratio: number;
  slotsLeft: number;
  stakePct: number;
}): number {
  const avail = Number.isFinite(opts.available) && opts.available > 0 ? opts.available : 0;
  const bal = Number.isFinite(opts.balance) && opts.balance > 0 ? opts.balance : 0;
  const slots = Math.max(1, Math.floor(Number(opts.slotsLeft) || 1));
  const ratio = Math.min(1, Math.max(0, Number(opts.ratio) || 0));
  const slotSize = (avail * ratio) / slots;
  const stakeCap = (bal * hardStake(opts.stakePct)) / 100;
  return Math.max(0, Math.min(slotSize, stakeCap));
}

export interface HardRiskInput {
  /** SL distance, % of price */
  slPct: number;
  /** TP distance, % of price */
  tpPct: number;
  leverage: number;
  /** stake, % of capital */
  stakePct: number;
}

/**
 * CODE GATE — hard position-risk rules evaluated on the FINAL numbers that
 * will be executed. Returns the list of violated rules (empty = pass).
 * @param feeRtRoi round-trip fee cost in ROI % at this leverage (feeRoi(lev, 2))
 * @param slRoiCapConfigured runtime SL_ROI_MAX (0 = off → hard cap still applies)
 */
export function hardRiskVeto(s: HardRiskInput, feeRtRoi: number, slRoiCapConfigured = HARD_MAX_SL_ROI_PCT): string[] {
  const out: string[] = [];
  const sl = Number(s.slPct);
  const tp = Number(s.tpPct);
  const lev = Number(s.leverage);
  const stake = Number(s.stakePct);
  if (!Number.isFinite(sl) || sl <= 0 || !Number.isFinite(tp) || tp <= 0) {
    out.push(`invalid SL/TP (sl ${s.slPct}, tp ${s.tpPct})`);
    return out;
  }
  if (!Number.isFinite(lev) || lev < 1) out.push(`invalid leverage ${s.leverage}`);
  if (!Number.isFinite(stake) || stake <= 0) out.push(`invalid stake ${s.stakePct}`);
  if (out.length) return out;
  const fee = Number.isFinite(feeRtRoi) && feeRtRoi > 0 ? feeRtRoi : 0;
  const netTp = tp * lev - fee;
  if (netTp <= 0) out.push(`fee inversion: net tp ROI ${netTp.toFixed(2)}% <= 0 at x${lev}`);
  const liqPct = lev > 1 ? 100 / lev : 100;
  const liqRatio = liqPct / sl;
  if (liqRatio < HARD_MIN_LIQ_SL_RATIO) out.push(`liquidation only ${liqRatio.toFixed(2)}x beyond SL ${sl.toFixed(2)}% - skip`);
  const rr = tp / sl;
  if (rr < HARD_MIN_RR) out.push(`rr 1:${rr.toFixed(2)} below 1:${HARD_MIN_RR} - skip`);
  if (stake > HARD_MAX_STAKE_PCT + 1e-9) out.push(`stake ${stake}% > ${HARD_MAX_STAKE_PCT}% cap`);
  if (lev > HARD_MAX_LEV + 1e-9) out.push(`leverage x${lev} > ${HARD_MAX_LEV} cap`);
  const roiCap = hardSlRoiCap(slRoiCapConfigured);
  const slRoi = sl * lev;
  if (slRoi > roiCap + 1e-6) out.push(`SL ROI ${slRoi.toFixed(2)}% > ${roiCap}% cap`);
  return out;
}
