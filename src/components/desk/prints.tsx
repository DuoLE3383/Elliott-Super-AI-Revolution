"use client";

import type { FillState } from "@/lib/desk/engine";
import { fmtPrice } from "@/lib/desk/engine";

/**
 * LIVE PRINTS — the price-print column that sits next to time & sales:
 * every fill prints its mark price and result (OPENED / CLOSED ±pnl),
 * newest first, exactly like a tape.
 */

export function Prints({ fills }: { fills: FillState[] }) {
  const rows = fills.slice(-30).reverse();
  return (
    <article
      aria-label="Live prints"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_22px_rgba(0,0,0,0.6)]"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="flex items-center gap-1.5 text-[10px] tracking-wider text-zinc-400">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-400 pulse-dot" />
          sim
        </span>
        <span className="shrink-0 text-[8.5px] tracking-[0.16em] text-zinc-500">
          {fills.length} PRINTS
        </span>
      </div>
      <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_84px] gap-x-1.5 border-b border-white/5 px-2.5 py-[3px] text-[8px] tracking-[0.14em] text-zinc-600">
        <span className="text-right">PRICE</span>
        <span className="text-right">ACCNT</span>
      </div>
      <div className="min-h-0 flex-1 desk-scroll overflow-y-auto">
        {rows.length === 0 ? (
          <div className="px-2.5 py-3 text-[10px] text-zinc-600">no prints yet…</div>
        ) : (
          rows.map((f) => {
            const opened = f.closedPnl === null;
            const win = f.closedPnl !== null && f.closedPnl >= 0;
            return (
              <div
                key={f.id}
                className="grid grid-cols-[minmax(0,1fr)_84px] items-baseline gap-x-1.5 px-2.5 py-[2.5px] text-[9.5px] leading-[13px] odd:bg-white/[0.015]"
              >
                <span className="text-right tabular-nums text-zinc-300">
                  {fmtPrice(f.price, f.dec)}
                </span>
                <span
                  className={`text-right font-bold tabular-nums ${
                    opened
                      ? "text-amber-400"
                      : win
                        ? "text-emerald-400"
                        : "text-red-400"
                  }`}
                >
                  {opened ? "OPENED" : `CLOSED ${f.closedPnl! >= 0 ? "+" : "-"}$${Math.abs(f.closedPnl!).toFixed(2)}`}
                </span>
              </div>
            );
          })
        )}
      </div>
    </article>
  );
}
