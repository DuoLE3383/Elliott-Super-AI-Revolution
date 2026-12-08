// ─── venue-universe — USDT-perp symbol list per live venue ──────────────────
// Each exchange lists a different set of pairs; when LIVE runs on
// bybit/okx/mexc the scan must not tick a pair the venue cannot trade.
// syncVenueUniverse() pulls the full list from public endpoints (no keys),
// caches it in DATA_DIR/venue-universe.json with a 6h TTL. venueListed() is
// the gate: fail-open (true) whenever no list is known, so a failed sync can
// never freeze trading — it only narrows the pair set once data arrives.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { dataFile } from "./data-dir";

type UniverseEntry = { symbols: string[]; at: number };

const FILE = dataFile("venue-universe.json");
const TTL_MS = 6 * 60 * 60 * 1000;

let cache: Record<string, UniverseEntry> = {};
let loaded = false;
const inFlight = new Map<string, Promise<number>>();

function load(): void {
  if (loaded) return;
  loaded = true;
  if (existsSync(FILE)) {
    try {
      const j = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, UniverseEntry>;
      if (j && typeof j === "object") cache = j;
    } catch { cache = {}; }
  }
}

function save(): void {
  try {
    mkdirSync(path.dirname(FILE), { recursive: true });
    writeFileSync(FILE, JSON.stringify(cache));
  } catch { /* read-only FS — keep the in-memory cache */ }
}

async function getJson(url: string, timeoutMs = 15_000): Promise<any> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, cache: "no-store" });
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

async function fetchBybit(): Promise<string[]> {
  const raw = (process.env.BYBIT_TRADE_HOST ?? "").trim().replace(/\/+$/, "");
  const host = /^https?:\/\//.test(raw) ? raw : "https://api.bybit.com";
  const j = await getJson(`${host}/v5/market/instruments-info?category=linear&limit=1000`);
  const rows = (j?.result?.list ?? []) as Array<Record<string, unknown>>;
  return rows
    .filter((s) => String(s.quoteAsset ?? "") === "USDT" && String(s.status ?? "") === "Trading")
    .map((s) => String(s.symbol).toUpperCase());
}

async function fetchOkx(): Promise<string[]> {
  const raw = (process.env.OKX_TRADE_HOST ?? "").trim().replace(/\/+$/, "");
  const host = /^https?:\/\//.test(raw) ? raw : "https://www.okx.com";
  const j = await getJson(`${host}/api/v5/instruments?instType=SWAP`);
  const rows = (j?.data ?? []) as Array<Record<string, unknown>>;
  return rows
    .map((s) => String(s.instId ?? ""))
    .filter((id) => id.endsWith("-USDT-SWAP"))
    .map((id) => (id.slice(0, -"-USDT-SWAP".length) + "USDT").toUpperCase());
}

async function fetchMexc(): Promise<string[]> {
  const raw = (process.env.MEXC_TRADE_HOST ?? "").trim().replace(/\/+$/, "");
  const host = /^https?:\/\//.test(raw) ? raw : "https://contract.mexc.com";
  const j = await getJson(`${host}/api/v1/contract/detail`);
  const rows = (j?.data ?? []) as Array<Record<string, unknown>>;
  return rows
    .filter((s) => String(s.symbol ?? "").endsWith("_USDT") && Number(s.state ?? 0) === 0)
    .map((s) => String(s.symbol).replace("_", "").toUpperCase());
}

/** Gate: is `symbol` listed on `venue`? Fail-open when no list is known. */
export function venueListed(venue: string, symbol: string): boolean {
  load();
  const e = cache[venue];
  if (!e || !Array.isArray(e.symbols) || e.symbols.length === 0) return true;
  return e.symbols.includes(symbol.toUpperCase());
}

/** Fetch + persist the venue's symbol list. Skipped when cache is fresh;
 * concurrent calls for the same venue share one fetch. Never throws. */
export async function syncVenueUniverse(venue: string): Promise<number> {
  load();
  const e = cache[venue];
  if (e && Date.now() - e.at < TTL_MS) return e.symbols.length;
  const run = inFlight.get(venue);
  if (run) return run;
  const task = (async () => {
    try {
      const symbols =
        venue === "bybit" ? await fetchBybit() : venue === "okx" ? await fetchOkx() : venue === "mexc" ? await fetchMexc() : [];
      if (symbols.length > 0) {
        cache[venue] = { symbols: [...new Set(symbols)].sort(), at: Date.now() };
        save();
      }
      console.log(`[universe] ${venue} — ${cache[venue]?.symbols.length ?? 0} USDT-perp symbols synced`);
      return cache[venue]?.symbols.length ?? 0;
    } catch {
      console.log(`[universe] ${venue} sync failed — gate stays fail-open with the previous list`);
      return cache[venue]?.symbols.length ?? -1;
    } finally {
      inFlight.delete(venue);
    }
  })();
  inFlight.set(venue, task);
  return task;
}
