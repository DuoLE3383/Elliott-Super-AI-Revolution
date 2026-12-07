"use client";

// ─── AutoComboTable (DESKTBL) — "Win rate by pair/TF" chuyển từ /auto ────────
// Tự fetch /api/autotrade (30s), bảng pair × TF: CLOSED · WIN% · NET% · TOTAL PNL.
// Read-only (không onPickPair): /stats chỉ xem, không nhảy sang chart /auto.
// TOTAL PNL tính trên TOÀN BỘ closed trades (không phải 12 rows cuối như /auto).

import { useEffect, useState } from "react";
import { t, type Lang } from "@/lib/i18n";
import { fetchAutoState, type AutoState, type AutoTradeRow } from "@/lib/autotrade";

const COLS = "grid grid-cols-[minmax(0,1fr)_44px_36px_64px_64px_76px] items-center gap-x-2";

export function AutoComboTable({ lang }: { lang: Lang }) {
  const [auto, setAuto] = useState<AutoState | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const st = await fetchAutoState();
        if (alive) setAuto(st);
      } catch {
        /* giu old */
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 30_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const combos = auto?.byCombo ?? [];
  const closed = (auto?.trades ?? []).filter((x: AutoTradeRow) => x.status === "closed");

  if (combos.length === 0) return null;

  return (
    <div className="overflow-hidden rounded-lg border border-[#1d1d23] bg-[#0c0c10]">
      <div className={`${COLS} border-b border-[#1d1d23] bg-[#0b0b0e] px-2 py-1 text-[9px] font-semibold uppercase tracking-wide text-zinc-500`}>
        <span>{t(lang, "auto.col.pair")}</span>
        <span>{t(lang, "auto.col.tf")}</span>
        <span className="text-right">{t(lang, "auto.combo.col.trades")}</span>
        <span className="text-right">{t(lang, "auto.combo.col.win")}</span>
        <span className="text-right">{t(lang, "auto.combo.col.net")}</span>
        <span className="text-right">TOTAL PNL</span>
      </div>
      <div className="max-h-64 overflow-y-auto desk-scroll">
        {combos.map((c) => {
          const _t = closed
            .filter((x) => x.symbol === c.symbol && x.interval === c.interval)
            .reduce((s, x) => s + ((x.stakeAmt ?? ((x.capitalBefore ?? 0) * (x.stakePct ?? 100) / 100)) * ((x.pnlPct ?? 0) / 100)), 0);
          return (
            <div
              key={`${c.symbol}-${c.interval}`}
              className={`${COLS} border-b border-white/5 px-2 py-1 font-mono text-[10px] leading-4 odd:bg-white/[0.015]`}
            >
              <span className="min-w-0 truncate text-zinc-300">{c.symbol}</span>
              <span className="shrink-0 text-zinc-500">{c.interval}</span>
              <span className="shrink-0 text-right tabular-nums text-zinc-400">{c.closed}</span>
              <span className={`shrink-0 text-right font-bold tabular-nums ${c.winRate >= 50 ? "text-emerald-400" : "text-rose-400"}`}>{c.winRate.toFixed(2)}%</span>
              <span className={`shrink-0 text-right tabular-nums ${(c.netPnlPct ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                {c.netPnlPct >= 0 ? "+" : ""}
                {c.netPnlPct.toFixed(2)}%
              </span>
              <span className={`shrink-0 text-right tabular-nums ${_t >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                {_t >= 0 ? "+$" : "-$"}
                {Math.abs(_t).toFixed(2)}
              </span>
            </div>
          );
        })}
      </div>
      <div className="border-t border-[#1d1d23] px-2 py-1 text-[9px] text-zinc-600">{t(lang, "auto.combo.hint")}</div>
    </div>
  );
}
