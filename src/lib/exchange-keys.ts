// exchange-keys - key MEXC/OKX/BYBIT cho connect layer (server-only).
// Storage giong binance-keys: db/exchange-keys.json chmod 600, env fallback.
// Test = signed read-only doc so du, khong dat lenh.
import { createHmac } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "fs";
import { DATA_DIR, dataFile } from "./data-dir";

export type ExchangeName = "mexc" | "okx" | "bybit";

export interface ExchangeKeyStore {
  apiKey: string;
  apiSecret: string;
  passphrase?: string;
  updatedAt: string;
  lastTest?: { at: string; ok: boolean; note: string };
}

const FILE = () => dataFile("exchange-keys.json");
type StoreMap = Partial<Record<ExchangeName, ExchangeKeyStore>>;

function readStore(): StoreMap {
  try {
    const p = FILE();
    if (!existsSync(p)) return {};
    return JSON.parse(readFileSync(p, "utf8")) as StoreMap;
  } catch { return {}; }
}

function writeStore(map: StoreMap): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const p = FILE();
    writeFileSync(p, JSON.stringify(map, null, 2), { encoding: "utf8", mode: 0o600 });
    try { chmodSync(p, 0o600); } catch { /* ok */ }
  } catch { /* DATA_DIR khong ghi duoc */ }
}

export function maskKey(key: string): string {
  if (key.length <= 8) return "****";
  return `${key.slice(0, 10)}…${key.slice(-4)}`;
}

const ENV_KEYS: Record<ExchangeName, [string, string, string?]> = {
  mexc: ["MEXC_API_KEY", "MEXC_API_SECRET"],
  okx: ["OKX_API_KEY", "OKX_API_SECRET", "OKX_API_PASSPHRASE"],
  bybit: ["BYBIT_API_KEY", "BYBIT_API_SECRET"],
};

export function effectiveKeys(ex: ExchangeName): { apiKey: string; apiSecret: string; passphrase?: string; source: "store" | "env" } | null {
  const st = readStore()[ex];
  if (st?.apiKey && st.apiSecret && st.apiKey !== "cleared") {
    return { apiKey: st.apiKey, apiSecret: st.apiSecret, passphrase: st.passphrase, source: "store" };
  }
  const [kEnv, sEnv, pEnv] = ENV_KEYS[ex];
  const k = process.env[kEnv]; const s = process.env[sEnv];
  if (k && s) return { apiKey: k, apiSecret: s, passphrase: pEnv ? process.env[pEnv] : undefined, source: "env" };
  return null;
}

export function exchangeStatus(ex: ExchangeName): {
  exchange: ExchangeName; configured: boolean; source: "store" | "env" | null;
  apiKeyMasked: string | null; updatedAt: string | null;
  lastTest: { at: string; ok: boolean; note: string } | null;
} {
  const st = readStore()[ex];
  const eff = effectiveKeys(ex);
  return {
    exchange: ex, configured: !!eff, source: eff?.source ?? null,
    apiKeyMasked: eff ? maskKey(eff.apiKey) : null,
    updatedAt: st?.updatedAt ?? null, lastTest: st?.lastTest ?? null,
  };
}

function validFormat(key: string): boolean { return /^[\w-]{16,128}$/.test(key); }

export function saveExchangeKeys(ex: ExchangeName, apiKey: string, apiSecret: string, passphrase?: string): { ok: boolean; error?: string } {
  const k = apiKey.trim(); const s = apiSecret.trim(); const p = (passphrase ?? "").trim();
  if (!validFormat(k) || !validFormat(s)) return { ok: false, error: "API key/secret khong dung dinh dang (16-128 ky tu)" };
  if (ex === "okx" && !p) return { ok: false, error: "OKX can passphrase" };
  const map = readStore();
  const prev = map[ex];
  map[ex] = { apiKey: k, apiSecret: s, ...(ex === "okx" ? { passphrase: p } : {}), updatedAt: new Date().toISOString(), lastTest: prev?.lastTest };
  writeStore(map);
  return { ok: true };
}

export function clearExchangeKeys(ex: ExchangeName): void {
  const map = readStore();
  delete map[ex];
  writeStore(map);
}

// VENUE-ROUTE — nhan ket qua test tu lop venue (exchanges/keys.ts persistVenueTest)
export function persistExchangeTest(ex: ExchangeName, at: string, ok: boolean, note: string): void {
  const map = readStore();
  if (!map[ex]) return;
  map[ex] = { ...map[ex]!, lastTest: { at, ok, note } };
  writeStore(map);
}

type TestResult = { ok: boolean; note: string };

async function testMexc(k: string, s: string): Promise<TestResult> {
  const reqTime = String(Date.now());
  const path = "/api/v1/private/account/assets";
  const sig = createHmac("sha256", s).update(`${k}${reqTime}${path}`).digest("hex");
  const r = await fetch(`https://contract.mexc.com${path}`, {
    headers: { ApiKey: k, "Request-Time": reqTime, Signature: sig, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(12000),
  });
  const j = (await r.json().catch(() => null)) as { code?: number; msg?: string; data?: Array<{ currency: string; equity: number }> } | null;
  if (r.ok && j?.code === 0) {
    const usdt = (j.data ?? []).find((a) => a.currency === "USDT");
    return { ok: true, note: usdt?.equity != null ? `USDT equity ${usdt.equity}` : "connected" };
  }
  return { ok: false, note: `HTTP ${r.status} ${j?.msg ?? ""}`.slice(0, 140) };
}

async function testOkx(k: string, s: string, p: string): Promise<TestResult> {
  const ts = new Date().toISOString();
  const path = "/api/v5/account/balance";
  const sig = createHmac("sha256", s).update(`${ts}GET${path}`).digest("base64");
  const r = await fetch(`https://www.okx.com${path}`, {
    headers: { "OK-ACCESS-KEY": k, "OK-ACCESS-SIGN": sig, "OK-ACCESS-TIMESTAMP": ts, "OK-ACCESS-PASSPHRASE": p, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(12000),
  });
  const j = (await r.json().catch(() => null)) as { code?: string; msg?: string; data?: Array<{ totalEq?: string }> } | null;
  if (r.ok && j?.code === "0") {
    const eq = j.data?.[0]?.totalEq;
    return { ok: true, note: eq != null ? `total equity $${Number(eq).toFixed(2)}` : "connected" };
  }
  return { ok: false, note: `HTTP ${r.status} ${j?.msg ?? j?.code ?? ""}`.slice(0, 140) };
}

async function testBybit(k: string, s: string): Promise<TestResult> {
  const ts = String(Date.now());
  const recv = "10000";
  const query = "accountType=UNIFIED";
  const sig = createHmac("sha256", s).update(`${ts}${k}${recv}${query}`).digest("hex");
  const r = await fetch(`https://api.bybit.com/v5/account/wallet-balance?${query}`, {
    headers: { "X-BAPI-API-KEY": k, "X-BAPI-TIMESTAMP": ts, "X-BAPI-RECV-WINDOW": recv, "X-BAPI-SIGN": sig, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(12000),
  });
  const j = (await r.json().catch(() => null)) as { retCode?: number; retMsg?: string; result?: { list?: Array<{ totalEquity?: string }> } } | null;
  if (r.ok && j?.retCode === 0) {
    const eq = j.result?.list?.[0]?.totalEquity;
    return { ok: true, note: eq != null ? `total equity $${Number(eq).toFixed(2)}` : "connected" };
  }
  return { ok: false, note: `HTTP ${r.status} retCode ${j?.retCode ?? ""} ${j?.retMsg ?? ""}`.slice(0, 140) };
}

export async function testExchangeKeys(ex: ExchangeName): Promise<TestResult & { status: ReturnType<typeof exchangeStatus> }> {
  const eff = effectiveKeys(ex);
  if (!eff) return { ok: false, note: "chua cau hinh key", status: exchangeStatus(ex) };
  let res: TestResult;
  try {
    if (ex === "mexc") res = await testMexc(eff.apiKey, eff.apiSecret);
    else if (ex === "okx") res = await testOkx(eff.apiKey, eff.apiSecret, eff.passphrase ?? "");
    else res = await testBybit(eff.apiKey, eff.apiSecret);
  } catch (e) {
    res = { ok: false, note: e instanceof Error ? e.message.slice(0, 120) : "network error" };
  }
  const map = readStore();
  if (map[ex]) {
    map[ex] = { ...map[ex]!, lastTest: { at: new Date().toISOString(), ok: res.ok, note: res.note } };
    writeStore(map);
  }
  return { ...res, status: exchangeStatus(ex) };
}
