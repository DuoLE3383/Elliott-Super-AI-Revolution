// ─── reconcile-run — IO side of the READ-ONLY DB ↔ Binance check ─────────────
// Reads LiveBook open rows + signed GET positionRisk/openOrders, diffs them
// (reconcile.ts) and notifies Telegram on state change only. Never places,
// closes, cancels or repairs anything; never throws (status 'error' instead).

import { db } from "./db";
import { effectiveKeys } from "./binance-keys";
import { signedReadOnly } from "./binance-live";
import {
  countsOf,
  decideAlert,
  diffCount,
  diffPositions,
  newAlertState,
  reconcileMessage,
  setLastReconcile,
  undoAlert,
  type AlertState,
  type ExchangeOrder,
  type ExchangePos,
  type ReconcileResult,
} from "./reconcile";

export const RECONCILE_EVERY_MS = 15 * 60_000;

/** run the check once (read-only). Does NOT send Telegram — see runReconcileAndAlert. */
export async function runReconcile(now = Date.now()): Promise<ReconcileResult> {
  let r: ReconcileResult;
  try {
    if (!effectiveKeys()) {
      r = { at: now, status: "no-key", counts: null, diff: null };
    } else {
      const rows = await db.liveBook.findMany({ where: { status: "open", venue: "binance" }, select: { symbol: true, side: true, qty: true } });
      const [pr, oo] = await Promise.all([signedReadOnly("/fapi/v2/positionRisk"), signedReadOnly("/fapi/v1/openOrders")]);
      if (!pr.ok || !Array.isArray(pr.body)) {
        r = { at: now, status: "error", counts: null, diff: null, note: `positionRisk HTTP ${pr.status}` };
      } else if (!oo.ok || !Array.isArray(oo.body)) {
        r = { at: now, status: "error", counts: null, diff: null, note: `openOrders HTTP ${oo.status}` };
      } else {
        const pos = pr.body as ExchangePos[];
        const ords = oo.body as ExchangeOrder[];
        const diff = diffPositions(rows, pos, ords);
        const exOpen = pos.filter((p) => Number(p.positionAmt) !== 0 && Number.isFinite(Number(p.positionAmt))).length;
        r = {
          at: now,
          status: diffCount(diff) === 0 ? "in-sync" : "diverged",
          counts: countsOf(rows.length, exOpen, ords.length, diff),
          diff,
        };
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : "unknown";
    r = msg === "no-key" ? { at: now, status: "no-key", counts: null, diff: null } : { at: now, status: "error", counts: null, diff: null, note: msg.slice(0, 160) };
  }
  setLastReconcile(r);
  return r;
}

const g = globalThis as { __elliotReconcileAlert?: AlertState; __elliotReconcileBusy?: boolean };

/** scheduled entry: check + Telegram on state change (60-min cooldown per identical diff). Never throws. */
export async function runReconcileAndAlert(): Promise<ReconcileResult | null> {
  // one check at a time — overlapping ticks would race the alert state
  if (g.__elliotReconcileBusy) return null;
  g.__elliotReconcileBusy = true;
  try {
    const r = await runReconcile();
    const st = (g.__elliotReconcileAlert ??= newAlertState());
    const d = decideAlert(st, r, r.at);
    if (r.status === "error") console.warn(`[reconcile] check failed: ${r.note ?? "error"}`);
    else if (r.status === "diverged") console.warn(`[reconcile] DIVERGED ${JSON.stringify(r.counts)}`);
    if (d.send) {
      try {
        const { tgSendMessage } = await import("./telegram-store");
        const res = await tgSendMessage(reconcileMessage(r), undefined, {
          dedupeKey: `reconcile:${d.sig || "in-sync"}:${Math.floor(r.at / 3_600_000)}`,
        });
        if (!res.ok) {
          undoAlert(st, d); // not delivered → retry next run
          console.warn(`[reconcile] telegram not sent: ${res.detail ?? "unknown"}`);
        }
      } catch (e) {
        undoAlert(st, d);
        console.warn(`[reconcile] telegram failed: ${e instanceof Error ? e.message : "unknown"}`);
      }
    }
    return r;
  } catch (e) {
    console.warn(`[reconcile] unexpected: ${e instanceof Error ? e.message : "unknown"}`);
    return null;
  } finally {
    g.__elliotReconcileBusy = false;
  }
}
