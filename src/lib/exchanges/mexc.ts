// ─── exchanges/mexc — USDT futures (contract API v1) ────────────────────────
// Signing: HMAC_SHA256(secret, apiKey + reqTime + paramString) hex.
//   GET  → paramString = path + "?" + query sorted by key (includes timestamp).
//   POST → paramString = path + JSON body (includes timestamp); fetch body = the part after path.
// Headers: ApiKey / Request-Time / Signature.
// Symbol map: BTCUSDT → BTC_USDT. qty (coin) → vol contracts = qty / contractSize.
// Side enum: 1=OpenLong 2=CloseShort 3=OpenShort 4=CloseLong. Type 5 = market.
// NOTE (phase 3): signing must be verified with real keys before enabling LIVE.

import { createHmac } from "crypto";
import { assertLiveOrders } from "../live-orders-guard";
import type { VenueAdapter, VenueBalance, VenueKeys, VenueOrderResult, VenueStatus, VenueSymbolFilter, VenueTestResult } from "./types";
import { persistVenueTest, venueKeys, venueStatusOf, clearVenueKeys, saveVenueKeys } from "./keys";

const HOST = (): string => {
  const raw = (process.env.MEXC_TRADE_HOST ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(raw) ? raw : "https://contract.mexc.com";
};

/** BTCUSDT → BTC_USDT. Returns null unless the symbol ends with USDT. */
export function mexcSymbol(symbol: string): string | null {
  if (!symbol.endsWith("USDT")) return null;
  return `${symbol.slice(0, -4)}_USDT`;
}

async function req(method: "GET" | "POST", path: string, query: Record<string, string> = {}, body: Record<string, unknown> = {}, timeoutMs = 12_000): Promise<{ ok: boolean; status: number; body: unknown }> {
  assertLiveOrders(method, `mexc ${path}`);
  const eff = venueKeys("mexc");
  if (!eff) throw new Error("no-key");
  const reqTime = String(Date.now());
  let paramString = "";
  let url = `${HOST()}${path}`;
  let fetchBody: string | undefined;
  if (method === "GET") {
    const sorted = new URLSearchParams({ ...query, timestamp: reqTime });
    const qs = [...sorted.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
    paramString = `${path}?${qs}`;
    url += `?${qs}`;
  } else {
    const json = JSON.stringify({ ...body, timestamp: reqTime });
    paramString = `${path}${json}`;
    fetchBody = json;
  }
  const sign = createHmac("sha256", eff.secret).update(eff.key + reqTime + paramString).digest("hex");
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        ApiKey: eff.key,
        "Request-Time": reqTime,
        Signature: sign,
      },
      body: fetchBody,
      signal: ctl.signal,
    });
    const j: unknown = await res.json().catch(() => null);
    const b = j as { code?: number } | null;
    if (b && typeof b.code === "number" && b.code !== 0) return { ok: false, status: res.status, body: j };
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

/** Public endpoint — no keys required. size = value of 1 contract, priceUnit = tick. */
async function mexcFilter(symbol: string): Promise<VenueSymbolFilter | null> {
  const sym = mexcSymbol(symbol);
  if (!sym) return null;
  const now = Date.now();
  if (!instCache || now - instCache.at > INST_TTL) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 12_000);
      try {
        const res = await fetch(`${HOST()}/api/v1/contract/detail`, { signal: ctl.signal });
        const j = (await res.json().catch(() => null)) as { data?: Array<Record<string, unknown>> } | null;
        const rows = j?.data ?? [];
        const map = new Map<string, Filter>();
        for (const s of rows) {
          map.set(String(s.symbol), {
            stepSize: 1,
            tickSize: Number(s.priceUnit ?? 0.0001),
            minNotional: 5,
            contractValue: Number(s.size ?? 1) || 1,
          });
        }
        instCache = { at: now, map };
      } finally {
        clearTimeout(t);
      }
    } catch {
      return instCache?.map.get(sym) ?? null;
    }
  }
  return instCache.map.get(sym) ?? null;
}

export const mexcAdapter: VenueAdapter = {
  id: "mexc",
  label: "MEXC USDT Futures",
  keys(): VenueKeys | null {
    return venueKeys("mexc");
  },
  status(): VenueStatus {
    return venueStatusOf("mexc", "MEXC USDT Futures");
  },
  saveKeys(apiKey: string, apiSecret: string): { ok: boolean; error?: string } {
    return saveVenueKeys("mexc", apiKey, apiSecret);
  },
  clearKeys(): void {
    clearVenueKeys("mexc");
  },
  async testKeys(): Promise<VenueTestResult> {
    const at = new Date().toISOString();
    if (!venueKeys("mexc")) return { ok: false, note: "No MEXC API key configured.", at };
    try {
      const r = await req("GET", "/api/v1/private/account/assets");
      const rows = (r.body as { data?: Array<Record<string, unknown>> } | null)?.data ?? [];
      const usdt = rows.find((x) => String(x.currency) === "USDT");
      const bal = Number(usdt?.equity ?? usdt?.balance ?? NaN);
      const out: VenueTestResult = r.ok && Number.isFinite(bal)
        ? { ok: true, note: "Connection successful — MEXC futures account readable.", balance: bal, at }
        : { ok: false, note: `MEXC rejected: HTTP ${r.status}`, at };
      persistVenueTest("mexc", out);
      return out;
    } catch (e) {
      const out: VenueTestResult = { ok: false, note: `Connection failed: ${e instanceof Error ? e.message : "unknown"}`, at };
      persistVenueTest("mexc", out);
      return out;
    }
  },
  async symbolFilter(symbol: string): Promise<VenueSymbolFilter | null> {
    return mexcFilter(symbol);
  },
  roundQty(qty: number, step: number): number {
    if (step <= 0) return qty;
    const q = Math.floor(qty / step) * step;
    return Number(q.toPrecision(12));
  },
  async setLeverage(symbol: string, leverage: number): Promise<void> {
    try {
      const sym = mexcSymbol(symbol);
      if (!sym) return;
      await req("POST", "/api/v1/private/position/change_leverage", {}, { symbol: sym, leverage: Math.max(1, Math.min(125, Math.round(leverage))), openType: 2 });
    } catch {
      /* ignore — market order still runs with the current leverage */
    }
  },
  async marketOrder(symbol: string, side: "BUY" | "SELL", qty: number, opts?: { reduceOnly?: boolean }): Promise<VenueOrderResult> {
    try {
      const sym = mexcSymbol(symbol);
      if (!sym) return { ok: false, note: `symbol ${symbol} does not map to MEXC futures` };
      const f = await mexcFilter(symbol);
      const ctVal = f?.contractValue ?? 1;
      // side enum: 1=OpenLong 2=CloseShort 3=OpenShort 4=CloseLong
      const sideCode = opts?.reduceOnly ? (side === "BUY" ? 4 : 2) : side === "BUY" ? 1 : 3;
      const vol = Math.max(1, Math.round(qty / ctVal));
      const r = await req("POST", "/api/v1/private/order/submit", {}, {
        symbol: sym,
        side: sideCode,
        type: 5,
        vol,
        openType: 2,
        leverage: 20,
      });
      const b = r.body as { data?: string; message?: string } | null;
      const orderId = typeof b?.data === "string" ? b.data : undefined;
      if (!r.ok || !orderId) return { ok: false, note: b?.message ?? `HTTP ${r.status}` };
      // read fill: GET /api/v1/private/order/external/{symbol}/{orderId}
      let avg = 0;
      let exec = 0;
      for (let i = 0; i < 3 && !avg; i++) {
        await new Promise((res) => setTimeout(res, 250));
        const g = await req("GET", `/api/v1/private/order/external/${sym}/${orderId}`);
        const o = (g.body as { data?: { dealAvgPrice?: number; dealVol?: number } } | null)?.data;
        if (o?.dealAvgPrice && Number(o.dealAvgPrice) > 0) {
          avg = Number(o.dealAvgPrice);
          exec = Number(o.dealVol ?? 0) * ctVal;
        }
      }
      return { ok: true, orderId, avgPrice: avg > 0 ? avg : undefined, executedQty: exec > 0 ? exec : undefined };
    } catch (e) {
      return { ok: false, note: e instanceof Error ? e.message : "error" };
    }
  },
  async balance(): Promise<VenueBalance> {
    try {
      const r = await req("GET", "/api/v1/private/account/assets");
      if (!r.ok) return { ok: false, balance: null, note: `HTTP ${r.status}` };
      const rows = (r.body as { data?: Array<Record<string, unknown>> } | null)?.data ?? [];
      const usdt = rows.find((x) => String(x.currency) === "USDT");
      const bal = Number(usdt?.equity ?? usdt?.balance ?? NaN);
      return Number.isFinite(bal) ? { ok: true, balance: bal } : { ok: false, balance: null, note: "no USDT row" };
    } catch (e) {
      return { ok: false, balance: null, note: e instanceof Error ? e.message : "error" };
    }
  },
};
