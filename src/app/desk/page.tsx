"use client";
import { LlmMarquee } from "@/components/desk/llm-marquee";
import { AutodevBox } from "@/components/desk/autodev-box";
import { EngineSwitch } from "@/components/desk/engine-switch"; // DESK-ENGINE-SW
import { TpslBox } from "@/components/desk/tpsl-box"; // DESK-TPSL — same TP/SL logic as /auto
import { FlashBox } from "@/components/desk/flash-box";
import { ExchangeConnect } from "@/components/exchange-connect"; // XCONN2

import { Analytics } from "@/components/desk/analytics";
import { PriceChart } from "@/components/desk/chart";
import { FlowPipeline } from "@/components/desk/flow-pipeline";
import { Prints } from "@/components/desk/prints";
import { RightRail } from "@/components/desk/right-rail";
import { TimeSales } from "@/components/desk/time-sales";
import { useDeskLive, type DeskTF } from "@/hooks/use-desk-live";
import { useState } from "react";
import { fmtPct, fmtUsd, fmtUptime } from "@/lib/desk/engine";

function BootScreen() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#05070d] font-mono text-zinc-300">
      <div className="text-[10.5px] tracking-[0.3em] text-emerald-400 glow-green">
        [ ELLIOT · AI TRADING DESK ]
      </div>
      <div className="mt-3 text-xs text-zinc-500">
        booting chef pipeline · scanner → analyst → auditor → sizer → guard → execute
        <span className="cursor-blink">▌</span>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  valueClass = "text-zinc-100",
}: {
  label: string;
  value: string;
  valueClass?: string;
}) {
  return (
    <div className="flex items-baseline gap-1.5">
      <span className="text-[8px] tracking-[0.18em] text-zinc-500">{label}</span>
      <span
        className={`whitespace-nowrap text-[10px] font-bold leading-none tabular-nums ${valueClass}`}
      >
        {value}
      </span>
    </div>
  );
}

function SparkMini({ points, positive }: { points: number[]; positive: boolean }) {
  const pts = points.length >= 2 ? points : [0, 0];
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const w = 76;
  const h = 16;
  const step = w / (pts.length - 1);
  const path = pts
    .map((p, i) => `${(i * step).toFixed(1)},${(h - 2 - ((p - min) / span) * (h - 4)).toFixed(1)}`)
    .join(" ");
  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      className={positive ? "text-emerald-400" : "text-red-400"}
      aria-hidden="true"
    >
      <polyline points={path} fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.9" />
    </svg>
  );
}


function SessionMini({ snap }: { snap: any }) {
  const agents = snap.agents ?? [];
  const pnls = agents.map((a: any) => a.pnlUsd ?? a.pnl ?? 0);
  const best = pnls.length ? Math.max(...pnls) : 0;
  const worst = pnls.length ? Math.min(...pnls) : 0;
  const startClock = new Date(snap.t - (snap.uptimeMs ?? 0)).toLocaleTimeString("en-GB", { hour12: false });
  const lead = agents.length ? agents.reduce((m: any, a: any) => (a.pnlUsd ?? a.pnl ?? 0) > (m?.pnlUsd ?? m?.pnl ?? -999999) ? a : m, agents[0]) : null;
  const winRate = snap.trades > 0 ? (snap.wins / snap.trades) * 100 : 0;
  return (
    <article aria-label="Session mini" className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-white/10 bg-black/75">
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="text- tracking-wider text-zinc-400">session</span>
        <span className="text-[8.5px] tracking-[0.16em] text-zinc-500">{fmtUptime(snap.uptimeMs)} SIM</span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-x-3 gap-y-2 desk-scroll overflow-y-auto px-2.5 py-2 text-">
        <div><div className="text- tracking-[0.18em] text-zinc-500">START</div><div className="font-bold text-zinc-100">{startClock}</div></div>
        <div><div className="text- tracking-[0.18em] text-zinc-500">REGIME</div><div className="font-bold text-zinc-100">{String(snap.regime).replace("_", " ")}</div></div>
        <div><div className="text- tracking-[0.18em] text-zinc-500">FILLS</div><div className="font-bold text-zinc-100">{snap.fills?.length ?? snap.trades}</div></div>
        <div><div className="text- tracking-[0.18em] text-zinc-500">WIN RATE</div><div className="font-bold text-emerald-400">{winRate.toFixed(1)}%</div></div>
        <div><div className="text- tracking-[0.18em] text-zinc-500">SESSION PNL</div><div className={`font-bold ${snap.sessionPnl >= 0 ? "text-emerald-400" : "text-red-400"}`}>{fmtUsd(snap.sessionPnl)}</div></div>
        <div><div className="text- tracking-[0.18em] text-zinc-500">LEAD</div><div className="truncate font-bold text-zinc-100">{lead ? `${lead.codename ?? lead.name ?? ""} ${fmtUsd(lead.pnlUsd ?? lead.pnl ?? 0)}` : "-"}</div></div>
        <div><div className="text- tracking-[0.18em] text-zinc-500">BEST</div><div className="font-bold text-emerald-400">{fmtUsd(best)}</div></div>
        <div><div className="text- tracking-[0.18em] text-zinc-500">WORST</div><div className="font-bold text-red-400">{fmtUsd(worst)}</div></div>
      </div>
    </article>
  );
}

export default function DeskPage() {
  const [tf, setTf] = useState<DeskTF>("1m");
  const snap = useDeskLive(tf, "BTCUSDT");
  if (!snap) return <BootScreen />;

  const winRate = snap.trades > 0 ? (snap.wins / snap.trades) * 100 : 0;
  const pnlPositive = snap.sessionPnl >= 0;
  const openAgents = snap.agents.filter((a) => a.position);
  const focus = snap.flow.focusCoin;
  const focusAgent = openAgents.find((a) => a.position?.coin === focus);
  const entry = focusAgent?.position?.entry ?? null;
  const sl = focusAgent?.position?.slPrice ?? null;
  const tp = focusAgent?.position?.tpPrice ?? null;
  const dec =
    focusAgent?.position?.dec ?? snap.universe.find((u) => u.sym === focus)?.dec ?? 4;
  const clock = new Date(snap.t).toLocaleTimeString("en-GB", { hour12: false });
  const dd = snap.drawdownPct;

  return (
    <div className="relative flex min-h-screen flex-col bg-[#05070d] font-mono text-zinc-200 xl:h-screen xl:overflow-hidden">
      {/* ambient CRT overlays */}
      <div className="crt-glow pointer-events-none fixed inset-0 z-0" aria-hidden="true" />
      <div className="crt-lines pointer-events-none fixed inset-0 z-0" aria-hidden="true" />
      <div className="crt-vignette pointer-events-none fixed inset-0 z-0" aria-hidden="true" />

      {/* ─────────── slim header — identity + regime + session ─────────── */}
      <header className="z-30 shrink-0 border-b border-white/10 bg-black/70 backdrop-blur-sm">
        <div className="flex h-[38px] items-center gap-2.5 px-3">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-sm border border-emerald-400/40 bg-emerald-400/10 text-emerald-400">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="4" y="4" width="16" height="16" rx="2" />
                <path d="M9 9h6v6H9z" fill="currentColor" stroke="none" />
                <path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3" />
              </svg>
            </span>
            <span className="text-[10.5px] font-bold tracking-[0.22em] text-zinc-100">
              ELLIOT<span className="text-emerald-400 cursor-blink">▌</span>
            </span>
            <span className="hidden text-[9px] tracking-[0.28em] text-zinc-500 md:inline">
              AI TRADING DESK · USDT-M
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-[9px] tracking-widest">
            <span
              className={`rounded-sm border px-1.5 py-0.5 ${snap.regime === "TREND_UP"
                  ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-400"
                  : snap.regime === "TREND_DOWN"
                    ? "border-red-400/30 bg-red-400/10 text-red-400"
                    : "border-amber-400/30 bg-amber-400/10 text-amber-400"
                }`}
            >
              BTC {snap.regime.replace("_", " ")}
            </span>
            <span className="rounded-sm border border-white/10 px-1.5 py-0.5 text-zinc-400">
              {clock}
            </span>
            <span className="rounded-sm border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-emerald-300">
              SESSION {fmtUptime(snap.uptimeMs)}
            </span>
            <span className="flex items-center gap-1 rounded-sm border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
              FLASH
            </span>
            <span className="hidden rounded-sm border border-sky-400/30 bg-sky-400/10 px-1.5 py-0.5 text-sky-300 lg:inline">
              MARKET DATA
            </span>
          </div>

          <div className="ml-auto flex items-center gap-2.5 text-[9px] tracking-widest">
            <ExchangeConnect />

            <span className="hidden rounded-sm border border-sky-400/30 bg-sky-400/10 px-1.5 py-0.5 text-sky-300 sm:inline">
              FOCUS {focus} · {snap.flow.focusDir}
            </span>
            <span className="rounded-sm border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-amber-400">
              AGENTS ACTION {openAgents.length}
            </span>
            {/* DESK-ENGINE-SW — start/stop all engine books, same action as /auto */}
            <EngineSwitch />
            {/* DESK-TPSL — one box to set TP/SL mode + SL/TP inputs, same logic as /auto */}
            <TpslBox />
            <FlashBox />
            <AutodevBox />
          </div>
        </div>
      </header>

      {/* ─────────── one-screen desk: agent flow │ chart+tape │ rail ─────────── */}
      <main className="z-10 grid w-full min-h-0 flex-1 grid-cols-1 gap-2 p-2 xl:grid-cols-[224px_minmax(0,1fr)_296px]">
        {/* left — the 8-agent flow (CHEF dispatch pipeline) */}
        <aside className="flex h-[560px] min-h-0 flex-col xl:h-auto">
          <FlowPipeline agents={snap.pipeline} />
        </aside>

        {/* center — chart │ analytics, then fills │ prints (4 smaller panels) */}
        <section className="grid min-h-0 grid-cols-1 gap-2 xl:grid-cols-[minmax(0,1fr)_260px_248px] xl:grid-rows-[minmax(0,1fr)_200px]">
          <div className="h-[340px] min-h-0 xl:col-start-1 xl:col-span-2 xl:row-start-1 xl:h-auto xl:min-h-0">
            <PriceChart
              candles={snap.candles}
              coin={focus}
              dec={dec}
              dir={snap.flow.focusDir}
              regime={snap.regime}
              entry={entry}
              sl={sl}
              tp={tp}
              agent={focusAgent?.codename ?? null}
            />
          </div>
          <div className="h-[340px] min-h-0 xl:col-start-3 xl:row-start-1 xl:row-span-2 xl:h-auto xl:min-h-0">
            <Analytics snap={snap} winRate={winRate} />
          </div>
          <div className="h-[196px] min-h-0 shrink-0 xl:col-start-1 xl:row-start-2">
            <TimeSales fills={snap.fills} />
          </div>
          <div className="h-[196px] min-h-0 shrink-0 xl:col-start-2 xl:row-start-2">
            <Prints fills={snap.fills} />
          </div>
        </section>

        {/* right — positions · balance hero · events */}
        <aside className="flex h-[560px] min-h-0 flex-col gap-2 xl:h-auto">
          <RightRail agents={snap.agents} account={snap.account} events={snap.events} positions={snap.openPositions} />
        </aside>
      </main>

      {/* ─────────── bottom strip — equity · drawdown · realized pnl · trades ─────────── */}
      <footer className="z-10 shrink-0 border-t border-white/10 bg-black/70 backdrop-blur-sm">
        <LlmMarquee logs={snap.events} />
        <div className="flex h-[42px] flex-wrap items-center gap-x-4 gap-y-1 px-3">
          <Stat
            label="EQUITY"
            value={`$${snap.equity.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
            valueClass="text-zinc-100 glow-green"
          />
          <Stat
            label="DRAWDOWN"
            value={dd > 0 ? `-${dd.toFixed(2)}%` : "0.00%"}
            valueClass={dd >= 3 ? "text-red-400" : dd > 0 ? "text-amber-400" : "text-zinc-400"}
          />
          <Stat
            label="REALIZED PNL"
            value={fmtUsd(snap.sessionPnl)}
            valueClass={pnlPositive ? "text-emerald-400" : "text-red-400"}
          />
          <span className="hidden md:inline" aria-hidden="true">
            <SparkMini points={snap.sessionSpark} positive={pnlPositive} />
          </span>
          <Stat
            label="WIN RATE"
            value={fmtPct(winRate).replace("+", "")}
            valueClass={winRate >= 50 ? "text-emerald-400" : "text-red-400"}
          />
          <Stat label="TRADES" value={String(snap.trades)} />
          <Stat
            label="LOCKED"
            value={fmtUsd(snap.account.locked, false).replace("-", "")}
            valueClass="text-amber-300"
          />
          <span className="ml-auto hidden text-[8.5px] tracking-[0.14em] text-amber-500/70 lg:inline">
            10-Year Experience AI 🧬 Trainer by 👁‍🗨 DuoLE
          </span>
        </div>
      </footer>
    </div>
  );
}
