// ─── venue-live — venue router for the LIVE mirror (phase 2 wiring) ───────────
// The engine decides on paper (books); this layer executes the mirror on the
// configured venue. "binance" delegates 1:1 to binance-live (unchanged path);
// bybit/okx/mexc go through the exchange adapters (src/lib/exchanges). Every
// real fill is recorded in LiveBook with its venue so closes route back to the
// same venue. Dry-run ALWAYS runs — live errors are only logged, they never
// kill the paper cycle.

import { db } from "./db";
import { fetchKlinesDirect } from "./klines-direct";
import { fmtPrice } from "./i18n";
import { liveBalance, liveClose, liveOpen } from "./binance-live";
import { getVenue, isVenueId, type VenueId } from "./exchanges";
import { hardLev, hardStake } from "./hard-limits";

export type LiveVenue = "binance" | VenueId;

/** Accept a raw venue string from the API/UI; null when unknown. */
export function resolveVenue(x: unknown): LiveVenue | null {
  if (x === "binance") return "binance";
  if (isVenueId(x)) return x;
  return null;
}

export interface VenueMirrorResult {
  ok: boolean;
  note: string;
  liveId?: string;
}

/** Mirror one paper OPEN on the venue — MARKET order + LiveBook row.
 *  notional = balance × stakePct% × leverage; Bybit takes base-coin qty
 *  (floored by the lot step); OKX/MEXC adapters convert base qty → contracts
 *  internally, so the raw coin qty is passed through. */
export async function venueOpen(venue: LiveVenue, symbol: string, side: "LONG" | "SHORT", dryRunTradeId: string, leverage: number, stakePct: number, note?: string): Promise<VenueMirrorResult> {
  // HARD-LIMITS — every venue order is capped at HARD_MAX_LEV and HARD_MAX_STAKE_PCT
  // of capital, whatever the caller (engine / force-open route / books) passes in.
  leverage = hardLev(leverage);
  stakePct = hardStake(stakePct);
  if (!(stakePct > 0)) return { ok: false, note: "live open skipped: stake 0% after hard limits" };
  if (venue === "binance") return liveOpen(symbol, side, dryRunTradeId, leverage, stakePct, note);
  try {
    const ad = getVenue(venue);
    const bal = await ad.balance();
    if (!bal.ok || !bal.balance || bal.balance <= 0) {
      return { ok: false, note: `live open skipped: ${bal.note ?? "could not read balance"}` };
    }
    const kl = await fetchKlinesDirect(symbol, "1m", 2);
    const price = kl.length ? kl[kl.length - 1].c : 0;
    if (!(price > 0)) return { ok: false, note: "live open skipped: could not read price" };
    const notional = bal.balance * (stakePct / 100) * leverage;
    let qty = notional / price;
    if (venue === "bybit") {
      const f = await ad.symbolFilter(symbol);
      if (!f) return { ok: false, note: "live open skipped: symbol not on Bybit linear" };
      qty = ad.roundQty(qty, f.stepSize);
      if (qty <= 0 || qty * price < Math.max(f.minNotional, 5)) {
        return { ok: false, note: `live open skipped: notional ${notional.toFixed(2)} USDT < min ${Math.max(f.minNotional, 5)} USDT` };
      }
    } else if (qty <= 0 || qty * price < 5) {
      return { ok: false, note: `live open skipped: notional ${notional.toFixed(2)} USDT < min 5 USDT` };
    }
    await ad.setLeverage(symbol, leverage);
    const ord = await ad.marketOrder(symbol, side === "LONG" ? "BUY" : "SELL", qty);
    if (!ord.ok) return { ok: false, note: `live open error: ${ord.note ?? "?"}` };
    const fill = ord.avgPrice ?? price;
    const row = await db.liveBook.create({
      data: {
        symbol,
        side,
        entryPrice: fill,
        status: "open",
        qty: ord.executedQty ?? qty,
        notional: (ord.executedQty ?? qty) * fill,
        leverage,
        binanceOrderId: ord.orderId, // VENUE-ROULE — generic order-id slot, any venue
        dryRunTradeId,
        balanceBefore: bal.balance,
        note: note ?? null,
        venue,
      },
    });
    console.log(`[live:${venue}] OPEN ${side} ${symbol} qty ${(ord.executedQty ?? qty).toPrecision(6)} @ ${fmtPrice(fill)} orderId ${ord.orderId ?? "?"} balance ${bal.balance}`);
    return { ok: true, note: "opened", liveId: row.id };
  } catch (e) {
    return { ok: false, note: `live open error: ${e instanceof Error ? e.message : "unknown"}` };
  }
}

/** Mirror one paper CLOSE on the venue — MARKET reduceOnly opposite side.
 *  The open LiveBook row is matched per venue so a position opened on one
 *  venue is only ever closed there. */
export async function venueClose(venue: LiveVenue, symbol: string, side: "LONG" | "SHORT", dryRunTradeId: string, exitKind: string): Promise<VenueMirrorResult> {
  if (venue === "binance") return liveClose(symbol, side, dryRunTradeId, exitKind);
  try {
    const ad = getVenue(venue);
    const open = await db.liveBook.findFirst({ where: { status: "open", symbol, dryRunTradeId, venue }, orderBy: { entryTime: "desc" } });
    if (!open) return { ok: false, note: "live close skipped: no open live row found" };
    const ord = await ad.marketOrder(symbol, side === "LONG" ? "SELL" : "BUY", open.qty, { reduceOnly: true });
    if (!ord.ok) {
      await db.liveBook.update({ where: { id: open.id }, data: { note: `close fail: ${ord.note ?? "?"} (keep open, retry next tick)` } });
      return { ok: false, note: `live close error: ${ord.note ?? "?"}` };
    }
    const fill = ord.avgPrice ?? open.entryPrice;
    const raw = side === "LONG" ? (fill - open.entryPrice) / open.entryPrice : (open.entryPrice - fill) / open.entryPrice;
    const movePct = Math.round(raw * 100 * 100) / 100;
    const roePct = Math.round(movePct * open.leverage * 100) / 100;
    await db.liveBook.update({
      where: { id: open.id },
      data: {
        status: "closed",
        exitPrice: fill,
        exitTime: new Date(),
        exitKind,
        binanceExitOrderId: ord.orderId, // VENUE-ROUE — generic order-id slot, any venue
        movePct,
        roePct,
        note: `closed ${exitKind}`,
      },
    });
    console.log(`[live:${venue}] CLOSE ${side} ${symbol} @ ${fmtPrice(fill)} (${exitKind}) move ${movePct}%`);
    return { ok: true, note: "closed", liveId: open.id };
  } catch (e) {
    return { ok: false, note: `live close error: ${e instanceof Error ? e.message : "unknown"}` };
  }
}

/** Balance of the live capital source for a venue (engine start note / UI). */
export async function venueBalance(venue: LiveVenue): Promise<{ ok: boolean; balance: number | null; note?: string }> {
  if (venue === "binance") {
    const b = await liveBalance();
    return { ok: b.ok, balance: b.balance, note: b.note };
  }
  const b = await getVenue(venue).balance();
  return { ok: b.ok, balance: b.balance, note: b.note };
}
