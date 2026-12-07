// ─── exchanges/index — per-venue adapter registry (server-only) ────────────
// Phase 2 engine wiring: replace the direct binance-live import with
// getVenue(book.venue) — the engine only needs to know the VenueId.

import type { VenueAdapter, VenueId, VenueStatus } from "./types";
import { bybitAdapter } from "./bybit";
import { okxAdapter } from "./okx";
import { mexcAdapter } from "./mexc";

export const VENUE_IDS: readonly VenueId[] = ["bybit", "okx", "mexc"] as const;

export const VENUE_ADAPTERS: Record<VenueId, VenueAdapter> = {
  bybit: bybitAdapter,
  okx: okxAdapter,
  mexc: mexcAdapter,
};

export function isVenueId(x: unknown): x is VenueId {
  return typeof x === "string" && (VENUE_IDS as readonly string[]).includes(x);
}

export function getVenue(id: VenueId): VenueAdapter {
  return VENUE_ADAPTERS[id];
}

export function venueStatuses(): VenueStatus[] {
  return VENUE_IDS.map((id) => VENUE_ADAPTERS[id].status());
}

export type { VenueAdapter, VenueId, VenueBalance, VenueKeys, VenueOrderResult, VenueStatus, VenueSymbolFilter, VenueTestResult } from "./types";
