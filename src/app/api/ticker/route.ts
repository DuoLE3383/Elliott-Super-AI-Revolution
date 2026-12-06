import { NextRequest, NextResponse } from "next/server";
import type { Ticker } from "@/lib/types";
import { aliasFuturesSymbol } from "@/lib/types";
import { fetchBoard24h, type TickerRow } from "@/lib/klines-direct";

/**
 * Binance USDT-M Futures 24hr ticker for a symbol list — powers the live price
 * strip and the watchlist. `?symbols=BTCUSDT,ETHUSDT` (validated, capped 500).
 * The futures `/fapi/v1/ticker/24hr` endpoint IGNORES the `symbols` array
 * param and always answers with the whole board, so we fetch the board once
 * (in-process 4s cache) and filter to the requested symbols here.
 * Board fetch goes through fetchBoard24h — binance hosts with failover AND a
 * Bybit linear board fallback, so an fapi outage/ban no longer blanks every
 * Mark price on /auto (STALE) and /desk.
 */

let boardCache: { at: number; map: Map<string, TickerRow> } | null = null;
async function board(): Promise<Map<string, TickerRow>> {
  if (boardCache && Date.now() - boardCache.at < 4000) return boardCache.map;
  const map = await fetchBoard24h();
  boardCache = { at: Date.now(), map };
  return map;
}

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("symbols") ?? "";
  const symbols = Array.from(
    new Set(
      raw
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z0-9]{5,20}$/.test(s))
        // legacy spot names resolve to their perp listing (PEPEUSDT→1000PEPEUSDT);
        // pairs with no perp (DAIUSDT, TONUSDT) are dropped silently here —
        // the watchlist polls every 5s and must not break on one stale entry
        .flatMap((s) => {
          const alias = aliasFuturesSymbol(s);
          return alias == null ? [] : [alias];
        }),
    ),
  ).slice(0, 500);

  if (symbols.length === 0) {
    return NextResponse.json({ error: "no valid symbols" }, { status: 400 });
  }

  let lastErr: string | null = null;
  try {
    const byS = await board();
    // board fetched fine but none of the requested pairs trade on futures →
    // same 400 "invalid symbol" semantics the custom-pair form relies on
    if (!symbols.some((s) => byS.has(s))) {
      return NextResponse.json({ error: "invalid symbol" }, { status: 400 });
    }
    // keep the caller's order, silently drop pairs not on the perp board
    const tickers: Ticker[] = symbols.flatMap((s) => {
      const r = byS.get(s);
      return r
        ? [
            {
              symbol: r.symbol,
              price: Number(r.price) || 0,
              changePct: Number(r.changePct) || 0,
              high: Number(r.high) || 0,
              low: Number(r.low) || 0,
              quoteVolume: Number(r.quoteVolume) || 0,
            },
          ]
        : [];
    });
    return NextResponse.json(
      { tickers, serverTime: Date.now() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    lastErr = e instanceof Error ? e.message : "fetch failed";
  }
  return NextResponse.json({ error: "binance_unreachable", detail: lastErr }, { status: 502 });
}
