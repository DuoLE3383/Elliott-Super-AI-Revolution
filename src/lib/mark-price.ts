import { fetchBinance } from "@/lib/bfetch";
import { fetchBybitBoard, fetchBybitMarkPrice } from "./market-fallback";
// mark-price -  Futures mark price, Bybit linear fallback
//  fapi premiumIndex first, Bybit linear ticker markPrice fallback.
// NEVER return stale cache as live: if fresh (<TTL) return it, else refetch.
// If both  +  fail, return 0 / omit, do NOT return old entry.
// Fixes BLESS freeze: mark stuck at entry 0.01489 for 10.12h because stale was returned.

const API_URL = "https://fapi.binance.com/fapi/v1/premiumIndex";
const TTL = 3000;
const DIRECT_TIMEOUT_MS = 2000;
const BYBIT_TIMEOUT_MS = 2500;

interface MarkPriceCache {
  prices: Map<string, { price: number; ts: number }>;
  lastFetch: number;
  fetching: boolean;
}

const cache: MarkPriceCache = {
  prices: new Map(),
  lastFetch: 0,
  fetching: false,
};

async function fetchAll() {
  if (cache.fetching) return;
  cache.fetching = true;
  try {
    const res = await fetchBinance(API_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as Array<{ symbol: string; markPrice: string }>;
    const now = Date.now();
    for (const item of data) {
      cache.prices.set(item.symbol, { price: Number(item.markPrice), ts: now });
    }
    cache.lastFetch = now;
    return;
  } catch (e) {
    console.error("[mark-price] fetch failed, trying Bybit board:", e);
  } finally {
    cache.fetching = false;
  }
  try {
    const board = await fetchBybitBoard();
    if (board) {
      const now = Date.now();
      for (const [sym, row] of board) {
        if (row.markPrice && row.markPrice > 0) cache.prices.set(sym, { price: row.markPrice, ts: now });
      }
      cache.lastFetch = now;
    }
  } catch { /* ignore */ }
}

export async function getMarkPrice(symbol: string): Promise<number> {
  const now = Date.now();
  const entry = cache.prices.get(symbol);
  if (entry && now - entry.ts < TTL && entry.price > 0) return entry.price;
  try {
    const res = await fetchBinance(`${API_URL}?symbol=${symbol}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(DIRECT_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = (await res.json()) as { markPrice: string };
      const price = Number(data.markPrice);
      if (price > 0) {
        cache.prices.set(symbol, { price, ts: now });
        return price;
      }
    }
  } catch { /* ignore, try Bybit */ }
  const bybit = await fetchBybitMarkPrice(symbol, AbortSignal.timeout(BYBIT_TIMEOUT_MS));
  if (bybit && bybit > 0) {
    cache.prices.set(symbol, { price: bybit, ts: Date.now() });
    return bybit;
  }
  return 0;
}

// exitfresh — last price (gia khop lenh that), don symbol, KHONG cache: dung tai
// giay dong lenh de fill khong tre theo board cache 30s. Fail -> 0, caller tu fallback.
const LAST_URL = "https://fapi.binance.com/fapi/v1/ticker/price";
export async function getLastPrice(symbol: string): Promise<number> {
  try {
    const res = await fetchBinance(`${LAST_URL}?symbol=${symbol}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(DIRECT_TIMEOUT_MS),
    });
    if (res.ok) {
      const price = Number(((await res.json()) as { price: string }).price);
      if (price > 0) return price;
    }
  } catch { /* ignore */ }
  return 0;
}

export async function getMarkPrices(symbols: string[]): Promise<Map<string, number>> {
  const now = Date.now();
  if (now - cache.lastFetch > TTL) {
    await fetchAll();
  }
  const out = new Map<string, number>();
  for (const s of symbols) {
    const entry = cache.prices.get(s);
    if (entry && now - entry.ts < TTL && entry.price > 0) out.set(s, entry.price);
  }
  return out;
}
