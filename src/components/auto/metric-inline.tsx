"use client";

// Dai so von nen gon - dung ngang topbar /auto ke pill Session Asia.
// Cung nguon /api/capital voi MetricTiles (hook useCapital, refresh 60s):
// BAL · PNL · ROI · WR(n). Thay the hang MetricTiles lon de tiet kiem chieu doc.

import { useCapital } from "@/components/auto/metric-tiles";

const fmtUsd = (n: number | null): string =>
  n == null ? "—" : `${n >= 0 ? "+" : "-"}$${Math.abs(n).toFixed(2)}`;
const fmtPct = (n: number | null): string =>
  n == null ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
const tone = (n: number | null): string =>
  n == null ? "text-zinc-500" : n > 0 ? "text-emerald-400" : n < 0 ? "text-rose-400" : "text-zinc-200";

export function MetricInline({ liveOn }: { liveOn: boolean }) {
  const cap = useCapital(liveOn ? "live" : "dry");
  const cell = "flex items-baseline gap-1 font-mono text-[11px]";
  const label = "text-[9px] tracking-widest text-zinc-500";
  return (
    <span
      className="hidden items-center gap-3 rounded-lg border border-white/10 bg-black/40 px-3 py-1.5 lg:flex"
      title="Balance · Total PnL · Total ROI · Win rate (closed trades)"
    >
      <span className={cell}>
        <span className={label}>BAL</span>
        <span className="font-bold text-zinc-100">
          {cap?.equity != null ? `$${cap.equity.toFixed(2)}` : "—"}
        </span>
        <span className="text-[9px] text-zinc-500">{liveOn ? "LIVE" : "DRY"}</span>
      </span>
      <span className={cell}>
        <span className={label}>PNL</span>
        <span className={`font-bold ${tone(cap?.pnlUsd ?? null)}`}>{fmtUsd(cap?.pnlUsd ?? null)}</span>
      </span>
      <span className={cell}>
        <span className={label}>ROI</span>
        <span className={`font-bold ${tone(cap?.roiPct ?? null)}`}>{fmtPct(cap?.roiPct ?? null)}</span>
      </span>
      <span className={cell}>
        <span className={label}>WR</span>
        <span className="font-bold text-zinc-100">
          {cap?.winRate != null ? `${cap.winRate.toFixed(2)}%` : "—"}
        </span>
        <span className="text-[9px] text-zinc-500">({cap?.closed ?? 0})</span>
      </span>
    </span>
  );
}
