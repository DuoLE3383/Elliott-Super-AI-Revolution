// ─── exchanges/types — shared contract for every venue (adapter layer) ─────
// Goal 0.7.x: every venue (Binance today + Bybit/OKX/MEXC next) runs the SAME
// set of functions: read balance, set leverage, place MARKET order, normalize
// qty. The engine only knows VenueId — the adapter hides venue specifics
// (order signing, symbol mapping, lot rules).
//
// PHASE 1 (dry-run foundation): these adapters are NOT called by the engine
// yet — they are the foundation for wiring in phase 2. LIVE still goes through
// binance-live until each venue passes dry-run testing behind its own flag.

export type VenueId = "bybit" | "okx" | "mexc";

export interface VenueSymbolFilter {
  stepSize: number; // minimum qty step (lot)
  tickSize: number; // price step
  minNotional: number; // USDT
  /** OKX: value of 1 contract (ctVal) — base qty = contracts * ctVal. 1 elsewhere. */
  contractValue?: number;
}

export interface VenueOrderResult {
  ok: boolean;
  orderId?: string;
  avgPrice?: number;
  executedQty?: number;
  note?: string;
}

export interface VenueBalance {
  ok: boolean;
  balance: number | null; // USDT
  note?: string;
}

export interface VenueKeys {
  key: string;
  secret: string;
  passphrase?: string; // OKX only
  source: "store" | "env";
}

export interface VenueTestResult {
  ok: boolean;
  note: string;
  balance?: number | null;
  at: string;
}

export interface VenueStatus {
  id: VenueId;
  label: string;
  configured: boolean;
  source: "store" | "env" | null;
  apiKeyMasked: string | null;
  updatedAt: string | null;
  lastTest: { at: string; ok: boolean; note: string } | null;
}

/** Every venue implements this interface — same function names as the
 *  binance-live parts so phase-2 wiring is a parameter swap, no logic change. */
export interface VenueAdapter {
  id: VenueId;
  label: string;
  keys(): VenueKeys | null;
  status(): VenueStatus;
  saveKeys(apiKey: string, apiSecret: string, passphrase?: string): { ok: boolean; error?: string };
  clearKeys(): void;
  testKeys(): Promise<VenueTestResult>;
  symbolFilter(symbol: string): Promise<VenueSymbolFilter | null>;
  roundQty(qty: number, step: number): number;
  setLeverage(symbol: string, leverage: number): Promise<void>;
  marketOrder(symbol: string, side: "BUY" | "SELL", qty: number, opts?: { reduceOnly?: boolean }): Promise<VenueOrderResult>;
  balance(): Promise<VenueBalance>;
}

export const numOrNull = (x: unknown): number | null => (x == null || x === "" ? null : Number(x));
