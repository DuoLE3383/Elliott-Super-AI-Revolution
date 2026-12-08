import { DESK_UNITS } from "@/lib/desk/engine";
"use client";

import type { AccountState, AgentState, FeedEvent } from "@/lib/desk/engine";
import { fmtPrice, fmtPct, fmtUsd, DESK_UNITS } from "@/lib/desk/engine";

function agentBadge(name: string) {
  const base = "shrink-0 inline-block px-1.5 py-0.5 rounded border font-bold tracking-wider text-[9px] leading-none ";
  if (name === "ATHENA") return base + "bg-violet-500/25 text-violet-200 border-violet-400/60";
  if (name === "OLYMPUS") return base + "bg-sky-500/25 text-sky-200 border-sky-400/60";
  if (name === "WYCKOFF") return base + "bg-amber-500/25 text-amber-200 border-amber-400/60";
  if (name === "REGINE") return base + "bg-pink-500/25 text-pink-200 border-pink-400/60";
  if (name === "FUNNEL") return base + "bg-teal-500/25 text-teal-200 border-teal-400/60";
  if (name === "EXITLOOM") return base + "bg-rose-500/25 text-rose-200 border-rose-400/60";
  
  // Thêm màu cho các agent khác nếu muốn:
  if (name === "VULCAN") return base + "bg-orange-500/25 text-orange-200 border-orange-400/60";
  if (name === "ELLIOTT") return base + "bg-indigo-500/25 text-indigo-200 border-indigo-400/60";
  if (name === "LIQUID") return base + "bg-cyan-500/25 text-cyan-200 border-cyan-400/60";
  if (name === "XGB") return base + "bg-lime-500/25 text-lime-200 border-lime-400/60";
  if (name === "HERCULES") return base + "bg-fuchsia-500/25 text-fuchsia-200 border-fuchsia-400/60";
  if (name === "ZEUS") return base + "bg-yellow-500/25 text-yellow-200 border-yellow-400/60";

  return base + "bg-zinc-700/70 text-zinc-100 border-zinc-500/50";
}


/**
 * Right rail — open positions of the agents currently holding a book,
 * the stake/unstake account model with the BALANCE hero (settled /
 * locked / available) and the desk events feed.
 */

function Panel({
  title,
  right,
  grow = false,
  children,
}: {
  title: string;
  right?: string;
  grow?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_20px_rgba(0,0,0,0.6)] ${grow ? "flex min-h-0 flex-1 flex-col" : "shrink-0"
        }`}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">{title}</span>
        {right ? (
          <span className="ml-2 shrink-0 text-[8.5px] tracking-[0.14em] text-zinc-500">{right}</span>
        ) : null}
      </div>
      <div className={`px-2.5 py-1.5 ${grow ? "min-h-0 flex-1 desk-scroll overflow-y-auto" : ""}`}>
        {children}
      </div>
    </div>
  );
}

function fmtAgo(m: number): string {
  if (m <= 0) return "now";
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h`;
}

/** BALANCE hero — settled / locked / available, big & readable */
function BalanceHero({ account }: { account: AccountState }) {
  const total = Math.max(account.settled, 1);
  const lockedPct = (account.locked / total) * 100;
  return (
    <div className="overflow-hidden rounded-md border border-emerald-400/25 bg-gradient-to-b from-emerald-400/[0.07] to-black/75 shadow-[0_0_18px_rgba(52,211,153,0.1)]">
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          BALANCE
        </span>
        
      </div>
      <div className="px-2.5 pb-2.5 pt-2">
        <div className="text-[8.5px] tracking-[0.18em] text-zinc-500">PNL</div>
        <div
          key={account.pnl}
          className="flash-up mt-0.5 whitespace-nowrap text-[16px] font-bold leading-[26px] tracking-wide tabular-nums text-emerald-300 glow-green"
        >
          {fmtUsd(account.pnl, false)}
        </div>

        {/* locked vs available split bar */}
        <div className="mt-2 flex h-[6px] w-full overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className="h-full bg-amber-400/80"
            style={{ width: `${Math.max(0, Math.min(100, lockedPct))}%` }}
          /><span className="ml-2 shrink-0 text-[8.5px] tracking-[0.14em] text-zinc-500">
        </span>
          <div className="h-full flex-1 bg-emerald-400/50" />
        </div>

        <div className="mt-2 grid grid-cols-2 gap-2">
          <div className="rounded-sm border border-amber-400/20 bg-amber-400/[0.05] px-2 py-1.5">
            <div className="text-[8px] tracking-[0.16em] text-amber-500/80">LOCKED {account.positions} POSITIONS</div>
            <div className="mt-0.5 whitespace-nowrap text-[12px] font-bold leading-[20px] tabular-nums text-amber-300">
              {fmtUsd(account.locked, false)}
            </div>
          </div>
          <div className="rounded-sm border border-emerald-400/20 bg-emerald-400/[0.05] px-2 py-1.5">
            <div className="text-[8px] tracking-[0.16em] text-emerald-500/80">BALANCE AVAILABLE</div>
            <div className="mt-0.5 whitespace-nowrap text-[12px] font-bold leading-[20px] tabular-nums text-emerald-300">
              {fmtUsd(account.available, false)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

type RailPosition = {
  coin: string;
  dir: string;
  entry: number;
  mark: number;
  dec: number;
  lev: number;
  sizeUsd: number;
  uPnlUsd: number;
  uPnlPct: number;
};

export function RightRail({
  agents,
  account,
  events,
  positions,
}: {
  agents: AgentState[];
  account: AccountState;
  events: FeedEvent[];
  positions?: RailPosition[] | null;
}) {
  // DESK-EVENTS — hien TAT CA position flash that (khong cap theo 12 agent);
  // positions la danh sach day tu useDeskLive, fallback theo agent de tuong thich.
  const held = agents.filter((a) => a.position);
  const railPositions: RailPosition[] =
    positions && positions.length > 0
      ? positions
      : held.map((a) => a.position!);
  const uPnl = railPositions.reduce((s, p) => s + (p.uPnlUsd ?? 0), 0);

  return (
    <>
      {/* positions — only agents currently holding a position */}
      <Panel title="FLASH POSITIONS · OPEN" right={`${railPositions.length} live · ${fmtUsd(uPnl)}`} grow>
        {railPositions.length === 0 ? (
          <div className="px-0.5 py-2 text-[10px] leading-4 text-zinc-600">
            flat · scanner feeding the funnel…
          </div>
        ) : (
          <div className="divide-y divide-white/5">
            {railPositions.map((p, i) => {
              const heldAgent = i < held.length ? held[i] : null; const codename = heldAgent ? heldAgent.codename : (DESK_UNITS[i % DESK_UNITS.length]?.name || "BOT"); const agentId = heldAgent ? heldAgent.id : (i + 1);
              const win = p.uPnlUsd >= 0;
              return (
                <div key={`${codename}-${p.coin}-${i}`} className="py-1.5">
                  <div className="flex items-baseline gap-1.5 text-[10px] leading-[15px]">
                    <span className={agentBadge(codename)}>{codename}-{String(agentId).padStart(2, "0")}</span>
                    <span className="min-w-0 truncate font-bold text-zinc-100">{p.coin}</span>
                    <span
                      className={`shrink-0 rounded-sm border px-1 text-[8px] font-bold tracking-wider ${p.dir === "LONG"
                          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-400"
                          : "border-red-400/30 bg-red-400/10 text-red-400"
                        }`}
                    >
                      {p.dir}
                    </span>
                    <span
                      key={p.uPnlUsd.toFixed(2)}
                      className={`ml-auto shrink-0 font-bold tabular-nums ${win ? "text-emerald-400 flash-up" : "text-red-400 flash-down"
                        }`}
                    >
                      {win ? "▲" : "▼"} {fmtUsd(p.uPnlUsd)}
                    </span>
                  </div>
                  <div className="flex items-baseline gap-1.5 text-[9px] leading-[13px] text-zinc-500">
                    <span className="shrink-0 tabular-nums">
                      {p.lev}x · ${(p.sizeUsd / 1000).toFixed(1)}K
                    </span>
                    <span
                      className="min-w-0 flex-1 truncate tabular-nums"
                      title={`${fmtPrice(p.entry, p.dec)} → ${fmtPrice(p.mark, p.dec)}`}
                    >
                      E {fmtPrice(p.entry, p.dec)} → M{" "}
                      <span className={win ? "text-emerald-300" : "text-red-300"}>
                        {fmtPrice(p.mark, p.dec)}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums">{fmtPct(p.uPnlPct)} roe</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      {/* balance hero — big & clear */}
      <BalanceHero account={account} />

      {/* events feed */}
      <Panel title="EVENTS" right="flash + sim" grow>
        <div className="space-y-[3px]">
          {events.map((e, i) => (
            <div
              key={`${i}-${e.text.slice(0, 18)}`}
              className="flex items-baseline gap-2 text-[10px] leading-[14px]"
            >
              <span className="min-w-0 flex-1 truncate text-zinc-400" title={e.text}>
                {e.text}
              </span>
              <span className="shrink-0 text-[8.5px] text-zinc-600">{fmtAgo(e.agoMin)}</span>
            </div>
          ))}
        </div>
      </Panel>
    </>
  );
}
