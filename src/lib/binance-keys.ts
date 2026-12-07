// ─── binance-keys — key Binance API cho auto trade (server-only, 0.2.96) ─────
// Muc dich: book dry-run giu nguyen (KHONG gui trade that), but key is luu
// san + test ket noi to buoc after (live mode / read balance / rate limit high hon)
// only need bat flag — not must dap lai ha tang. Mo hinh storage y het
// telegram-store: file JSON in $DATA_DIR (db/binance-keys.json), env lam
// fallback. Secret KHONG BAO GIO tra ve client — GET only cho masked key.
//
// Ky request: HMAC SHA256 query-string (chuan Binance USDT-M):
//   GET /fapi/v2/account?timestamp=...&recvWindow=...&signature=HMAC(secret)
//   header X-MBX-APIKEY: <key>
// Host: BINANCE_TRADE_HOST env override (VPS is cat route toi fapi giong
// KLINES_HOSTS), mac dinh https://fapi.binance.com.

import { createHmac, timingSafeEqual } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "fs";
import path from "path";
import { DATA_DIR, dataFile } from "./data-dir";
import { binanceNow } from "./binance-time";

export interface BinanceKeyStore {
  apiKey: string;
  apiSecret: string;
  updatedAt: string;
  lastTest?: { at: string; ok: boolean; note: string };
}

const FILE = () => dataFile("binance-keys.json");

function readStore(): BinanceKeyStore | null {
  try {
    const p = FILE();
    if (!existsSync(p)) return null;
    const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<BinanceKeyStore>;
    if (!raw.apiKey || !raw.apiSecret) return null;
    return { apiKey: String(raw.apiKey), apiSecret: String(raw.apiSecret), updatedAt: String(raw.updatedAt ?? ""), lastTest: raw.lastTest };
  } catch {
    return null;
  }
}

function writeStore(st: BinanceKeyStore): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const p = FILE();
    writeFileSync(p, JSON.stringify(st, null, 2), { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(p, 0o600); // best-effort — mot so FS skip mode of writeFileSync
    } catch {
      /* ok */
    }
  } catch {
    /* DATA_DIR not write is — key only live cho process this qua env */
  }
}

function validFormat(key: string): boolean {
  return /^[A-Za-z0-9]{32,80}$/.test(key); // Binance key/secret: alnum 64 (cho khoang du phong)
}

/** Key hieu dung: store (panel) before → env → not has. */
export function effectiveKeys(): { key: string; secret: string; source: "store" | "env" } | null {
  const st = readStore();
  if (st && validFormat(st.apiKey) && validFormat(st.apiSecret)) return { key: st.apiKey, secret: st.apiSecret, source: "store" };
  const ek = (process.env.BINANCE_API_KEY ?? "").trim();
  const es = (process.env.BINANCE_API_SECRET ?? "").trim();
  if (validFormat(ek) && validFormat(es)) return { key: ek, secret: es, source: "env" };
  return null;
}

export interface BinanceStatus {
  configured: boolean;
  source: "store" | "env" | null;
  apiKeyMasked: string | null;
  updatedAt: string | null;
  lastTest: { at: string; ok: boolean; note: string } | null;
}

export function binanceStatus(): BinanceStatus {
  const st = readStore();
  const eff = effectiveKeys();
  const key = eff?.key ?? null;
  return {
    configured: !!eff,
    source: eff?.source ?? null,
    apiKeyMasked: key ? maskKey(key) : null,
    updatedAt: st?.updatedAt ?? null,
    lastTest: st?.lastTest ?? null,
  };
}

export function maskKey(key: string): string {
  if (key.length <= 8) return "****";
  return `${key.slice(0, 10)}…${key.slice(-4)}`;
}

/** Save key new (validate format — thieu/wrong dinh dang then tu choi). */
export function saveBinanceKeys(apiKey: string, apiSecret: string): { ok: boolean; error?: string } {
  const k = apiKey.trim();
  const s = apiSecret.trim();
  if (!validFormat(k) || !validFormat(s)) {
    return { ok: false, error: "API key/secret must be a 32-80 char alphanumeric string (Binance issues 64)" };
  }
  const prev = readStore();
  writeStore({ apiKey: k, apiSecret: s, updatedAt: new Date().toISOString(), lastTest: prev?.lastTest });
  return { ok: true };
}

export function clearBinanceKeys(): void {
  try {
    const p = FILE();
    if (existsSync(p)) writeStore({ apiKey: "cleared", apiSecret: "cleared", updatedAt: new Date().toISOString() });
    // write de bang rac thay because xoa file — giu permission, tranh to file rong lo trang thai old
    writeStore({ apiKey: "cleared", apiSecret: "cleared", updatedAt: new Date().toISOString() });
  } catch {
    /* ok */
  }
  // "cleared" not pass validFormat → effectiveKeys() ve null/env — correct y xoa
}

function binanceHost(): string {
  const raw = (process.env.BINANCE_TRADE_HOST ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(raw) ? raw : "https://fapi.binance.com";
}

/** Request has chu ky toi Binance USDT-M. Tra {ok, status, body}. */
async function signedRequest(method: "GET" | "POST", endpoint: string, extraParams: Record<string, string> = {}, timeoutMs = 12_000): Promise<{ ok: boolean; status: number; body: unknown }> {
  const eff = effectiveKeys();
  if (!eff) throw new Error("Binance API key is not configured.");
  // TIME-OFFSET — server-corrected timestamp: WSL2 clocks run ahead after
  // Windows sleep/resume and Binance rejects signed calls with -1021.
  const ts = await binanceNow();
  const params = new URLSearchParams({ ...extraParams, timestamp: String(ts), recvWindow: "10000" });
  const sig = createHmac("sha256", eff.secret).update(params.toString()).digest("hex");
  params.set("signature", sig);
  const url = `${binanceHost()}${endpoint}?${params.toString()}`;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers: { "X-MBX-APIKEY": eff.key }, signal: ctl.signal });
    const body: unknown = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(t);
  }
}

export interface BinanceTestResult {
  ok: boolean;
  note: string;
  accountType?: string;
  canTrade?: boolean;
  totalWalletBalance?: number;
  permissions?: string[];
  at: string;
}

/** Test ket noi: GET /fapi/v2/account (signed) — read is = key/secret hop le
 *  + du quyen read futures. Not dat bat ky trade nao. */
export async function testBinanceKeys(): Promise<BinanceTestResult> {
  const at = new Date().toISOString();
  const eff = effectiveKeys();
  if (!eff) return { ok: false, note: "No API key is configured. Save one in the panel or .env first.", at };
  try {
    const r = await signedRequest("GET", "/fapi/v2/account");
    if (!r.ok) {
      const b = r.body as { code?: number; msg?: string } | null;
      const note =
        b?.code === -2015 || b?.code === -2014
          ? "Invalid key/secret or IP is not allowlisted by Binance (code -2015)."
          : b?.msg
            ? `Binance rejected: ${b.msg} (code ${b.code})`
            : `HTTP ${r.status}`;
      const out = { ok: false, note, at };
      persistTest(out);
      return out;
    }
    const acc = r.body as { accountType?: string; canTrade?: boolean; totalWalletBalance?: string; permissions?: string[] } | null;
    const out: BinanceTestResult = {
      ok: true,
      note: "Connection successful — the key is valid and can read the Futures account.",
      accountType: acc?.accountType,
      canTrade: acc?.canTrade,
      totalWalletBalance: acc?.totalWalletBalance != null ? Number(acc.totalWalletBalance) : undefined,
      permissions: acc?.permissions,
      at,
    };
    persistTest(out);
    return out;
  } catch (e) {
    const out = { ok: false, note: `Connection failed: ${e instanceof Error ? e.message : "unknown"}`, at };
    persistTest(out);
    return out;
  }
}

function persistTest(r: BinanceTestResult): void {
  const st = readStore();
  if (st) writeStore({ ...st, lastTest: { at: r.at, ok: r.ok, note: r.note } });
}

/** So sanh secret thoi gian hang (not dung cho luong chinh — tien test). */
export function secretMatches(candidate: string): boolean {
  const st = readStore();
  if (!st) return false;
  const a = Buffer.from(st.apiSecret);
  const b = Buffer.from(candidate);
  return a.length === b.length && timingSafeEqual(a, b);
}
