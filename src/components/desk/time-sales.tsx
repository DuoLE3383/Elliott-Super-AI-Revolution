"use client";

import type { FillState } from "@/lib/desk/engine";

/**
 * TIME & SALES — agent fills table: time · agent · side · contract,
 * newest first. Price prints live in the separate Prints panel.
 */

const COLS = "grid grid-cols-[46px_88px_34px_minmax(0,1fr)] items-baseline gap-x-1.5";

function Row({ f }: { f: FillState }) {
  return (
    <div className={`${COLS} px-2 py-[2.5px] text-[9.5px] leading-[13px] odd:bg-white/[0.015]`}>
      <span className="shrink-0 tabular-nums text-zinc-600">{f.time}</span>
      <span className="min-w-0 truncate text-zinc-400" title={f.agent}>
        {f.agent}
      </span>
      <span
        className={`shrink-0 font-bold ${f.side === "BUY" ? "text-emerald-400" : "text-red-400"}`}
      >
        {f.side}
      </span>
      <span className="min-w-0 truncate text-zinc-300">
        {f.coin}USDT{" "}
        <span className="text-zinc-600">
          {f.lev}x · ${(f.sizeUsd / 1000).toFixed(1)}K
        </span>
      </span>
    </div>
  );
}

export function TimeSales({ fills }: { fills: FillState[] }) {
  const rows = fills.slice(-40).reverse();
  return (
    <article
      aria-label="Time and sales"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_22px_rgba(0,0,0,0.6)]"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="flex min-w-0 items-center gap-1.5 truncate text-[10px] tracking-wider text-zinc-400">
          time &amp; sales · usdt-m
          <span className="shrink-0 rounded bg-amber-400/15 px-1 py-px text-[8px] font-bold tracking-[0.14em] text-amber-400">SIM</span>
        </span>
        <span className="shrink-0 text-[8.5px] tracking-[0.16em] text-zinc-500">
          {fills.length} FILLS
        </span>
      </div>
      <div className={`${COLS} shrink-0 border-b border-white/5 px-2 py-[3px] text-[8px] tracking-[0.14em] text-zinc-600`}>
        <span>TIME</span>
        <span>AGENT</span>
        <span>SIDE</span>
        <span>CONTRACT</span>
      </div>
      <div className="min-h-0 flex-1 desk-scroll overflow-y-auto">
        {rows.length === 0 ? (
          <div className="px-2.5 py-3 text-[10px] text-zinc-600">
            waiting for first prints…
          </div>
        ) : (
          rows.map((f) => <Row key={f.id} f={f} />)
        )}
      </div>
    </article>
  );
}
