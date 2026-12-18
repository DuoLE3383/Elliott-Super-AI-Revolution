// ─── exchanges/okx — USDT SWAP (v5) ────────────────────────────────────────
// Signing: base64(HMAC_SHA256(secret, timestamp + method + requestPath[+query] + body)).
// Headers: OK-ACCESS-KEY / OK-ACCESS-SIGN / OK-ACCESS-TIMESTAMP (ISO) / OK-ACCESS-PASSPHRASE.
// Symbol map: BTCUSDT → BTC-USDT-SWAP. base qty (coin) → sz contracts = qty / ctVal.
// Net mode (no posSide): LONG = buy, SHORT = sell, close = opposite side + reduceOnly true.

import { createHmac } from "crypto";
import { assertLiveOrders } from "../live-orders-guard";
import type { VenueAdapter, VenueBalance, VenueKeys, VenueOrderResult, VenueStatus, VenueSymbolFilter, VenueTestResult } from "./types";
import { persistVenueTest, venueKeys, venueStatusOf, clearVenueKeys, saveVenueKeys } from "./keys";

const HOST = (): string => {
  const raw = (process.env.OKX_TRADE_HOST ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(raw) ? raw : "https://www.okx.com";
};

/** BTCUSDT → BTC-USDT-SWAP. Returns null unless the symbol ends with USDT. */
export function okxInstId(symbol: string): string | null {
  if (!symbol.endsWith("USDT")) return null;
  return `${symbol.slice(0, -4)}-USDT-SWAP`;
}

async function req(method: "GET" | "POST", path: string, query: Record<string, string> = {}, body: Record<string, unknown> = {}, timeoutMs = 12_000): Promise<{ ok: boolean; status: number; body: unknown }> {
  assertLiveOrders(method, `okx ${path}`);
  const eff = venueKeys("okx");
  if (!eff) throw new Error("no-key");
  if (!eff.passphrase) throw new Error("no-passphrase");
  const qs = new URLSearchParams(query).toString();
  const requestPath = qs && method === "GET" ? `${path}?${qs}` : path;
  const bodyStr = method === "POST" ? JSON.stringify(body) : "";
  const ts = new Date().toISOString();
  const sign = createHmac("sha256", eff.secret).update(ts + method + requestPath + bodyStr).digest("base64");
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${HOST()}${requestPath}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "OK-ACCESS-KEY": eff.key,
        "OK-ACCESS-SIGN": sign,
        "OK-ACCESS-TIMESTAMP": ts,
        "OK-ACCESS-PASSPHRASE": eff.passphrase,
      },
      body: bodyStr || undefined,
      signal: ctl.signal,
    });
    const j: unknown = await res.json().catch(() => null);
    const b = j as { code?: string } | null;
    if (b && b.code !== undefined && b.code !== "0") return { ok: false, status: res.status, body: j };
    return { ok: res.ok && !!j, status: res.status, body: j };
  } finally {
    clearTimeout(t);
  }
}

interface Filter {
  stepSize: number;
  tickSize: number;
  minNotional: number;
  contractValue: number;
}
let instCache: { at: number; map: Map<string, Filter> } | null = null;
const INST_TTL = 12 * 60 * 60_000;

export const okxAdapter: VenueAdapter = {
  id: "okx",
  label: "OKX USDT SWAP",
  keys(): VenueKeys | null {
    return venueKeys("okx");
  },
  status(): VenueStatus {
    return venueStatusOf("okx", "OKX USDT SWAP");
  },
  saveKeys(apiKey: string, apiSecret: string, passphrase?: string): { ok: boolean; error?: string } {
    return saveVenueKeys("okx", apiKey, apiSecret, passphrase);
  },
  clearKeys(): void {
    clearVenueKeys("okx");
  },
  async testKeys(): Promise<VenueTestResult> {
    const at = new Date().toISOString();
    if (!venueKeys("okx")) return { ok: false, note: "No OKX API key configured.", at };
    try {
      const r = await req("GET", "/api/v5/account/balance", { ccy: "USDT" });
      const det = (r.body as { data?: Array<{ details?: Array<{ eq?: string }> }> } | null)?.data?.[0]?.details ?? [];
      const bal = Number(det[0]?.eq ?? NaN);
      const out: VenueTestResult = r.ok && Number.isFinite(bal)
        ? { ok: true, note: "Connection successful — OKX account readable.", balance: bal, at }
        : { ok: false, note: `OKX rejected: HTTP ${r.status}`, at };
      persistVenueTest("okx", out);
      return out;
    } catch (e) {
      const out: VenueTestResult = { ok: false, note: `Connection failed: ${e instanceof Error ? e.message : "unknown"}`, at };
      persistVenueTest("okx", out);
      return out;
    }
  },
  async symbolFilter(symbol: string): Promise<VenueSymbolFilter | null> {
    const instId = okxInstId(symbol);
    if (!instId) return null;
    const now = Date.now();
    if (!instCache || now - instCache.at > INST_TTL) {
      try {
        const r = await req("GET", "/api/v5/account/instruments", { instType: "SWAP" });
        const rows = (r.body as { data?: Array<Record<string, unknown>> } | null)?.data ?? [];
        const map = new Map<string, Filter>();
        for (const s of rows) {
          map.set(String(s.instId), {
            stepSize: Number(s.lotSz ?? 0.001),
            tickSize: Number(s.tickSz ?? 0.0001),
            minNotional: 5,
            contractValue: Number(s.ctVal ?? 1) || 1,
          });
        }
        instCache = { at: now, map };
      } catch {
        return instCache?.map.get(instId) ?? null;
      }
    }
    return instCache.map.get(instId) ?? null;
  },
  roundQty(qty: number, step: number): number {
    if (step <= 0) return qty;
    const q = Math.floor(qty / step) * step;
    return Number(q.toPrecision(12));
  },
  async setLeverage(symbol: string, leverage: number): Promise<void> {
    try {
      const instId = okxInstId(symbol);
      if (!instId) return;
      await req("POST", "/api/v5/account/set-leverage", {}, { instId, lever: String(Math.max(1, Math.min(125, Math.round(leverage)))), mgnMode: "cross" });
    } catch {
      /* ignore */
    }
  },
  async marketOrder(symbol: string, side: "BUY" | "SELL", qty: number, opts?: { reduceOnly?: boolean }): Promise<VenueOrderResult> {
    try {
      const instId = okxInstId(symbol);
      if (!instId) return { ok: false, note: `symbol ${symbol} does not map to an OKX SWAP instrument` };
      const f = await this.symbolFilter(symbol);
      const ctVal = f?.contractValue ?? 1;
      const lotSz = f?.stepSize ?? 1;
      const sz = Math.max(lotSz, Math.floor(qty / ctVal / lotSz) * lotSz);
      const body: Record<string, unknown> = {
        instId,
        tdMode: "cross",
        side: side === "BUY" ? "buy" : "sell",
        ordType: "market",
        sz: String(sz),
      };
      if (opts?.reduceOnly) body.reduceOnly = true;
      const r = await req("POST", "/api/v5/trade/order", {}, body);
      const b = r.body as { data?: Array<{ ordId?: string; sCode?: string; sMsg?: string }> } | null;
      const ordId = b?.data?.[0]?.ordId;
      if (!r.ok || !ordId) return { ok: false, note: b?.data?.[0]?.sMsg ?? `HTTP ${r.status}` };
      // read fill: GET /api/v5/trade/order
      let avg = 0;
      let exec = 0;
      for (let i = 0; i < 3 && !avg; i++) {
        await new Promise((res) => setTimeout(res, 250));
        const g = await req("GET", "/api/v5/trade/order", { instId, ordId });
        const o = (g.body as { data?: Array<{ avgPx?: string; accFillSz?: string }> } | null)?.data?.[0];
        if (o?.avgPx && Number(o.avgPx) > 0) {
          avg = Number(o.avgPx);
          exec = Number(o.accFillSz ?? 0) * ctVal;
        }
      }
      return { ok: true, orderId: ordId, avgPrice: avg > 0 ? avg : undefined, executedQty: exec > 0 ? exec : undefined };
    } catch (e) {
      return { ok: false, note: e instanceof Error ? e.message : "error" };
    }
  },
  async balance(): Promise<VenueBalance> {
    try {
      const r = await req("GET", "/api/v5/account/balance", { ccy: "USDT" });
      if (!r.ok) return { ok: false, balance: null, note: `HTTP ${r.status}` };
      const det = (r.body as { data?: Array<{ details?: Array<{ eq?: string }> }> } | null)?.data?.[0]?.details ?? [];
      const bal = Number(det[0]?.eq ?? NaN);
      return Number.isFinite(bal) ? { ok: true, balance: bal } : { ok: false, balance: null, note: "no USDT eq" };
    } catch (e) {
      return { ok: false, balance: null, note: e instanceof Error ? e.message : "error" };
    }
  },
};
