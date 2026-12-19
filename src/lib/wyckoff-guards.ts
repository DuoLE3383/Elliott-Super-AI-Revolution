// Entry checks for book C. Kept free of db imports so they can be tested alone.

/** Why a candidate must not be opened, or null.
 *  price: live price; stop: what the DAILY exit rule would use right now;
 *  signalCloseMs: close time of the candle that produced the signal;
 *  lastExitMs: when this symbol was last closed in book C (0 = never). */
export function wyckoffEntryBlock(a: { price: number; stop: number; signalCloseMs: number; lastExitMs: number }): string | null {
  if (!(a.price > 0)) return "no live price";
  if (a.stop >= a.price) return "exit stop already at or above price";
  if (a.lastExitMs >= a.signalCloseMs) return "same signal candle as the last exit";
  return null;
}
