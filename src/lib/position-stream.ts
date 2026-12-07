import { startLiveStream } from "./live-stream";

const streams = new Map<string, () => void>();

/** Keep one live price stream per symbol that has an open autotrade position. */
export function syncPositionStreams(symbols: string[], onTick: (symbol: string) => void): void {
  const want = new Set(symbols.filter(Boolean));
  for (const [sym, stop] of streams) {
    if (!want.has(sym)) {
      try { stop(); } catch { /* already stopped */ }
      streams.delete(sym);
    }
  }
  for (const sym of want) {
    if (streams.has(sym)) continue;
    const stop = startLiveStream(sym, "1m", () => onTick(sym));
    streams.set(sym, stop);
  }
}
