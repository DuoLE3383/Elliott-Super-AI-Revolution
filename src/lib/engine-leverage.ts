// ─── engine-leverage — leverage sizing + final hard-limit gate ───────────────
// Extracted verbatim from engine.ts (pure refactor): dynLeverage (also used by
// force-open + flashEngine via the engine.ts re-export), stakeCompLev and
// hardGateFinal. Pure functions, no module state.

import { feeRoi } from "./autotrade";
import { SL_ROI_MAX, pval } from "./params";
import { HARD_MAX_LEV, hardLev, hardRiskVeto } from "./hard-limits";

// B 0.3.4 — dynamic leverage 5x-20x theo score + ATR
// score vua du gate -> 5x, manh +15 score -> 20x, ATR to -> tu ha lev
// Tran cung 20x — not bao gio exceeded, du score high toi where

export function dynLeverage(score: number, minScore: number, atrPct: number): number {
  const scorePart = 5 + Math.min(15, Math.max(0, score - minScore)) * 1.0;
  const volPart = Math.max(0.33, Math.min(1, 0.6 / Math.max(0.3, atrPct)));
  const lev = Math.round(scorePart * volPart);
  // HARD-LIMITS — never above HARD_MAX_LEV, whatever score/ATR say.
  return hardLev(Math.min(HARD_MAX_LEV, Math.max(1, lev)));
}

// stake nho -> lev lon bu notional — still capped at HARD_MAX_LEV (hard-limits.ts)
export function stakeCompLev(baseLev: number, stakePct: number): number {
  const comp = 10 / Math.max(1, stakePct);
  return hardLev(Math.round(baseLev * comp));
}

/** HARD-LIMITS code gate on the FINAL executed numbers (defense in depth —
 *  llmReview runs the same rules, this one runs even if the review path changes). */
export function hardGateFinal(sl: number, tp: number, lev: number, stake: number): string[] {
  return hardRiskVeto({ slPct: sl, tpPct: tp, leverage: lev, stakePct: stake }, feeRoi(lev, 2), pval("SL_ROI_MAX", SL_ROI_MAX));
}
