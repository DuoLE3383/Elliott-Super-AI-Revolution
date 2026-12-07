import { useEffect, useState } from "react";

function GateTicker() {
  const [g, setG] = useState<any>(null);
  useEffect(() => {
    let active = true;
    const fetchStatus = async () => {
      try {
        const response = await fetch("/api/engine", { cache: "no-store" });
        const data = await response.json();
        if (active) setG(data);
      } catch {
        // CycleStatus below exposes status polling failures to the user.
      }
    };
    void fetchStatus();
    const id = window.setInterval(() => void fetchStatus(), 30_000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);
  const pass = g?.lastGatePass;
  const block = g?.lastGateBlock;
  const format = (value: any, label: string) =>
    value
      ? `${label}: ${value.symbol} ${value.interval} ${value.side} · Score ${Number(value.score ?? 0).toFixed(2)} · Gate ${value.gate} ${value.gateName} · ${new Date(value.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`
      : "";
  const line = [format(pass, "Inverse gate PASS"), format(block, "Inverse gate BLOCK")].filter(Boolean).join("  ·  ");
  if (!line) return null;
  return null;
}

type RecentTrade = {
  symbol?: string;
  interval?: string;
  side?: string;
  status?: string;
  entryTime?: string | number | Date;
  createdAt?: string | number | Date;
};

type EngineStatusSnapshot = {
  cycle?: { nextAt?: number; status?: string };
  statusLog?: { at: number; status: string; kind: "blocked" | "status" }[];
};

function CycleStatus({ trades }: { trades: RecentTrade[] }) {
  const [snapshot, setSnapshot] = useState<EngineStatusSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const response = await fetch("/api/engine", { cache: "no-store" });
        if (!response.ok) throw new Error(`Engine status request failed: ${response.status}`);
        const data = (await response.json()) as EngineStatusSnapshot;
        if (active) {
          setSnapshot(data);
          setLoadError(null);
        }
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : "Engine status request failed");
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 5000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);
  const cycle = snapshot?.cycle;
  const message = loadError
    ? `Engine status unavailable: ${loadError}`
    : !cycle
      ? "Cycle: waiting for engine..."
      : `Next cycle in ${cycle.nextAt ? Math.max(0, Math.round((cycle.nextAt - Date.now()) / 60000)) : 0}m - ${cycle.status ?? "waiting"}`;
  const formatTime = (value: string | number | Date | undefined) => {
    if (value === undefined) return "--:--";
    const timestamp = new Date(value).getTime();
    return Number.isFinite(timestamp)
      ? new Date(timestamp).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
      : "--:--";
  };
  const recentOpens = [...(Array.isArray(trades) ? trades : [])]
    .filter((trade) => trade.symbol && (trade.entryTime || trade.createdAt))
    .sort((a, b) => new Date(b.entryTime ?? b.createdAt!).getTime() - new Date(a.entryTime ?? a.createdAt!).getTime())
    .slice(0, 5);
  const statusLog = Array.isArray(snapshot?.statusLog) ? snapshot.statusLog : [];
  const recentBlocks = statusLog.filter((entry) => entry.kind === "blocked").slice(-5).reverse();
  const recentStatuses = statusLog.slice(-5).reverse();
  const labels = {
    opened: "5 most recently opened positions",
    blocked: "5 most recent blocks",
    log: "Status log",
    empty: "No activity yet",
  };
  return (
    <div className="border-b border-zinc-800 px-3 py-2">
      <div className="cycle-status-marquee overflow-hidden whitespace-nowrap font-mono text-[10px] text-zinc-500" role="status" aria-label={message}>
        <span aria-hidden="true">{message} &nbsp;·&nbsp; {message}</span>
      </div>
      <div className="mt-2 grid gap-3 text-[10px] text-zinc-400 sm:grid-cols-3">
        <section>
          <h3 className="mb-1 font-semibold text-zinc-300">{labels.opened}</h3>
          {recentOpens.length ? (
            <ul className="space-y-0.5">
              {recentOpens.map((trade, index) => (
                <li key={`${trade.symbol}-${trade.interval}-${trade.entryTime ?? trade.createdAt}-${index}`} className="truncate">
                  <span className="font-mono text-zinc-500">{formatTime(trade.entryTime ?? trade.createdAt)}</span>
                  {" "}{trade.symbol} {trade.interval} {trade.side}
                  <span className="ml-1 text-zinc-500">{trade.status?.toUpperCase() ?? "OPEN"}</span>
                </li>
              ))}
            </ul>
          ) : <p>{labels.empty}</p>}
        </section>
        <section>
          <h3 className="mb-1 font-semibold text-zinc-300">{labels.blocked}</h3>
          {recentBlocks.length ? (
            <ul className="space-y-0.5">
              {recentBlocks.map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="truncate" title={entry.status}>
                  <span className="font-mono text-zinc-500">{formatTime(entry.at)}</span>{" "}{entry.status}
                </li>
              ))}
            </ul>
          ) : <p>{labels.empty}</p>}
        </section>
        <section>
          <h3 className="mb-1 font-semibold text-zinc-300">{labels.log}</h3>
          {recentStatuses.length ? (
            <ul className="space-y-0.5">
              {recentStatuses.map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="truncate" title={entry.status}>
                  <span className="font-mono text-zinc-500">{formatTime(entry.at)}</span>{" "}{entry.status}
                </li>
              ))}
            </ul>
          ) : <p>{labels.empty}</p>}
        </section>
      </div>
    </div>
  );
}

export { CycleStatus, GateTicker };
