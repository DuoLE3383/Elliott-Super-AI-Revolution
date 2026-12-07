// ─── binance-time — compensate local clock drift for signed Binance calls ────
// WSL2 clocks run ahead of real time after Windows sleep/resume; Binance
// rejects signed requests with -1021 ("Timestamp ... ahead of the server's
// time") when the local timestamp is more than 1s ahead. We sync an offset
// from /fapi/v1/time (cached 10 min) and apply it to every signed timestamp.

const HOST = (): string => {
  const raw = (process.env.BINANCE_TRADE_HOST ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(raw) ? raw : "https://fapi.binance.com";
};

const TTL = 10 * 60_000;
let offsetMs = 0;
let syncedAt = 0;

/** Current compensation in ms (diagnostics). */
export function binanceOffsetMs(): number {
  return offsetMs;
}

/** Force a re-sync (called automatically when the cache expires). */
export async function syncBinanceTime(): Promise<void> {
  try {
    const t0 = Date.now();
    const res = await fetch(`${HOST()}/fapi/v1/time`, { signal: AbortSignal.timeout(5_000) });
    const j = (await res.json().catch(() => null)) as { serverTime?: number } | null;
    const st = j?.serverTime;
    if (typeof st === "number") {
      offsetMs = st - Math.round((t0 + Date.now()) / 2);
      syncedAt = Date.now();
      if (Math.abs(offsetMs) > 500) {
        console.warn(`[binance-time] local clock drift ${offsetMs}ms vs Binance server — compensating (fix the host clock: sudo hwclock -s)`);
      }
    }
  } catch {
    /* keep the previous offset; signed calls fall back to local time */
  }
}

/** Server-corrected timestamp for signed requests. */
export async function binanceNow(): Promise<number> {
  const now = Date.now();
  if (!syncedAt || now - syncedAt > TTL) await syncBinanceTime();
  return Date.now() + offsetMs;
}
