// ─── exchanges/keys — per-venue API keys (server-only) ────────────────────────
// Single source of truth is the shared store lib/exchange-keys.ts
// ($DATA_DIR/exchange-keys.json, chmod 600) — the same store the /desk
// ExchangeConnect panel and /api/exchange-keys already use. Env fallback:
//   BYBIT_API_KEY/BYBIT_API_SECRET, OKX_API_KEY/OKX_API_SECRET/OKX_API_PASSPHRASE,
//   MEXC_API_KEY/MEXC_API_SECRET.
// Secrets are NEVER returned to the client — status only exposes a masked key.

import { clearExchangeKeys, effectiveKeys, exchangeStatus, persistExchangeTest, saveExchangeKeys } from "../exchange-keys";
import type { VenueId, VenueKeys, VenueStatus, VenueTestResult } from "./types";

/** Effective keys of one venue: shared store (panel) first → env → none. */
export function venueKeys(id: VenueId): VenueKeys | null {
  const eff = effectiveKeys(id);
  if (!eff) return null;
  return { key: eff.apiKey, secret: eff.apiSecret, passphrase: eff.passphrase, source: eff.source };
}

export function saveVenueKeys(id: VenueId, apiKey: string, apiSecret: string, passphrase?: string): { ok: boolean; error?: string } {
  return saveExchangeKeys(id, apiKey, apiSecret, passphrase);
}

export function clearVenueKeys(id: VenueId): void {
  clearExchangeKeys(id);
}

export function venueStatusOf(id: VenueId, label: string): VenueStatus {
  const st = exchangeStatus(id);
  return {
    id,
    label,
    configured: st.configured,
    source: st.source,
    apiKeyMasked: st.apiKeyMasked,
    updatedAt: st.updatedAt,
    lastTest: st.lastTest,
  };
}

export function maskVenueKey(key: string): string {
  if (key.length <= 8) return "****";
  return `${key.slice(0, 10)}…${key.slice(-4)}`;
}

export function persistVenueTest(id: VenueId, r: VenueTestResult): void {
  persistExchangeTest(id, r.at, r.ok, r.note);
}
