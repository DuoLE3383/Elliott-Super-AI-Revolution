import { fetchKlinesWithFallback } from "./klines-fallback";
import { fetchBinance } from "@/lib/bfetch";
import { fetchBybitBoard, fetchBybitKlines, fetchBybitTicker } from "./market-fallback";
// ─── klines-direct — Binance USDT-M Futures klines, server-side ──────────────
// Single source of truth for DIRECT Binance kline fetching on the Node server:
// host failover, legacy spot-name aliasing (PEPEUSDT → 1000PEPEUSDT), and the
// candle mapping. Shared by:
//   • /api/klines            (the browser relay — cache + validation live there)
//   • src/lib/engine.ts      (backend scan/train/broadcast scheduler)
//   • src/workers/xgb-node.worker.ts (backend XGB pool workers)
//   • src/lib/session-broadcast.ts (own copy stays — zero-risk isolation)
// Dependency-free on purpose (only ./types) so esbuild can bundle it into the
// standalone worker without dragging server-only modules (prisma, next) along.

import type { Kline } from "./types";
import { FUTURES_ALIASES, KLINE_LIMIT, thousandVariant } from "./types";

/** Binance USDT-M Futures — market data comes from the perp board, not spot */
const HOSTS = [
  "https://fapi.binance.com",
  "https://fapi1.binance.com",
  "https://fapi2.binance.com",
];

/** Last-resort hosts for KLINES ONLY (03/11 — train button "dead im": the VPS
 * route to fapi*.binance.com got cut/geo-blocked, every combo failed silently).
 * Spot serves the SAME kline row layout (index 9 = taker-buy base volume), so
 * the chart math is unchanged; only 1000-contract pairs are price-scaled
 * differently (percent-based indicators stay valid). They are tried AFTER the
 * futures list — the perp board remains the source of truth when reachable. */
// No SPOT_HOSTS — Vision spot removed. Fallback is Bybit linear via market-fallback.ts, futures-only, same symbol only.

/**
 * Host list for Binance Futures — KLINES_HOSTS env override when the VPS route
 * to *.binance.com is blocked/cut persistently (pm2 logspam "Unexpected end of
 * JSON input" = connection cut mid-body): set it to a comma-separated list of
 * https origins, e.g. a Cloudflare Worker passthrough:
 *   KLINES_HOSTS=https://fapi-proxy.example.workers.dev
 * Empty/invalid → the built-in host failover list. Re-read on every call so a
 * restart-free .env edit (pm2 restart --update-env) is enough.
 */
export function binanceHosts(): string[] {
  if (process.env.BINANCE_DISABLED === "1") return [];
  if (Date.now() < _binanceBanUntil) return [];
  const raw = (process.env.KLINES_HOSTS ?? "").trim();
  if (raw) {
    const list = raw
      .split(",")
      .map((s) => s.trim().replace(/\/+$/, ""))
      .filter((s) => /^https?:\/\/[^/]+/.test(s));
    if (list.length > 0) return list;
  }
  return HOSTS;
}

/**
 * Parse a Binance response body defensively. When the route to Binance is
 * flaky (ISP/datacenter resets), fetch answers 200 with an EMPTY or truncated
 * body — raw res.json() then dies with the cryptic "Unexpected end of JSON
 * input" (seen in pm2 logs 01/11). Fail instead with a message that names the
 * HOST and the real symptom so logs are greppable and actionable.
 */
export async function binanceJson<T>(res: Response, host: string): Promise<T> {
  if (res.status === 418 || res.status === 429) _setBanFromStatus(res.status);
  const text = await res.text();
  if (!text.trim()) throw new Error(`${host}: empty body (connection cut mid-response)`);
  try {
    return JSON.parse(text) as T;
  } catch {
    const head = text.slice(0, 48).replace(/\s+/g, " ");
    throw new Error(`${host}: truncated/non-JSON body (${text.length}B: "${head}")`);
  }
}

export const VALID_INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"] as const;


// Fallback GET free, GIU NGUYEN TEN BTCUSDT, khong doi ten symbol
async function fetchMexCKlines(sym: string, interval: string, lim: number): Promise<Kline[]> {
  const res = await fetch(`https://api.mexc.com/api/v3/klines?symbol=${sym}&interval=${interval}&limit=${Math.min(lim, 1000)}`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`MEXC HTTP ${res.status}`);
  const raw = await res.json() as unknown[];
  return raw.map(mapRow);
}
async function fetchBitgetKlines(sym: string, interval: string, lim: number): Promise<Kline[]> {
  const gran: Record<string, string> = { "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1H", "4h": "4H", "1d": "1D", "1w": "1W" };
  const g = gran[interval] ?? "1H";
  const res = await fetch(`https://api.bitget.com/api/v2/mix/market/candles?symbol=${sym}&productType=USDT-FUTURES&granularity=${g}&limit=${Math.min(lim, 1000)}`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Bitget HTTP ${res.status}`);
  const j: any = await res.json();
  const data = j?.data;
  if (!Array.isArray(data)) throw new Error("Bitget bad data");
  // Bitget tra moi nhat truoc: [ts, open, high, low, close, volume]
  return [...data].reverse().map((k: any) => ({ t: Number(k[0]), o: Number(k[1]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]), v: Number(k[5]), tb: 0 }));
}

const mapRow = (r: unknown): Kline => {
  const row = r as [number, string, string, string, string, string, number, string, number, string];
  return {
    t: row[0],
    o: Number(row[1]),
    h: Number(row[2]),
    l: Number(row[3]),
    c: Number(row[4]),
    v: Number(row[5]),
    // taker buy base volume → whale delta / volume-profile buy/sell split
    tb: Number(row[9]) || 0,
  };
};

/**
 * Fetch klines straight from Binance futures with host failover + aliasing.
 * Throws Error("invalid symbol") for unknown pairs (same semantics the
 * custom-pair form relies on) and Error("binance_unreachable …") otherwise.
 * `revalidate` — pass only inside route handlers (Next data cache); the
 * engine/worker always want fresh candles and omit it.
 */
async function fetchKlinesDirectLegacy(
  symbol: string,
  interval: string,
  limit: number = KLINE_LIMIT,
  opts?: { revalidate?: number; endTime?: number },
): Promise<Kline[]> {
  const sym = symbol.toUpperCase();
  if (!/^[A-Z0-9]{5,20}$/.test(sym)) throw new Error("invalid symbol");
  const lim = Math.min(Math.max(1, Math.floor(limit) || KLINE_LIMIT), 5000);

  // Legacy/spot names (PEPEUSDT, SHIBUSDT…) don't exist on the perp board —
  // transparently retry their USDT-M listing so stale watchlist entries keep
  // flowing instead of 400-ing every poll.
  const candidates = [sym];
  const mapped = FUTURES_ALIASES[sym];
  if (typeof mapped === "string" && !candidates.includes(mapped)) candidates.push(mapped);
  const thousand = thousandVariant(sym);
  if (thousand && !candidates.includes(thousand)) candidates.push(thousand);
  // spot fallback needs the REVERSE direction too: 1000PEPEUSDT (perp) exists
  // on spot as plain PEPEUSDT — otherwise the last-resort board 400-s on it
  if (sym.startsWith("1000")) {
    const bare = sym.slice(4);
    if (!candidates.includes(bare)) candidates.push(bare);
  }

  // Binance futures only — no Vision spot, no OKX. Bybit linear fallback is after this loop, same symbol only.
  const hostList: { url: string; label: string }[] = [
    ...binanceHosts().map((h) => ({ url: "", label: h })),
  ];

  if (Date.now() < boardBanUntil) throw new Error(`board banned until ${new Date(boardBanUntil).toISOString()}`);
  let lastErr: string | null = null;
  let invalidSymbol = false;
  for (const cand of candidates) {
    if (lastErr === "invalid symbol") {
      invalidSymbol = true; // previous candidate 400-ed — remember but try alias
      lastErr = null;
    }
    for (const h of hostList) {
      try {
        const url = `${h.label}${h.url || "/fapi/v1/klines"}?symbol=${cand}&interval=${interval}&limit=${lim}${opts?.endTime ? `&endTime=${opts.endTime}` : ""}`;
        const res = await fetchBinance(url, {
          ...(opts?.revalidate != null ? { next: { revalidate: opts.revalidate } } : {}),
          signal: AbortSignal.timeout(9000),
        });
        // geo-block shapes (03/11): fapi 418-teapot, fapi1-3 302 → www.binance.com/en
        // (follow lands 202 + empty body → the old "empty body" dead end). Name it,
        // then fail over — spot mirrors sit right behind in the list.
        if (res.redirected && !/\/fapi\/|\/api\//.test(res.url)) {
          lastErr = `${h.label}: geo-blocked (redirected to ${res.url})`;
          continue;
        }
        if (!res.ok) {
        // 418 = IP ban - bo qua fapi 10 phut, di thang MEXC/【entity-Bybit¦canonical_name=Bybit】, khong thu lai 3 host
        if (res.status === 418) { boardBanUntil = Date.now() + 10*60*1000; lastErr = "fapi 418 IP banned - skip 10m"; break; }
        try { const j: any = await res.clone().json(); if (String(j?.msg || '').includes('banned') || j?.code === -1003) boardBanUntil = Date.now() + 60000; } catch {}
          lastErr = `HTTP ${res.status}`;
          // Binance answers 400 for an unknown symbol — try the next candidate
          // (alias) before surfacing it
          if (res.status === 400) {
            lastErr = "invalid symbol";
            break;
          }
          continue;
        }
        const raw = await binanceJson<unknown[]>(res, h.label);
                const klines = raw.map(mapRow);
        if (klines.length >= 60) return klines;
        lastErr = `short len=${klines.length} from ${h.label}`;
        continue;
      } catch (e) {
        lastErr = e instanceof Error ? e.message : "fetch failed";
      }
    }
  }
  // Binance futures failed — fallback GET free, SAME symbol BTCUSDT, khong doi ten
  // Thu tu: MEXC (giong het Binance) -> Bybit -> Bitget
  try { const mexc = await fetchMexCKlines(sym, interval, lim); if (mexc.length >= 60) { console.log(`[klines] ${sym} ${interval} fallback MEXC len=${mexc.length}`); return mexc; } } catch (e) { lastErr = e instanceof Error ? e.message : "MEXC fail"; }
  const bb = await fetchBybitKlines(sym, interval, lim);
  if (bb && bb.length > 0) return bb;
  try { const bitget = await fetchBitgetKlines(sym, interval, lim); if (bitget.length >= 60) { console.log(`[klines] ${sym} ${interval} fallback Bitget len=${bitget.length}`); return bitget; } } catch (e) { lastErr = e instanceof Error ? e.message : "Bitget fail"; }
  if (lastErr === "invalid symbol") invalidSymbol = true;
  if (invalidSymbol) throw new Error("invalid symbol");
  throw new Error(`binance_unreachable: ${lastErr ?? "fetch failed"}`);
}

/** Result of a resolved kline fetch — the ACTUAL perp symbol used (alias). */
export async function fetchKlinesDirectResolved(
  symbol: string,
  interval: string,
  limit: number = KLINE_LIMIT,
  opts?: { revalidate?: number; endTime?: number },
): Promise<{ symbol: string; klines: Kline[] }> {
  const sym = symbol.toUpperCase();
  const candidates = [sym];
  const mapped = FUTURES_ALIASES[sym];
  if (typeof mapped === "string" && !candidates.includes(mapped)) candidates.push(mapped);
  const thousand = thousandVariant(sym);
  if (thousand && !candidates.includes(thousand)) candidates.push(thousand);
  for (const cand of candidates) {
    try {
      const klines = await fetchKlinesDirect(cand, interval, limit, opts);
      return { symbol: cand, klines };
    } catch (e) {
      if (e instanceof Error && e.message === "invalid symbol") continue;
      throw e;
    }
  }
  throw new Error("invalid symbol");
}

/**
 * Whole-board 24h ticker snapshot (futures /fapi/v1/ticker/24hr ignores the
 * symbols param) — the engine indexes it by perp symbol; callers that want
 * watchlist names map through aliasFuturesSymbol themselves.
 */
let boardBanUntil = 0;
let boardFetching: Promise<Map<string, TickerRow>> | null = null;
export function isBoardBanned(): boolean { return Date.now() < boardBanUntil; }

export async function fetchBoard24h(): Promise<Map<string, TickerRow>> {
  if (Date.now() < boardBanUntil) throw new Error(`board banned until ${new Date(boardBanUntil).toISOString()}`);
  if (boardFetching) return boardFetching;
  let lastErr: string | null = null;
  for (const host of binanceHosts()) {
    try {
      const res = await fetchBinance(`${host}/fapi/v1/ticker/24hr`, { signal: AbortSignal.timeout(9000) });
      if (!res.ok) {
        try { const j: any = await res.clone().json(); if (String(j?.msg || '').includes('banned') || j?.code === -1003) boardBanUntil = Date.now() + 60000; } catch {}
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const rawArr = await binanceJson<
        Array<{
          symbol: string;
          lastPrice: string;
          priceChangePercent: string;
          highPrice: string;
          lowPrice: string;
          quoteVolume: string;
        }>
      >(res, host);
      return new Map(
        rawArr.map((r) => [
          r.symbol,
          {
            symbol: r.symbol,
            price: Number(r.lastPrice) || 0,
            changePct: Number(r.priceChangePercent) || 0,
            high: Number(r.highPrice) || 0,
            low: Number(r.lowPrice) || 0,
            quoteVolume: Number(r.quoteVolume) || 0,
          },
        ]),
      );
    } catch (e) {
      lastErr = e instanceof Error ? e.message : "fetch failed";
    }
  }
  const bybitBoard = await fetchBybitBoard();
  if (bybitBoard) {
    const out = new Map<string, TickerRow>();
    for (const [sym, row] of bybitBoard) out.set(sym, { symbol: row.symbol, price: row.price, changePct: row.changePct, high: row.high, low: row.low, quoteVolume: row.quoteVolume });
    return out;
  }
  throw new Error(`binance_unreachable: ${lastErr ?? "fetch failed"}`);
}

/** 24h ticker cho MOT symbol (failover host) — luong live /api/stream dung to
 *  dinh kem % change + H/L + vol tuoi enter each flush thay because cho board 30s. */
export async function fetchTicker24Direct(symbol: string): Promise<TickerRow | null> {
  const sym = symbol.toUpperCase();
  if (!/^[A-Z0-9]{5,20}$/.test(sym)) return null;
  for (const host of binanceHosts()) {
    try {
      const res = await fetchBinance(`${host}/fapi/v1/ticker/24hr?symbol=${sym}`, {
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) continue;
      const r = await binanceJson<{
        symbol: string;
        lastPrice: string;
        priceChangePercent: string;
        highPrice: string;
        lowPrice: string;
        quoteVolume: string;
      }>(res, host);
      return {
        symbol: r.symbol,
        price: Number(r.lastPrice) || 0,
        changePct: Number(r.priceChangePercent) || 0,
        high: Number(r.highPrice) || 0,
        low: Number(r.lowPrice) || 0,
        quoteVolume: Number(r.quoteVolume) || 0,
      };
    } catch {
      // host dead → thu host ke
    }
  }
  const bybitTicker = await fetchBybitTicker(sym);
  if (bybitTicker) return bybitTicker;
  return null;
}

export interface TickerRow {
  symbol: string;
  price: number;
  changePct: number;
  high: number;
  low: number;
  quoteVolume: number;
}


// ─── Binance ban guard + non-Binance fallback (auto) ───────────────────────────
let _binanceBanUntil = 0;

function _markBinanceBan(err: unknown): void {
  const msg = String((err as { message?: string })?.message ?? err ?? "");
  if (!/418|429|banned until|too many requests/i.test(msg)) return;
  const m = msg.match(/banned until (\d{13})/);
  const until = m ? Number(m[1]) : Date.now() + (/418|banned/i.test(msg) ? 150 * 60_000 : 10 * 60_000);
  _binanceBanUntil = Math.max(_binanceBanUntil, until);
  console.log(`[klines] Binance banned, bo qua toi ${new Date(_binanceBanUntil).toISOString()}`);
}

const _klineCache = new Map<string, { at: number; rows: Kline[] }>();
let _fbActive = 0;
const _fbQueue: Array<() => void> = [];

async function _fbAcquire(): Promise<void> {
  if (_fbActive < 4) { _fbActive++; return; }
  await new Promise<void>((res) => _fbQueue.push(res));
  _fbActive++;
}

function _fbRelease(): void {
  _fbActive--;
  const next = _fbQueue.shift();
  if (next) next();
}

function _cacheTtlMs(interval: string): number {
  const m: Record<string, number> = { "1m": 20_000, "5m": 40_000, "15m": 60_000, "30m": 90_000, "1h": 120_000, "4h": 300_000, "1d": 600_000 };
  return m[interval] ?? 60_000;
}

async function _fallbackKlines(sym: string, interval: string, lim: number, priority = false): Promise<Kline[]> {
  const key = `${sym}|${interval}|${lim}`;
  const ttl = _cacheTtlMs(interval);
  const hit = _klineCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.rows;
  // lag-fix: non-priority chỉ Bybit 1 nguồn; priority giữ đủ 3
  const tries: Array<[string, () => Promise<Kline[] | null>]> = priority
    ? [
        ["Bybit", () => fetchBybitKlines(sym, interval, lim)],
        ["Bitget", () => fetchBitgetKlines(sym, interval, lim)],
        ["MEXC", () => fetchMexCKlines(sym, interval, lim)],
      ]
    : [
        ["Bybit", () => fetchBybitKlines(sym, interval, lim)],
      ];
  const errs: string[] = [];
  if (!priority) await _fbAcquire();
  try {
    for (const [name, fn] of tries) {
      for (let attempt = 0; attempt < (priority ? 2 : 1); attempt++) { // lag-fix
        try {
          const _ts = Date.now();
          const rows = await fn();
          console.log(`[klines-time] ${sym} ${interval} ${name} ${Date.now() - _ts}ms rows=${rows ? rows.length : 0}`);
          if (rows && rows.length >= 60) {
            _klineCache.set(key, { at: Date.now(), rows });
            console.log(`[klines] ${sym} ${interval} fallback ${name} len=${rows.length}`);
            return rows;
          }
          errs.push(`${name}: short`);
          break;
        } catch (e) {
          const msg = e instanceof Error ? e.message : "fail";
          errs.push(`${name}: ${msg}`);
          if (!/429|timeout|abort|fetch|HTTP 5/i.test(msg)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}
} finally {
if (!priority) _fbRelease();
}
if (hit && Date.now() - hit.at < ttl * 4) {
console.log(`[klines] ${sym} ${interval} dung cache cu ${Math.round((Date.now() - hit.at) / 1000)}s`);
return hit.rows;
}
throw new Error(`binance_unreachable: fallbacks failed (${errs.join("; ")})`);
}

async function _fetchKlinesRaw(...args: Parameters<typeof fetchKlinesDirectLegacy>): Promise<Kline[]> {
const [symbol, interval, limit] = args as unknown as [string, string, number];
const lim = Math.max(60, Math.min(Number(limit) || 250, 1000));
const _t0 = Date.now();
if (!(args as unknown[])[3] && Date.now() >= _binanceBanUntil) {
try {
  const rows = await fetchKlinesDirectLegacy(...args);
  console.log(`[klines-time] ${symbol} ${interval} Binance ${Date.now() - _t0}ms n=${rows.length}`);
  return rows;
} catch (e) {
  const msg = String((e as { message?: string })?.message ?? e);
  if (/invalid symbol/i.test(msg)) throw e;
  _markBinanceBan(e);
}
}
const _res = await _fallbackKlines(symbol, interval, lim, !!(args as unknown[])[3]);
console.log(`[klines-time] ${symbol} ${interval} total=${Date.now() - _t0}ms n=${_res.length}`);
return _res;
}

function _setBanFromStatus(status: number): void {
const until = Date.now() + (status === 418 ? 10 * 60_000 : 2 * 60_000);
_binanceBanUntil = Math.max(_binanceBanUntil, until);
console.log(`[klines] Binance HTTP ${status}, cam toi ${new Date(_binanceBanUntil).toISOString()}`);
}

const _directCache = new Map<string, { at: number; rows: Kline[] }>();
const _directInflight = new Map<string, Promise<Kline[]>>();
let _gActive = 0;
const _gQueue: Array<() => void> = [];
const _GLOBAL_LIMIT = 14;
async function _fbAcquireGlobal(): Promise<void> {
if (_gActive < _GLOBAL_LIMIT) { _gActive++; return; }
await new Promise<void>((res) => _gQueue.push(res));
_gActive++;
}
function _fbReleaseGlobal(): void {
_gActive--;
const next = _gQueue.shift();
if (next) next();
}

export async function fetchKlinesDirect(...args: Parameters<typeof fetchKlinesDirectLegacy>): Promise<Kline[]> {
const [symbol, interval, limit] = args as unknown as [string, string, number];
const key = `DIRECT|${String(symbol).toUpperCase()}|${interval}|${Number(limit) || 0}`;
const ttl = _cacheTtlMs(String(interval));
const hit = _directCache.get(key);
if (hit && Date.now() - hit.at < ttl) return hit.rows;
if (_directInflight.has(key)) return _directInflight.get(key)!;
const job = (async () => {
await _fbAcquireGlobal();
try {
  const rows = await _fetchKlinesRaw(...args);
  _directCache.set(key, { at: Date.now(), rows });
  return rows;
} finally {
  _fbReleaseGlobal();
  _directInflight.delete(key);
}
})();
_directInflight.set(key, job);
return job;
}

export async function fetchKlinesBatch(
symbols: string[],
interval: string,
limit: number = KLINE_LIMIT,
batchSize = 12,
): Promise<Map<string, Kline[]>> {
const out = new Map<string, Kline[]>();
const unique = Array.from(new Set(symbols.map((s) => s.toUpperCase())));
for (let i = 0; i < unique.length; i += batchSize) {
const chunk = unique.slice(i, i + batchSize);
const res = await Promise.allSettled(
  chunk.map(async (sym) => ({ sym, rows: await fetchKlinesDirect(sym, interval, limit) })),
);
for (const r of res) {
  if (r.status === "fulfilled" && r.value.rows.length > 0) {
    out.set(r.value.sym, r.value.rows);
  }
}
}
return out;
}
