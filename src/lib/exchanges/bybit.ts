// ─── exchanges/bybit — USDT linear perp (v5) ────────────────────────────────
// v5 signing: HMAC_SHA256(secret, timestamp + apiKey + recvWindow + payload) hex.
//   GET  → payload = query string; POST → payload = raw JSON body.
// Headers: X-BAPI-API-KEY / X-BAPI-TIMESTAMP / X-BAPI-RECV-WINDOW / X-BAPI-SIGN.
// Symbols match Binance (BTCUSDT). One-way mode: LONG = Buy, SHORT = Sell,
// close = opposite side + reduceOnly.

import { createHmac } from "crypto";
import { assertLiveOrders } from "../live-orders-guard";
import type { VenueAdapter, VenueBalance, VenueKeys, VenueOrderResult, VenueStatus, VenueSymbolFilter, VenueTestResult } from "./types";
import { persistVenueTest, venueKeys, venueStatusOf, clearVenueKeys, saveVenueKeys } from "./keys";

const HOST = (): string => {
  const raw = (process.env.BYBIT_TRADE_HOST ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(raw) ? raw : "https://api.bybit.com";
};
const RECV_WINDOW = "10000";

async function req(method: "GET" | "POST", path: string, query: Record<string, string> = {}, body: Record<string, unknown> = {}, timeoutMs = 12_000): Promise<{ ok: boolean; status: number; body: unknown }> {
  assertLiveOrders(method, `bybit ${path}`);
  const eff = venueKeys("bybit");
  if (!eff) throw new Error("no-key");
  const ts = String(Date.now());
  let url = `${HOST()}${path}`;
  let payload = "";
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (method === "GET") {
    const qs = new URLSearchParams(query).toString();
    if (qs) url += `?${qs}`;
    payload = qs;
  } else {
    payload = JSON.stringify(body);
  }
  const sign = createHmac("sha256", eff.secret).update(ts + eff.key + RECV_WINDOW + payload).digest("hex");
  headers["X-BAPI-API-KEY"] = eff.key;
  headers["X-BAPI-TIMESTAMP"] = ts;
  headers["X-BAPI-RECV-WINDOW"] = RECV_WINDOW;
  headers["X-BAPI-SIGN"] = sign;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers, body: method === "POST" ? payload : undefined, signal: ctl.signal });
    const j: unknown = await res.json().catch(() => null);
    const b = j as { retCode?: number; retMsg?: string } | null;
    if (b && typeof b.retCode === "number" && b.retCode !== 0) {
      return { ok: false, status: res.status, body: j };
    }
    return { ok: res.ok && !!j, status: res.status, body: j };
  } finally {
    clearTimeout(t);
  }
}

// ── instruments cache: lotSizeFilter.qtyStep / minOrderQty, priceFilter.tickSize ──
interface Filter {
  stepSize: number;
  tickSize: number;
  minNotional: number;
}
let instCache: { at: number; map: Map<string, Filter> } | null = null;
const INST_TTL = 12 * 60 * 60_000;

export const bybitAdapter: VenueAdapter = {
  id: "bybit",
  label: "Bybit USDT Perp",
  keys(): VenueKeys | null {
    return venueKeys("bybit");
  },
  status(): VenueStatus {
    return venueStatusOf("bybit", "Bybit USDT Perp");
  },
  saveKeys(apiKey: string, apiSecret: string): { ok: boolean; error?: string } {
    return saveVenueKeys("bybit", apiKey, apiSecret);
  },
  clearKeys(): void {
    clearVenueKeys("bybit");
  },
  async testKeys(): Promise<VenueTestResult> {
    const at = new Date().toISOString();
    if (!venueKeys("bybit")) return { ok: false, note: "No Bybit API key configured.", at };
    try {
      const r = await req("GET", "/v5/account/wallet-balance", { accountType: "UNIFIED" });
      const list = (r.body as { result?: { list?: Array<{ totalWalletBalance?: string }> } } | null)?.result?.list ?? [];
      const bal = Number(list[0]?.totalWalletBalance ?? NaN);
      const out: VenueTestResult = r.ok && Number.isFinite(bal)
        ? { ok: true, note: "Connection successful — Bybit UNIFIED account readable.", balance: bal, at }
        : { ok: false, note: `Bybit rejected: HTTP ${r.status}`, at };
      persistVenueTest("bybit", out);
      return out;
    } catch (e) {
      const out: VenueTestResult = { ok: false, note: `Connection failed: ${e instanceof Error ? e.message : "unknown"}`, at };
      persistVenueTest("bybit", out);
      return out;
    }
  },
  async symbolFilter(symbol: string): Promise<VenueSymbolFilter | null> {
    const now = Date.now();
    if (!instCache || now - instCache.at > INST_TTL) {
      try {
        const r = await req("GET", "/v5/market/instruments-info", { category: "linear", limit: "1000" });
        const rows = (r.body as { result?: { list?: Array<Record<string, unknown>> } } | null)?.result?.list ?? [];
        const map = new Map<string, Filter>();
        for (const s of rows) {
          const lot = (s.lotSizeFilter ?? {}) as { qtyStep?: string; minOrderQty?: string };
          const price = (s.priceFilter ?? {}) as { tickSize?: string };
          map.set(String(s.symbol), {
            stepSize: Number(lot.qtyStep ?? 0.001),
            tickSize: Number(price.tickSize ?? 0.0001),
            minNotional: 5,
          });
        }
        instCache = { at: now, map };
      } catch {
        return instCache?.map.get(symbol) ?? null;
      }
    }
    return instCache.map.get(symbol) ?? null;
  },
  roundQty(qty: number, step: number): number {
    if (step <= 0) return qty;
    const q = Math.floor(qty / step) * step;
    return Number(q.toPrecision(12));
  },
  async setLeverage(symbol: string, leverage: number): Promise<void> {
    try {
      const lev = String(Math.max(1, Math.min(125, Math.round(leverage))));
      await req("POST", "/v5/position/set-leverage", {}, { category: "linear", symbol, buyLeverage: lev, sellLeverage: lev });
    } catch {
      /* ignore — market order still runs with the current leverage */
    }
  },
  async marketOrder(symbol: string, side: "BUY" | "SELL", qty: number, opts?: { reduceOnly?: boolean }): Promise<VenueOrderResult> {
    try {
      const body: Record<string, unknown> = {
        category: "linear",
        symbol,
        side: side === "BUY" ? "Buy" : "Sell",
        orderType: "Market",
        qty: String(qty),
      };
      if (opts?.reduceOnly) body.reduceOnly = true;
      const r = await req("POST", "/v5/order/create", {}, body);
      const b = r.body as { result?: { orderId?: string }; retMsg?: string } | null;
      const orderId = b?.result?.orderId;
      if (!r.ok || !orderId) return { ok: false, note: b?.retMsg ?? `HTTP ${r.status}` };
      // read fill: GET /v5/order/realtime
      let avg = 0;
      let exec = 0;
      for (let i = 0; i < 3 && !avg; i++) {
        await new Promise((res) => setTimeout(res, 250));
        const g = await req("GET", "/v5/order/realtime", { category: "linear", symbol, orderId });
        const o = (g.body as { result?: { list?: Array<{ avgPrice?: string; cumExecQty?: string }> } } | null)?.result?.list?.[0];
        if (o?.avgPrice && Number(o.avgPrice) > 0) {
          avg = Number(o.avgPrice);
          exec = Number(o.cumExecQty ?? 0);
        }
      }
      return { ok: true, orderId, avgPrice: avg > 0 ? avg : undefined, executedQty: exec > 0 ? exec : undefined };
    } catch (e) {
      return { ok: false, note: e instanceof Error ? e.message : "error" };
    }
  },
  async balance(): Promise<VenueBalance> {
    try {
      const r = await req("GET", "/v5/account/wallet-balance", { accountType: "UNIFIED" });
      if (!r.ok) return { ok: false, balance: null, note: `HTTP ${r.status}` };
      const list = (r.body as { result?: { list?: Array<{ totalWalletBalance?: string }> } } | null)?.result?.list ?? [];
      const bal = Number(list[0]?.totalWalletBalance ?? NaN);
      return Number.isFinite(bal) ? { ok: true, balance: bal } : { ok: false, balance: null, note: "no UNIFIED wallet" };
    } catch (e) {
      return { ok: false, balance: null, note: e instanceof Error ? e.message : "error" };
    }
  },
};
