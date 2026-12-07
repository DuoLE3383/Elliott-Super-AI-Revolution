// ─── exchanges/keys — key API theo san (server-only) ─────────────────────────
// Mo hinh y het binance-keys.ts nhung mo rong CHO TUNG SAN: mot file JSON duy
// nhat $DATA_DIR/venue-keys.json chua { bybit, okx, mexc }. Env la fallback:
//   BYBIT_API_KEY/BYBIT_API_SECRET, OKX_API_KEY/OKX_API_SECRET/OKX_API_PASSPHRASE,
//   MEXC_API_KEY/MEXC_API_SECRET.
// Secret KHONG BAO GIO tra ve client — status only masked key.

import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "fs";
import { DATA_DIR, dataFile } from "../data-dir";
import type { VenueId, VenueKeys, VenueStatus, VenueTestResult } from "./types";

interface VenueKeyEntry {
  apiKey: string;
  apiSecret: string;
  passphrase?: string;
  updatedAt: string;
  lastTest?: { at: string; ok: boolean; note: string };
}

type VenueKeyStore = Partial<Record<VenueId, VenueKeyEntry>>;

const FILE = () => dataFile("venue-keys.json");

function readStore(): VenueKeyStore {
  try {
    const p = FILE();
    if (!existsSync(p)) return {};
    return JSON.parse(readFileSync(p, "utf8")) as VenueKeyStore;
  } catch {
    return {};
  }
}

function writeStore(st: VenueKeyStore): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const p = FILE();
    writeFileSync(p, JSON.stringify(st, null, 2), { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(p, 0o600);
    } catch {
      /* best effort */
    }
  } catch {
    /* DATA_DIR khong ghi duoc — key chi song qua env */
  }
}

const ENV_NAMES: Record<VenueId, { key: string; secret: string; passphrase?: string }> = {
  bybit: { key: "BYBIT_API_KEY", secret: "BYBIT_API_SECRET" },
  okx: { key: "OKX_API_KEY", secret: "OKX_API_SECRET", passphrase: "OKX_API_PASSPHRASE" },
  mexc: { key: "MEXC_API_KEY", secret: "MEXC_API_SECRET" },
};

function keyFormatOk(id: VenueId, key: string): boolean {
  if (id === "okx") return key.length >= 24 && key.length <= 64; // OKX key 32-36 ky tu thuong
  if (id === "mexc") return /^[A-Za-z0-9_-]{24,64}$/.test(key);
  return /^[A-Za-z0-9_-]{24,80}$/.test(key); // bybit
}

/** Key hieu dung cua 1 san: store (panel) truoc → env → not co. */
export function venueKeys(id: VenueId): VenueKeys | null {
  const st = readStore()[id];
  if (st && keyFormatOk(id, st.apiKey) && st.apiSecret.length >= 16) {
    return { key: st.apiKey, secret: st.apiSecret, passphrase: st.passphrase, source: "store" };
  }
  const names = ENV_NAMES[id];
  const ek = (process.env[names.key] ?? "").trim();
  const es = (process.env[names.secret] ?? "").trim();
  const ep = names.passphrase ? (process.env[names.passphrase] ?? "").trim() : undefined;
  if (keyFormatOk(id, ek) && es.length >= 16) return { key: ek, secret: es, passphrase: ep || undefined, source: "env" };
  return null;
}

export function saveVenueKeys(id: VenueId, apiKey: string, apiSecret: string, passphrase?: string): { ok: boolean; error?: string } {
  const k = apiKey.trim();
  const s = apiSecret.trim();
  const pp = passphrase?.trim() || undefined;
  if (!keyFormatOk(id, k) || s.length < 16) {
    return { ok: false, error: `Invalid ${id} API key/secret format (key >= 24 chars, secret >= 16).` };
  }
  if (id === "okx" && !pp) {
    return { ok: false, error: "OKX requires a passphrase." };
  }
  const st = readStore();
  st[id] = { apiKey: k, apiSecret: s, passphrase: pp, updatedAt: new Date().toISOString(), lastTest: st[id]?.lastTest };
  writeStore(st);
  return { ok: true };
}

export function clearVenueKeys(id: VenueId): void {
  const st = readStore();
  st[id] = { apiKey: "cleared", apiSecret: "cleared", updatedAt: new Date().toISOString() };
  writeStore(st); // "cleared" khong pass keyFormatOk → venueKeys() ve null/env
}

export function venueStatusOf(id: VenueId, label: string): VenueStatus {
  const st = readStore()[id];
  const eff = venueKeys(id);
  return {
    id,
    label,
    configured: !!eff,
    source: eff?.source ?? null,
    apiKeyMasked: eff ? maskVenueKey(eff.key) : null,
    updatedAt: st?.updatedAt ?? null,
    lastTest: st?.lastTest ?? null,
  };
}

export function maskVenueKey(key: string): string {
  if (key.length <= 8) return "****";
  return `${key.slice(0, 10)}…${key.slice(-4)}`;
}

export function persistVenueTest(id: VenueId, r: VenueTestResult): void {
  const st = readStore();
  if (st[id]) {
    st[id] = { ...st[id]!, lastTest: { at: r.at, ok: r.ok, note: r.note } };
    writeStore(st);
  }
}
