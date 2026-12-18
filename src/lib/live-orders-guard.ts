// ─── live-orders-guard — process-wide kill switch for real venue orders ───────
// Every signed request that can change exchange state (POST/DELETE: orders,
// leverage, margin, cancels) passes through assertLiveOrders(). It is refused
// unless the environment explicitly sets LIVE_ORDERS=1, so DRY-RUN no longer
// rests only on engine.json live.on — one UI click cannot reach the venue while
// the env switch is off. Read-only GETs (balance, positions, keys test) are
// always allowed.
//
// Note: BINANCE_DISABLED only empties the market-data host list
// (klines-direct.ts); it never blocked orders. This guard is the order switch.

export function liveOrdersAllowed(): boolean {
  return process.env.LIVE_ORDERS === "1";
}

export function assertLiveOrders(method: string, where: string): void {
  if (method.toUpperCase() === "GET") return;
  if (liveOrdersAllowed()) return;
  throw new Error(`LIVE_ORDERS kill switch: ${method} ${where} blocked (set LIVE_ORDERS=1 to allow real orders)`);
}
