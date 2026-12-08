import fs from "fs";
import { dataFile } from "./data-dir";

export type WlVenue = "binance" | "bybit" | "okx" | "mexc";
export const WL_VENUES: WlVenue[] = ["binance", "bybit", "okx", "mexc"];
type Entry = {
  symbols: string[];           // canonical, e.g. BTCUSDT (shared with scanner/price data)
  native: Record<string, string>; // canonical -> venue's own symbol (for future live orders)
  turnover: Record<string, number>;
  updatedAt: number;
};
type Store = { scanVenue: WlVenue; topN: number; venues: Partial<Record<WlVenue, Entry>> };

const FILE = () => dataFile("venue-whitelist.json");

function isVenue(x: unknown): x is WlVenue {
  return x === "binance" || x === "bybit" || x === "okx" || x === "mexc";
}

export function readStore(): Store {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), "utf8"));
    return {
      scanVenue: isVenue(j.scanVenue) ? j.scanVenue : "binance",
      topN: Number(j.topN) || 100,
      venues: j.venues || {},
    };
  } catch {
    return { scanVenue: "binance", topN: 100, venues: {} };
  }
}

function writeStore(s: Store): void {
  // ATOMIC WRITE — ghi file tạm cùng thư mục rồi rename: crash giữa chừng
  // (pm2 restart, mất điện) không còn để lại venue-whitelist.json cụt/nửa
  // file → lần đọc sau catch về default (mất whitelist đã lưu). Rename trên
  // cùng filesystem là nguyên tử POSIX.
  const file = FILE();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

export function parseVenue(x: unknown): WlVenue {
  return isVenue(x) ? x : "binance";
}

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error("HTTP " + r.status + " " + url);
  return r.json();
}

/** Venue-native symbol -> canonical BTCUSDT (used by scanner / shared price data). */
export function canonical(native: string): string {
  return native.replace(/-SWAP$/, "").replace(/[-_]/g, "").toUpperCase();
}

export async function fetchVenueUniverse(venue: WlVenue): Promise<{ symbols: string[]; native: Record<string, string>; turnover: Record<string, number> }> {
  const native: Record<string, string> = {};
  const turnover: Record<string, number> = {};
  const symbols: string[] = [];
  const add = (nat: string, turn: number) => {
    const c = canonical(nat);
    if (native[c]) return;
    native[c] = nat;
    turnover[c] = turn;
    symbols.push(c);
  };

  if (venue === "bybit") {
    const ins = await getJson("https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000");
    const ok = new Set<string>(
      (ins?.result?.list ?? [])
        .filter((x: any) => x.quoteCoin === "USDT" && x.status === "Trading" && x.contractType === "LinearPerpetual")
        .map((x: any) => String(x.symbol)),
    );
    const tk = await getJson("https://api.bybit.com/v5/market/tickers?category=linear");
    for (const x of tk?.result?.list ?? []) if (ok.has(x.symbol)) add(String(x.symbol), Number(x.turnover24h) || 0);
    return { symbols, native, turnover };
  }

  if (venue === "okx") {
    const ins = await getJson("https://www.okx.com/api/v5/public/instruments?instType=SWAP");
    const ok = new Set<string>(
      (ins?.data ?? [])
        .filter((x: any) => x.settleCcy === "USDT" && x.state === "live" && x.ctType === "linear")
        .map((x: any) => String(x.instId)),
    );
    const tk = await getJson("https://www.okx.com/api/v5/market/tickers?instType=SWAP");
    for (const x of tk?.data ?? []) if (ok.has(x.instId)) add(String(x.instId), Number(x.volCcy24h) || 0);
    return { symbols, native, turnover };
  }

  if (venue === "mexc") {
    const det = await getJson("https://contract.mexc.com/api/v1/contract/detail");
    const ok = new Set<string>(
      (det?.data ?? [])
        .filter((x: any) => x.quoteCoin === "USDT" && x.settleCoin === "USDT" && Number(x.state) === 0)
        .map((x: any) => String(x.symbol)),
    );
    const tk = await getJson("https://contract.mexc.com/api/v1/contract/ticker");
    for (const x of tk?.data ?? []) if (ok.has(x.symbol)) add(String(x.symbol), Number(x.amount24) || 0);
    return { symbols, native, turnover };
  }

  const ex = await getJson("https://fapi.binance.com/fapi/v1/exchangeInfo");
  const ok = new Set<string>(
    (ex?.symbols ?? [])
      .filter((x: any) => x.quoteAsset === "USDT" && x.status === "TRADING" && x.contractType === "PERPETUAL")
      .map((x: any) => String(x.symbol)),
  );
  const tk = await getJson("https://fapi.binance.com/fapi/v1/ticker/24hr");
  for (const x of tk ?? []) if (ok.has(x.symbol)) add(String(x.symbol), Number(x.quoteVolume) || 0);
  return { symbols, native, turnover };
}

export async function addAll(venue: WlVenue): Promise<number> {
  const u = await fetchVenueUniverse(venue);
  const s = readStore();
  s.venues[venue] = { symbols: u.symbols, native: u.native, turnover: u.turnover, updatedAt: Date.now() };
  writeStore(s);
  return u.symbols.length;
}

export function setScanVenue(v: WlVenue): void {
  const s = readStore();
  s.scanVenue = v;
  writeStore(s);
}

export function setTopN(n: number): void {
  const s = readStore();
  s.topN = Math.max(10, Math.min(300, Math.round(n)));
  writeStore(s);
}

export function clearVenue(venue: WlVenue): void {
  const s = readStore();
  delete s.venues[venue];
  writeStore(s);
}

export function getStatus() {
  const s = readStore();
  const counts: Record<string, number> = {};
  const updatedAt: Record<string, number | null> = {};
  for (const v of WL_VENUES) {
    counts[v] = s.venues[v]?.symbols.length ?? 0;
    updatedAt[v] = s.venues[v]?.updatedAt ?? null;
  }
  return { scanVenue: s.scanVenue, topN: s.topN, counts, updatedAt };
}

/** Scan list = top-N by 24h turnover inside the scan venue whitelist.
 *  Empty whitelist -> legacy fallback (unchanged behaviour). */
export function getScanSymbolsSync(fallback: readonly string[]): string[] {
  const s = readStore();
  const e = s.venues[s.scanVenue];
  if (!e || e.symbols.length === 0) return [...fallback];
  const ranked = [...e.symbols].sort((a, b) => (e.turnover[b] ?? 0) - (e.turnover[a] ?? 0));
  return ranked.slice(0, s.topN);
}
