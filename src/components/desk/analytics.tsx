"use client";
import { SessionForecast } from "@/components/desk/session-forecast";
import { WyckoffSchematic } from "@/components/desk/wyckoff-schematic";

import type { BookStat, DeskSnapshot } from "@/lib/desk/engine";
import { fmtUsd } from "@/lib/desk/engine";

/**
 * ANALYTICS — the funnel / model health side panel that sits next to
 * the focus chart: universe funnel, model coverage, broadcast gate,
 * win-rate & profit factor, exit mix, crypto sessions gantt and the
 * net result per strategy book.
 */

function Row({ label, value, tone = "text-zinc-300" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-[8.5px] tracking-[0.14em] text-zinc-600">{label}</span>
      <span className={`shrink-0 text-[10px] font-bold tabular-nums ${tone}`}>{value}</span>
    </div>
  );
}

function Bar({ pct, tone }: { pct: number; tone: string }) {
  return (
    <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.06]">
      <div
        className={`h-full rounded-full ${tone}`}
        style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
      />
    </div>
  );
}

function Funnel({ snap }: { snap: DeskSnapshot }) {
  const f = snap.flow;
  const steps = [
    ["UNIVERSE", f.universe],
    ["PUBLISHED", f.published],
    ["GATE", f.gatePassed],
    ["COMBOS", f.combos],
  ] as const;
  return (
    <div className="flex items-center gap-1">
      {steps.map(([k, v], i) => (
        <div key={k} className="flex min-w-0 flex-1 items-center gap-1">
          <div className="min-w-0 flex-1 rounded-sm border border-white/10 bg-white/[0.03] px-1 py-0.5 text-center">
            <div className="truncate text-[7px] tracking-[0.12em] text-zinc-600">{k}</div>
            <div className="text-[10px] font-bold leading-[13px] tabular-nums text-zinc-200">{v}</div>
          </div>
          {i < steps.length - 1 ? (
            <span className="shrink-0 text-[8px] leading-none text-zinc-600">▸</span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function SessionsGantt({ snap }: { snap: DeskSnapshot }) {
  const f = snap.forecast;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="shrink-0 text-[8.5px] tracking-[0.14em] text-zinc-600">SESSIONS 24H</span>
        <span className="min-w-0 truncate text-[9px] font-bold text-emerald-300">
          {f.openNow.length > 0 ? f.openNow.join("+") : "—"} open
          <span className="ml-1 font-normal text-zinc-500">
            · {f.nextName} in {f.nextInMin}m
          </span>
        </span>
      </div>
      <div className="relative h-[6px] w-full rounded-full bg-white/[0.04]">
        {snap.sessions.flatMap((s) =>
          s.segments.map((seg, i) => (
            <div
              key={`${s.name}-${i}`}
              title={`${s.name} ${String(s.startH).padStart(2, "0")}:00–${String(s.endH).padStart(2, "0")}:00 UTC`}
              className={`absolute top-0 h-full rounded-[1px] ${
                s.active
                  ? "bg-emerald-400/70 shadow-[0_0_5px_rgba(52,211,153,0.5)]"
                  : "bg-white/[0.09]"
              }`}
              style={{ left: `${seg.left}%`, width: `${seg.width}%` }}
            />
          )),
        )}
      </div>
    </div>
  );
}

function Books({ books }: { books: BookStat[] }) {
  const max = Math.max(...books.map((b) => Math.abs(b.pnl)), 1);
  return (
    <div className="space-y-[3px]">
      <div className="text-[8.5px] tracking-[0.14em] text-zinc-600">NET RESULT · BOOKS</div>
      {books.map((b) => {
        const win = b.pnl >= 0;
        return (
          <div key={b.key} className="flex items-center gap-1.5">
            <span className="w-[54px] shrink-0 truncate text-[8.5px] font-bold tracking-[0.08em] text-zinc-500">
              {b.name}
            </span>
            <div className="relative h-[5px] min-w-0 flex-1 rounded-full bg-white/[0.05]">
              <div
                className={`absolute top-0 h-full rounded-full ${win ? "bg-emerald-400/60" : "bg-red-400/60"}`}
                style={{
                  width: `${Math.max(3, (Math.abs(b.pnl) / max) * 100)}%`,
                  left: 0,
                }}
              />
            </div>
            <span
              className={`w-[64px] shrink-0 text-right text-[9px] font-bold tabular-nums ${
                win ? "text-emerald-400" : "text-red-400"
              }`}
            >
              {fmtUsd(b.pnl)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function Analytics({ snap, winRate }: { snap: DeskSnapshot; winRate: number }) {
  const f = snap.flow;
  const fc = snap.forecast;
  const g = snap.health.gate;
  const ex = f.exits;
  const exTotal = Math.max(ex.tp + ex.sl + ex.trail + ex.flip, 1);
  const pf =
    snap.grossLoss > 0
      ? snap.grossWin / snap.grossLoss
      : snap.grossWin > 0
        ? 9.99
        : 0;
  const expect = snap.trades > 0 ? snap.sessionPnl / snap.trades : 0;

  return (
    <article
      aria-label="Analytics"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_22px_rgba(0,0,0,0.6)]"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="text-[10px] tracking-wider text-zinc-400">analytics · 24h</span>
        <span className="flex items-center gap-1 text-[8.5px] tracking-[0.16em] text-zinc-500">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
          SIM
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col justify-between gap-2 desk-scroll overflow-y-auto px-2.5 py-2">
        {/* block 1 — funnel + model coverage + gate */}
        <div className="space-y-2">
          <Funnel snap={snap} />

          <div className="space-y-[3px]">
            <Row
              label="COVERAGE"
              value={`${fc.coveragePct.toFixed(1)}% · ${fc.coverageN}/${fc.coverageTotal}`}
              tone="text-sky-300"
            />
            <Bar pct={fc.coveragePct} tone="bg-sky-400/70" />
            <Row
              label="GATE BCAST"
              value={`${g.bcastPass}/${g.bcastTotal}`}
              tone="text-violet-300"
            />
            <Bar
              pct={(g.bcastPass / Math.max(g.bcastTotal, 1)) * 100}
              tone="bg-violet-400/70"
            />
          </div>
        </div>

        {/* block 2 — win / pf / expectancy + exit mix */}
        <div className="space-y-2">
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              ["WIN", `${winRate.toFixed(1)}%`, winRate >= 50 ? "text-emerald-400" : "text-red-400"],
              ["PF", `${pf.toFixed(2)}`, pf >= 1 ? "text-emerald-400" : "text-red-400"],
              ["EXP", fmtUsd(expect), expect >= 0 ? "text-emerald-400" : "text-red-400"],
            ] as const
          ).map(([k, v, c]) => (
            <div key={k} className="rounded-sm border border-white/10 bg-white/[0.03] px-1 py-1.5 text-center">
              <div className="text-[7.5px] tracking-[0.14em] text-zinc-600">{k}</div>
              <div className={`mt-0.5 text-[10px] font-bold leading-[15px] tabular-nums ${c}`}>{v}</div>
            </div>
          ))}
        </div>

        {/* best / worst / lead / fees */}
        <div className="space-y-[3px]">
          <Row
            label="BEST / WORST"
            value={`${fmtUsd(snap.session.bestUsd)} / ${fmtUsd(snap.session.worstUsd)}`}
            tone="text-zinc-300"
          />
          <Row
            label="LEAD UNIT"
            value={`${snap.session.leadName} ${fmtUsd(snap.session.leadPnl)}`}
            tone={snap.session.leadPnl >= 0 ? "text-emerald-300" : "text-red-300"}
          />
          <Row
            label="FEES · FILLS"
            value={`$${snap.session.feesUsd.toFixed(0)} · ${snap.session.fills}`}
            tone="text-amber-300"
          />
        </div>

        {/* exit mix */}
        <div className="space-y-[3px]">
          <div className="flex items-center justify-between text-[8.5px] tracking-[0.14em] text-zinc-600">
            <span className="shrink-0 whitespace-nowrap">EXIT MIX</span>
            <span className="truncate text-zinc-500">
              TP {ex.tp} · TR {ex.trail} · SL {ex.sl} · FL {ex.flip}
            </span>
          </div>
          <div className="flex h-[5px] w-full overflow-hidden rounded-full">
            <div className="bg-emerald-400/70" style={{ width: `${(ex.tp / exTotal) * 100}%` }} />
            <div className="bg-teal-400/60" style={{ width: `${(ex.trail / exTotal) * 100}%` }} />
            <div className="bg-red-400/70" style={{ width: `${(ex.sl / exTotal) * 100}%` }} />
            <div className="bg-amber-400/60" style={{ width: `${(ex.flip / exTotal) * 100}%` }} />
          </div>
        </div>
        </div>

        {/* block 3 — sessions gantt + books net result + forecast stretch */}
        <div className="flex min-h-0 flex-1 flex-col space-y-2">
          <SessionsGantt snap={snap} />
          <Books books={snap.books} />
          <SessionForecast />
        </div>
      </div>
    </article>
  );
}

export function AnalyticsExtras() {
  return (
    <>
      <SessionForecast />
      <WyckoffSchematic />
    </>
  );
}
