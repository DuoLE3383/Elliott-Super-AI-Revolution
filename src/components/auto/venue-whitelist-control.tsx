"use client";
import { useEffect, useState } from "react";

type Venue = "binance" | "bybit" | "okx" | "mexc";
const VENUES: Venue[] = ["binance", "bybit", "okx", "mexc"];
type Status = { scanVenue: Venue; topN: number; counts: Record<Venue, number> };

export function VenueWhitelistControl() {
  const [st, setSt] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = async () => {
    const r = await fetch("/api/venue-whitelist", { cache: "no-store" });
    const j = await r.json().catch(() => null);
    if (j?.ok) setSt(j);
  };
  useEffect(() => { void load(); }, []);

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    setMsg("");
    try {
      const r = await fetch("/api/venue-whitelist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => null);
      if (j?.ok) {
        setSt(j);
        if (j.count != null) setMsg("added " + j.count + " pairs");
      } else {
        setMsg(j?.error ?? "failed");
      }
    } finally {
      setBusy(false);
    }
  };

  if (!st) return null;
  return (
    <div className="flex items-center gap-1.5 text-[10px]">
      {VENUES.map((v) => (
        <button
          key={v}
          disabled={busy}
          onClick={() => void post({ action: "setScanVenue", venue: v })}
          className={"rounded border px-2 py-1 font-bold " + (st.scanVenue === v ? "border-emerald-500 text-emerald-300" : "border-white/15 text-zinc-400")}
        >
          {v.toUpperCase()} <span className="text-zinc-500">{st.counts[v] ?? 0}</span>
        </button>
      ))}
      <button
        disabled={busy}
        onClick={() => void post({ action: "addAll", venue: st.scanVenue })}
        className="rounded border border-sky-500/60 px-2 py-1 font-bold text-sky-300"
      >
        {busy ? "…" : "Add all"}
      </button>
      <button
        disabled={busy}
        onClick={() => void post({ action: "clear", venue: st.scanVenue })}
        className="rounded border border-white/15 px-2 py-1 text-zinc-400"
      >
        Clear
      </button>
      <label className="flex items-center gap-1 text-zinc-400">
        top
        <input
          type="number"
          min={10}
          max={300}
          defaultValue={st.topN}
          onBlur={(e) => void post({ action: "setTopN", n: Number(e.target.value) })}
          className="w-14 rounded border border-white/15 bg-black/60 px-1 py-0.5 text-zinc-200"
        />
      </label>
      {msg && <span className="text-zinc-500">{msg}</span>}
    </div>
  );
}
