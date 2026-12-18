// ─── engine-prices — ticker board cache + mark/last/exit/close price helpers ─
// Extracted verbatim from engine.ts (pure refactor). The ticker cache lives in
// the shared engine state (eng().v.tickers / tickersAt) — no state of its own.

import { eng } from "./engine-state";
import { aliasFuturesSymbol, type Ticker } from "./types";
import { fetchKlinesDirect, fetchBoard24h } from "./klines-direct";
import { UNIVERSE } from "./universe";
import { TICKERS_TTL } from "./params";
import { getLastPrice, getMarkPrice } from "./mark-price";

// ─── tickers (whole futures board, aliased to watchlist names) ───────────────

export async function getTickers(): Promise<Record<string, Ticker>> {
  const { p, v } = eng();
  // FAIL-CLOSED: cache qua han TTL*2 thi coi nhu khong co gia, khong tra gia ket 118.
  // Board bi ban (-1003) thi throw de caller tu choi mo/dong, khong dung gia cu.
  if (Date.now() - v.tickersAt < TICKERS_TTL && Object.keys(v.tickers).length > 0) return v.tickers;
  if (Date.now() - v.tickersAt > TICKERS_TTL * 2) v.tickers = {}; // xoa cache ket, bat buoc fetch moi hoac fail
  const board = await fetchBoard24h();
  const map: Record<string, Ticker> = {};
  const want = new Set<string>([...p.pairs, ...(p.cfg.broadcast ? UNIVERSE : [])]);
  for (const name of want) {
    const perp = aliasFuturesSymbol(name) ?? (/^[A-Z0-9]{5,20}$/.test(name) ? name : null);
    if (!perp) continue;
    const row = board.get(perp);
    if (row) {
      map[name] = { symbol: name, price: row.price, changePct: row.changePct, high: row.high, low: row.low, quoteVolume: row.quoteVolume };
      map[perp] = map[name]; // alias both ways — scan rows may carry either
    }
  }
  v.tickers = map;
  v.tickersAt = Date.now();
  return map;
}


// ─── MARK PRICE — use the fresh mark feed, never a cached board/candle price.
function assertTpValid(entry: number, tpPct: number): void {
  if (!(tpPct > 0) || Math.abs(entry * (1 + tpPct / 100) - entry) < 1e-9) throw new Error(`TP invalid: tpPct=${tpPct} entry=${entry} -> TP==entry, refuse to open`);
}

export async function markPriceOf(symbol: string): Promise<number> {
  const startedAt = Date.now();
  const price = await getMarkPrice(aliasFuturesSymbol(symbol) ?? symbol);
  const elapsedMs = Date.now() - startedAt;
  if (price <= 0) {
    console.warn(`[engine] fresh mark unavailable for ${symbol}; candidate skipped after ${elapsedMs}ms`);
  } else if (elapsedMs >= 1000) {
    console.warn(`[engine] fresh mark lookup slow for ${symbol}: ${elapsedMs}ms`);
  }
  return price;
}

// EXIT PRICE — lastPrice (Binance Futures market fill).
// FIX entry-exit lastPrice 08/12: Entry = lastPriceOf. Exit = lastPriceOf.
// Trigger (TP/SL/liq) is checked on mark, fill is at lastPrice at close moment.
// Fallback to last closed candle close only if ticker fails.
// triggerLast: last price da chup tai tick lam dieu kien thoa (WS/ticker cache) —
// chi la FALLBACK; uu tien fetch fresh don-symbol (exitfresh) tai giay dong.
export async function lastPriceOf(symbol: string): Promise<number> {
  const tickers = await getTickers();
  const alias = (() => { try { return aliasFuturesSymbol(symbol); } catch { return undefined; } })();
  const candidates = [symbol, alias, symbol.replace(/^(1000|10000|100000)/, ""), symbol.toUpperCase()].filter(Boolean) as string[];
  for (const c of candidates) {
    const tk = (tickers as any)[c];
    if (tk && tk.price > 0) return tk.price;
  }
  console.warn(`[engine] lastPriceOf: no ticker for ${symbol} candidates=${candidates.join(",")}`);
  return 0;
}

export async function exitPriceOf(symbol: string, interval: string, triggerLast?: number): Promise<number> {
  // exitfresh: fill theo last THAT tai giay dong — fetch don-symbol bypass cache board 30s;
  // triggerLast / board cache chi con la fallback khi fetch fresh loi.
  try {
    const fresh = await getLastPrice(aliasFuturesSymbol(symbol) ?? symbol);
    if (fresh > 0) return fresh;
  } catch {}
  if (triggerLast && triggerLast > 0) return triggerLast;
  try {
    const last = await lastPriceOf(symbol);
    if (last > 0) return last;
  } catch {}
  return closePriceOf(symbol, interval); // fallback hiem when ticker fail
}

export async function closePriceOf(symbol: string, interval: string): Promise<number> {
  try {
    const kl = await fetchKlinesDirect(symbol, interval, 3);
    if (kl.length === 0) return 0;
    let tfMin = 15;
    if (interval === "1m") tfMin = 1;
    if (interval === "5m") tfMin = 5;
    if (interval === "15m") tfMin = 15;
    if (interval === "30m") tfMin = 30;
    if (interval === "1h") tfMin = 60;
    if (interval === "4h") tfMin = 240;
    if (interval === "1d") tfMin = 1440;
    if (interval === "1w") tfMin = 10080;
    const last = kl.at(-1);
    if (!last) return 0;
    const lastIsClosed = last.t + tfMin * 60000 <= Date.now();
    const closed = lastIsClosed ? last : kl.at(-2);
    if (!closed) return last.c;
    return closed.c;
  } catch {
    return 0;
  }
}
