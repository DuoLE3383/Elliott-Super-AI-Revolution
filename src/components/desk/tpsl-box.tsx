"use client";
// ─── TP/SL box — desk header chip (0.6.151) ───────────────────────────────────
// One box on /desk to set TP/SL with the SAME logic as /auto:
//   • tpMode "dyn"   → Dynamic (pair·time·vol): SL = ATR% × factor × time × vol,
//                      TP = SL × 1.4 — measured at entry (engine-side).
//   • tpMode "auto"  → Scan-time levels: the scan row's train-time ATR levels.
//   • tpMode "manual"→ fixed SL% / TP% inputs.
// Same single source as /auto: localStorage "utp.auto" via loadAutoConfig() /
// saveAutoConfig(), engine sync via POST /api/engine {action:"sync", cfg:{...}}.
// Only the four TP/SL fields are pushed (partial merge on the engine), and `on`
// is never sent — the desk box cannot start/stop the engine. /auto picks the
// same values up on its next load (shared localStorage key).

import { useCallback, useEffect, useRef, useState } from "react";
import {
  loadAutoConfig,
  saveAutoConfig,
  TP_MODES,
  type AutoConfig,
} from "@/lib/autotrade";

const MODE_LABEL: Record<AutoConfig["tpMode"], string> = {
  dyn: "Dynamic (pair·time·vol)",
  auto: "Scan-time levels",
  manual: "Manual",
};

const MODE_DESC: Record<AutoConfig["tpMode"], string> = {
  dyn: "SL = ATR% × factor × time × volume — measured AT ENTRY per pair, per moment. Quiet coin → tight stop; hot market → wide stop. TP = SL × 1.4.",
  auto: "SL/TP = the scan row's train-time ATR levels, captured when the scan fired for that pair.",
  manual: "Fixed % — SL/TP never move with market conditions. Applies to every new entry.",
};

const MODE_DOT: Record<AutoConfig["tpMode"], string> = {
  dyn: "bg-sky-400",
  auto: "bg-amber-400",
  manual: "bg-teal-400",
};

/** Fields this box owns — the only ones pushed to the engine (partial sync). */
type TpslFields = Pick<AutoConfig, "tpMode" | "slPct" | "tpPct" | "atrCoef">;

export function TpslBox() {
  const [open, setOpen] = useState(false);
  const [cfg, setCfg] = useState<AutoConfig | null>(null);
  const [sync, setSync] = useState<"idle" | "sending" | "ok" | "fail">("idle");
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cfgRef = useRef<AutoConfig | null>(null);
  const [slTxt, setSlTxt] = useState<string | null>(null);
  const [tpTxt, setTpTxt] = useState<string | null>(null);
  const [atrTxt, setAtrTxt] = useState<string | null>(null);

  // hydrate from localStorage after mount (client-only — same key as /auto)
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const c = loadAutoConfig();
        cfgRef.current = c;
        setCfg(c);
      } catch {
        setCfg(null);
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    return () => {
      if (syncTimer.current) clearTimeout(syncTimer.current);
    };
  }, []);

  const patch = useCallback((p: Partial<TpslFields>) => {
    // side effects stay OUT of the state updater (StrictMode-safe)
    const next: AutoConfig = { ...(cfgRef.current ?? loadAutoConfig()), ...p };
    cfgRef.current = next;
    setCfg(next);
    saveAutoConfig(next);
    // engine sync — only the TP/SL fields, debounced; `on` is never sent
    const fields: TpslFields = {
      tpMode: next.tpMode,
      slPct: next.slPct,
      tpPct: next.tpPct,
      atrCoef: next.atrCoef,
    };
    if (syncTimer.current) clearTimeout(syncTimer.current);
    setSync("sending");
    syncTimer.current = setTimeout(() => {
      void fetch("/api/engine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", cfg: fields }),
      })
        .then((r) => setSync(r.ok ? "ok" : "fail"))
        .catch(() => setSync("fail"));
    }, 500);
  }, []);

  const mode = cfg?.tpMode ?? "dyn";
  const rr = cfg && cfg.slPct > 0 ? cfg.tpPct / cfg.slPct : 0;

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 rounded-sm border border-teal-400/30 bg-teal-400/10 px-1.5 py-0.5 text-teal-300 transition-colors hover:bg-teal-400/20"
        title="TP/SL — entry stop/take-profit source (same logic as /auto)"
        aria-expanded={open}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${cfg ? MODE_DOT[mode] : "bg-zinc-500"}`} />
        TP/SL
      </button>

      {open && (
        <div
          className="absolute right-0 top-8 z-50 w-[330px] rounded-md border border-teal-400/25 bg-black/90 font-mono text-[10px] text-zinc-300 shadow-[0_8px_30px_rgba(0,0,0,0.6)] backdrop-blur-md"
          role="dialog"
          aria-label="TP/SL panel"
        >
          {/* header row */}
          <div className="flex items-center justify-between border-b border-white/10 px-2.5 py-1.5">
            <span className="tracking-[0.16em] text-teal-300">TP/SL · ENTRY CONFIG</span>
            <button onClick={() => setOpen(false)} className="text-zinc-500 hover:text-zinc-200" aria-label="close panel">✕</button>
          </div>

          {/* mode buttons — same look as /auto panel TP/SL tab */}
          <div className="px-2.5 py-2">
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="TP/SL source">
              <span className="mr-0.5 tracking-[0.14em] text-zinc-500">TP/SL</span>
              {TP_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => patch({ tpMode: m })}
                  className={`h-7 rounded-md border px-2 text-[11px] ${
                    mode === m
                      ? "border-teal-700 bg-teal-950/40 text-teal-300"
                      : "border-zinc-800 bg-zinc-950/40 text-zinc-400 hover:bg-zinc-800"
                  }`}
                >
                  {MODE_LABEL[m]}
                </button>
              ))}
            </div>
            <div className="mt-1.5 leading-relaxed text-zinc-500">{MODE_DESC[mode]}</div>

            {/* dyn → ATR factor input (same bounds as /auto) */}
            {mode === "dyn" && (
              <label className="mt-2 flex items-center gap-1.5 text-zinc-400">
                <span className="tracking-[0.14em] text-zinc-500">ATR FACTOR</span>
                <input
                  type="number"
                  min={0.5}
                  max={5}
                  step={0.1}
                  value={atrTxt ?? String(cfg?.atrCoef ?? 1.5)}
                  onChange={(e) => {
                    setAtrTxt(e.target.value);
                    const n = Number(e.target.value);
                    if (Number.isFinite(n) && n >= 0.5) patch({ atrCoef: Math.min(5, n) });
                  }}
                  onBlur={() => setAtrTxt(null)}
                  className="h-7 w-14 rounded-sm border border-sky-900/60 bg-zinc-950/60 px-1.5 font-mono text-[10px] text-sky-300 outline-none focus:border-sky-400/40"
                />
                ×
              </label>
            )}

            {/* manual → SL / TP inputs (same bounds as /auto) */}
            {mode === "manual" && (
              <div className="mt-2">
                <label className="flex items-center gap-1.5 text-zinc-400">
                  <span className="tracking-[0.14em] text-zinc-500">SL</span>
                  <input
                    type="number"
                    min={0.2}
                    max={20}
                    step={0.1}
                    value={slTxt ?? String(cfg?.slPct ?? 1)}
                    onChange={(e) => {
                      setSlTxt(e.target.value);
                      const n = Number(e.target.value);
                      if (Number.isFinite(n) && n >= 0.2) patch({ slPct: Math.min(20, n) });
                    }}
                    onBlur={() => setSlTxt(null)}
                    className="h-7 w-16 rounded-sm border border-rose-900/60 bg-zinc-950/60 px-1.5 font-mono text-[10px] text-rose-300 outline-none focus:border-rose-400/40"
                  />
                  <span className="tracking-[0.14em] text-zinc-500">TP</span>
                  <input
                    type="number"
                    min={0.2}
                    max={30}
                    step={0.1}
                    value={tpTxt ?? String(cfg?.tpPct ?? 1.5)}
                    onChange={(e) => {
                      setTpTxt(e.target.value);
                      const n = Number(e.target.value);
                      if (Number.isFinite(n) && n >= 0.2) patch({ tpPct: Math.min(30, n) });
                    }}
                    onBlur={() => setTpTxt(null)}
                    className="h-7 w-16 rounded-sm border border-emerald-900/60 bg-zinc-950/60 px-1.5 font-mono text-[10px] text-emerald-300 outline-none focus:border-emerald-400/40"
                  />
                  <span className="text-zinc-600">%</span>
                  <span className="ml-auto text-zinc-500" title="reward:risk on price move">
                    R:R 1:{rr > 0 ? rr.toFixed(2) : "—"}
                  </span>
                </label>
              </div>
            )}

            {mode === "auto" && cfg && (
              <div className="mt-2 text-zinc-500">
                Current manual fallback: SL {cfg.slPct}% / TP {cfg.tpPct}% (kept for pairs without scan levels)
              </div>
            )}
          </div>

          {/* footer — sync status */}
          <div className="flex items-center justify-between border-t border-white/10 px-2.5 py-1.5 text-zinc-500">
            <span>saved · same config as /auto</span>
            <span
              className={
                sync === "ok"
                  ? "text-emerald-400"
                  : sync === "fail"
                    ? "text-red-400"
                    : sync === "sending"
                      ? "text-amber-400"
                      : ""
              }
              role="status"
            >
              {sync === "ok"
                ? "engine synced"
                : sync === "fail"
                  ? "sync failed — retry a change"
                  : sync === "sending"
                    ? "syncing…"
                    : "local"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
