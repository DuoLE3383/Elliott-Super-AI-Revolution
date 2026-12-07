"use client";

import type {
  AccountState,
  EngineHealth,
  FeedEvent,
  GateHealth,
  SessionHealth,
} from "@/lib/desk/engine";
import { fmtUsd } from "@/lib/desk/engine";

function RailCard({
  title,
  right,
  children,
}: {
  title: string;
  right?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_28px_rgba(0,0,0,0.65)]">
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">{title}</span>
        {right ? (
          <span className="ml-2 shrink-0 text-[9px] tracking-[0.18em] text-zinc-500">{right}</span>
        ) : null}
      </div>
      <div className="px-2.5 py-2">{children}</div>
    </div>
  );
}

function OkRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-1.5 py-[3px] text-[10.5px] leading-4">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400 pulse-dot" />
      <span className="min-w-0 flex-1 truncate text-zinc-400">{label}</span>
      <span className="shrink-0 text-emerald-300">{value}</span>
    </div>
  );
}

function fmtAgo(m: number): string {
  if (m <= 0) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

function fmtNextMin(m: number): string {
  if (m >= 60) return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
  return `${m}m`;
}

export function HealthRail({
  account,
  events,
  gate,
  engine,
  session,
}: {
  account: AccountState;
  events: FeedEvent[];
  gate: GateHealth;
  engine: EngineHealth;
  session: SessionHealth;
}) {
  return (
    <section aria-label="Health rail" className="flex min-w-0 flex-col gap-3">
      {/* account — stake/unstake wallet model */}
      <RailCard title="ACCOUNT · STAKE / UNSTAKE" right={`${account.positions} open`}>
        <div className="grid grid-cols-3 gap-2">
          <div className="min-w-0">
            <div className="text-[8.5px] tracking-[0.16em] text-zinc-600">PNL</div>
            <div className="truncate text-[10px] font-bold leading-5 text-zinc-100">
              {fmtUsd(account.pnl, false)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[8.5px] tracking-[0.16em] text-zinc-600">LOCKED</div>
            <div className="truncate text-[10px] font-bold leading-5 text-amber-300">
              {fmtUsd(account.locked, false)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[8.5px] tracking-[0.16em] text-zinc-600">AVAILABLE</div>
            <div className="truncate text-[10px] font-bold leading-5 text-emerald-300">
              {fmtUsd(account.available, false)}
            </div>
          </div>
        </div>
      </RailCard>

      {/* events feed */}
      <RailCard title="EVENTS" right="live">
        <div className="space-y-1">
          {events.map((e, i) => (
            <div
              key={`${i}-${e.text.slice(0, 18)}`}
              className="flex items-baseline gap-2 text-[10.5px] leading-[15px]"
            >
              <span className="min-w-0 flex-1 truncate text-zinc-400" title={e.text}>
                {e.text}
              </span>
              <span className="shrink-0 text-[9px] text-zinc-600">{fmtAgo(e.agoMin)}</span>
            </div>
          ))}
        </div>
      </RailCard>

      {/* gate health */}
      <RailCard title="GATE HEALTH" right="last 24h">
        <OkRow label="freshness" value={`scan ${gate.freshnessMin}m ago`} />
        <OkRow label="pass rate" value={`${gate.passed}/${gate.combos} combos`} />
        <OkRow label="bcast gate" value={`${gate.bcastPass}/${gate.bcastTotal} · 5m`} />
      </RailCard>

      {/* engine health */}
      <RailCard title="ENGINE HEALTH" right="self-check">
        <OkRow label="equity chain" value={engine.equityChain} />
        <OkRow label="exit labels" value={engine.exitLabels} />
        <OkRow label="outcome re-score" value={engine.outcomeRescore} />
      </RailCard>

      {/* session health */}
      <RailCard title="SESSION HEALTH" right="utc">
        <div className="flex items-center gap-1.5 py-[3px] text-[10.5px] leading-4">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              session.open > 0 ? "bg-emerald-400 pulse-dot" : "bg-zinc-600"
            }`}
          />
          <span className="text-zinc-400">{session.open}/4 open</span>
          <span className="ml-auto min-w-0 truncate text-zinc-300" title={session.names}>
            {session.names}
          </span>
        </div>
        <div className="py-[3px] text-[10.5px] leading-4 text-zinc-500">
          next <span className="text-amber-300">{session.nextName.toLowerCase()}</span> · in{" "}
          {fmtNextMin(session.nextInMin)}
        </div>
      </RailCard>
    </section>
  );
}
