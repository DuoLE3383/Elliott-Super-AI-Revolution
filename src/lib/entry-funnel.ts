export type EntryPriceDecision =
  | { kind: "enter"; entryPrice: number }
  | { kind: "wait"; targetPrice: number; driftPct: number };

export function slParamForEntry(
  tpMode: "manual" | "dyn" | "auto",
  configuredSlPct: number,
  candidateSlPct: number,
): number {
  if (tpMode === "manual") return configuredSlPct;
  return Number.isFinite(candidateSlPct) && candidateSlPct > 0
    ? candidateSlPct
    : configuredSlPct;
}

export function entryPriceDecision(
  marketPrice: number,
  scanPrice?: number,
  maxDriftPct = 1,
): EntryPriceDecision {
  if (!Number.isFinite(scanPrice) || !scanPrice || scanPrice <= 0) {
    return { kind: "enter", entryPrice: marketPrice };
  }

  const driftPct = (Math.abs(marketPrice - scanPrice) / scanPrice) * 100;
  if (driftPct > maxDriftPct) {
    return { kind: "wait", targetPrice: scanPrice, driftPct };
  }

  return { kind: "enter", entryPrice: marketPrice };
}

/**
 * Per-scan record of candidates that a post-selection entry gate already
 * blocked (SL need > param, inverse C/D, BTC trend, LLM veto, ...).
 * Without it the engine re-selected the same top-ranked, blocked candidate
 * every tick and never evaluated the next one. A blocked candidate stays
 * skipped only until the next scan; every other candidate still has to pass
 * every gate, so no gate is loosened.
 */
export class ScanGateSkip {
  private scanAt = Number.NaN;
  private keys = new Set<string>();

  private static key(symbol: string, interval: string, side: string): string {
    return `${symbol}|${interval}|${side}`;
  }

  /** Reset when a different scan is consumed. */
  sync(scanAt: number): void {
    if (scanAt !== this.scanAt) {
      this.scanAt = scanAt;
      this.keys = new Set();
    }
  }

  add(symbol: string, interval: string, side: string): void {
    this.keys.add(ScanGateSkip.key(symbol, interval, side));
  }

  has(symbol: string, interval: string, side: string): boolean {
    return this.keys.has(ScanGateSkip.key(symbol, interval, side));
  }

  get size(): number {
    return this.keys.size;
  }
}

/**
 * LONG pre-filter penalties (-5 when the Wyckoff/liquidity XOR rejects, -5
 * when the probability toward the trade is below 0.60). Works on a COPY so the
 * shared scan row is never mutated (the old in-place write compounded -5 on
 * every 20 s tick). The penalised score is re-checked against the effective
 * score floor, so a penalty can never let a row trade under the floor.
 */
export function applyLongEntryPenalties<T extends { score: number; prob: number }>(
  cand: T,
  xorApprove: boolean,
  minScore: number,
): { row: T; wyPenalty: boolean; probPenalty: boolean; belowFloor: boolean } {
  const wyPenalty = !xorApprove;
  const probToward = Number.isFinite(cand.prob) ? cand.prob : 0.5;
  const probPenalty = probToward < 0.6;
  const pen = (wyPenalty ? 5 : 0) + (probPenalty ? 5 : 0);
  const row = pen > 0 ? { ...cand, score: Math.max(0, (cand.score ?? 0) - pen) } : cand;
  return { row, wyPenalty, probPenalty, belowFloor: (row.score ?? 0) < minScore };
}

/**
 * ATR% to feed dynLeverage. The live ATR (dyn mode) or a freshly measured ATR
 * is used; the SL% is never used as a stand-in. null means "no ATR known" and
 * the caller must fall back to the lowest leverage.
 */
export function leverageAtrPct(liveAtrPct?: number | null, measuredAtrPct?: number | null): number | null {
  for (const v of [liveAtrPct, measuredAtrPct]) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

/** Floors a pending entry must still meet when it settles: the stricter of the
 *  owner's cfg floors and the effective (DQF) floors — never looser than either. */
export function pendingSettleFloors(
  cfg: { minScore?: number; minAuc?: number; minAcc?: number },
  eff: { minScore?: number; minAuc?: number; minAcc?: number },
): { minScore: number; minAuc: number; minAcc: number } {
  const hi = (a?: number, b?: number) => Math.max(Number.isFinite(a) ? Number(a) : 0, Number.isFinite(b) ? Number(b) : 0);
  return { minScore: hi(cfg.minScore, eff.minScore), minAuc: hi(cfg.minAuc, eff.minAuc), minAcc: hi(cfg.minAcc, eff.minAcc) };
}
