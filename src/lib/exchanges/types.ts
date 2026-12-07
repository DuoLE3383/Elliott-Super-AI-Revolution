// ─── exchanges/types — hop dong chung cho moi san (venue adapter) ────────────
// Muc tieu 0.7.x: moi san (Binance hien tai + Bybit/OKX/MEXC moi) chay duoc
// CUNG mot lo ham: read balance, set leverage, dat MARKET order, quy doi qty.
// Engine chi biet VenueId — adapter lo phan rieng (ky lệnh, map symbol, lot).
//
// GIAI DOAN 1 (dry-run foundation): cac adapter NAY CHUA duoc engine goi —
// chung la nen tang de giai doan 2 wire vao engine. LIVE van chi qua
// binance-live cho toi khi tung san duoc test dry-run + bat co rieng.

export type VenueId = "bybit" | "okx" | "mexc";

export interface VenueSymbolFilter {
  stepSize: number; // buoc qty toi thieu (lot)
  tickSize: number; // buoc gia
  minNotional: number; // USDT
  /** OKX: gia tri 1 contract (ctVal) — qty(co tin) = qty co so / ctVal. 1 voi cac san khac. */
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

/** Moi san hien thuc bo interface nay — cung ten ham voi cac phan cua
 *  binance-live de giai doan wire vao engine la thay tham so, khong doi logic. */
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
