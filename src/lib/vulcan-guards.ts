// Book A candle and stop rules, free of db imports so they can be tested alone.

/** Candles that have closed. The exchange also returns the forming one, which
 *  at its first sight has almost no range: stops and signals were judged on it. */
export function closedCandles<T extends { t: number }>(kl: T[], tfMs: number, now: number): T[] {
  return kl.filter((k) => k.t + tfMs <= now);
}

/** Has the live price reached the stop? */
export function stopReached(side: "LONG" | "SHORT", price: number, stop: number): boolean {
  if (!(price > 0) || !(stop > 0)) return false;
  return side === "LONG" ? price <= stop : price >= stop;
}
