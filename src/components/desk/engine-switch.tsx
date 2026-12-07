"use client";

// EngineSwitch — compact START/STOP for the /desk header.
// Same action as /auto START ALL: one POST /api/engine sync (books A/C/D +
// cfg.on); STOP also turns the flash engine off (same safety as /auto).

import { useCallback, useEffect, useState } from "react";

export function EngineSwitch() {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/engine", { cache: "no-store" });
        if (!res.ok) return;
        const j = (await res.json()) as { cfg?: { on?: boolean } };
        if (alive) setOn(j.cfg?.on === true);
      } catch {
        /* keep last state */
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 15000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const setAll = useCallback(
    async (next: boolean) => {
      if (busy) return;
      setBusy(true);
      setOn(next);
      try {
        if (!next) {
          void fetch("/api/flash", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ on: false }),
          }).catch(() => undefined);
        }
        const res = await fetch("/api/engine", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync", books: { a: next, c: next, d: next }, cfg: { on: next }, on: next }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        setOn(!next);
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  const pill =
    "rounded-sm border px-1.5 py-0.5 text-[9px] font-bold tracking-widest transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
  return (
    <span className="flex items-center gap-1" title="Start/stop all engine books — same as /auto START ALL (stop also turns flash off)">
      <button
        type="button"
        onClick={() => void setAll(true)}
        disabled={busy || on}
        className={`${pill} ${on ? "border-emerald-400/40 bg-emerald-400/15 text-emerald-300" : "border-white/10 text-zinc-500 hover:border-emerald-400/40 hover:text-emerald-300"}`}
      >
        START
      </button>
      <button
        type="button"
        onClick={() => void setAll(false)}
        disabled={busy || !on}
        className={`${pill} ${!on ? "border-white/10 text-zinc-600" : "border-rose-400/40 bg-rose-400/10 text-rose-300 hover:bg-rose-400/20"}`}
      >
        STOP
      </button>
    </span>
  );
}
