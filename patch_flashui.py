#!/usr/bin/env python3
# patch_flashui.py - FLASH panel tren /desk: chip amber o header + overlay
# ON/OFF toggle, open positions, kill-switch expectancy 20 lenh.
# Giong pattern AutodevBox. Chi sua client UI, khong dong vao server.
# Idempotent: chay nhieu lan khong loi. Backup .bak_flashui.
import os, shutil, sys

TAG = "flashui"
COMP_PATH = os.path.join("src", "components", "desk", "flash-box.tsx")
PAGE_PATH = os.path.join("src", "app", "desk", "page.tsx")

COMPONENT = r'''"use client";
// ─── FLASH box — flash autotrade switch + live state (desk header chip) ────
// Amber chip next to AUTO-DEV. Opens an overlay panel with:
//   • ON/OFF toggle (POST /api/flash {on})
//   • open flash positions + recent closed count
//   • kill-switch gauge — rolling 20-trade expectancy, <= 0 arms auto-off
// The overlay keeps the single-screen 8-agent desk layout untouched.

import { useCallback, useEffect, useRef, useState } from "react";

interface FlashStateLite {
  on: boolean;
  open: number;
  openRows: Record<string, unknown>[];
  recentClosed: number;
  recent20Expectancy: number | null;
  autoOff?: string | null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function rowSym(r: Record<string, unknown>): string {
  return str(r.symbol) || str(r.sym) || "?";
}
function rowSide(r: Record<string, unknown>): string {
  const s = str(r.side).toUpperCase();
  return s === "LONG" || s === "SHORT" ? s : "?";
}
function rowPct(r: Record<string, unknown>): number | null {
  for (const k of ["pnlPct", "roePct", "movePct", "pnl"]) {
    const v = num(r[k]);
    if (v !== null) return v;
  }
  return null;
}

function expectancyLabel(e: number | null): { text: string; cls: string } {
  if (e === null) return { text: "n<20 (chua du)", cls: "text-zinc-400" };
  if (e <= 0) return { text: `${e.toFixed(2)}% — KILL-SWITCH ARMED`, cls: "text-red-400 font-bold" };
  return { text: `+${e.toFixed(2)}%`, cls: "text-emerald-400" };
}

export function FlashBox() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<FlashStateLite | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/flash", { cache: "no-store" });
      if (r.ok) setState((await r.json()) as FlashStateLite);
    } catch { /* desk offline — keep the last snapshot */ }
  }, []);

  useEffect(() => {
    void load();
    timer.current = setInterval(() => void load(), 10_000);
    return () => { if (timer.current) clearInterval(timer.current); };
  }, [load]);

  const toggle = async () => {
    if (busy || !state) return;
    setBusy(true);
    setMsg(null);
    const next = !state.on;
    try {
      const r = await fetch("/api/flash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ on: next }),
      });
      const j = (await r.json()) as { ok?: boolean; on?: boolean; autoOff?: string | null; error?: string };
      if (j.ok) {
        setMsg({
          kind: "ok",
          text: j.on
            ? "FLASH ON — officer fail-closed, kill-switch 20 lenh"
            : "FLASH OFF",
        });
      } else {
        setMsg({ kind: "err", text: j.error ?? "flash rejected" });
      }
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "network error" });
    } finally {
      setBusy(false);
      void load();
    }
  };

  const dot = !state ? "bg-zinc-500" : state.on ? "bg-amber-400 pulse-dot" : "bg-red-400";
  const exp = expectancyLabel(state?.recent20Expectancy ?? null);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 rounded-sm border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-amber-300 transition-colors hover:bg-amber-400/20"
        title="FLASH — fast tick autotrade, officer position-risk veto, kill-switch expectancy"
        aria-expanded={open}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
        FLASH
      </button>

      {open && (
        <div
          className="absolute right-0 top-8 z-50 w-[320px] rounded-md border border-amber-400/25 bg-black/90 font-mono text-[10px] text-zinc-300 shadow-[0_8px_30px_rgba(0,0,0,0.6)] backdrop-blur-md"
          role="dialog"
          aria-label="FLASH panel"
        >
          {/* header row */}
          <div className="flex items-center justify-between border-b border-white/10 px-2.5 py-1.5">
            <span className="tracking-[0.16em] text-amber-300">FLASH AUTOTRADE</span>
            <button onClick={() => setOpen(false)} className="text-zinc-500 hover:text-zinc-200" aria-label="close panel">✕</button>
          </div>

          {/* status grid */}
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 px-2.5 py-2 text-zinc-400">
            <div>
              <span className="tracking-[0.14em] text-zinc-500">ENGINE</span>{" "}
              <span className={state ? (state.on ? "font-bold text-emerald-400" : "font-bold text-red-400") : ""}>
                {state ? (state.on ? "ON" : "OFF") : "…"}
              </span>
            </div>
            <div>
              <span className="tracking-[0.14em] text-zinc-500">OPEN</span>{" "}
              <span className="font-bold text-zinc-100">{state?.open ?? "…"}</span>
            </div>
            <div>
              <span className="tracking-[0.14em] text-zinc-500">CLOSED 20m</span>{" "}
              <span className="font-bold text-zinc-100">{state?.recentClosed ?? "…"}</span>
            </div>
            <div className="truncate">
              <span className="tracking-[0.14em] text-zinc-500">OFFICER</span>{" "}
              <span className="text-zinc-300">fail-closed</span>
            </div>
            <div className="col-span-2">
              <span className="tracking-[0.14em] text-zinc-500">EXPECTANCY 20</span>{" "}
              <span className={exp.cls}>{state ? exp.text : "…"}</span>
            </div>
            {state?.autoOff && (
              <div className="col-span-2 text-red-400/90">AUTO-OFF: {state.autoOff}</div>
            )}
          </div>

          {/* open positions */}
          {state && state.openRows.length > 0 && (
            <div className="border-t border-white/10 px-2.5 py-2">
              <div className="mb-1 tracking-[0.14em] text-zinc-500">OPEN POSITIONS</div>
              <div className="space-y-0.5">
                {state.openRows.slice(0, 6).map((r, i) => {
                  const pct = rowPct(r);
                  return (
                    <div key={i} className="flex items-center justify-between text-zinc-300">
                      <span className="truncate">
                        {rowSym(r)}{" "}
                        <span className={rowSide(r) === "LONG" ? "text-emerald-400" : "text-red-400"}>
                          {rowSide(r)}
                        </span>
                      </span>
                      <span className={pct === null ? "text-zinc-500" : pct >= 0 ? "text-emerald-400" : "text-red-400"}>
                        {pct === null ? "—" : `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`}
                      </span>
                    </div>
                  );
                })}
                {state.openRows.length > 6 && (
                  <div className="text-zinc-600">+{state.openRows.length - 6} nua…</div>
                )}
              </div>
            </div>
          )}

          {/* toggle */}
          <div className="border-t border-white/10 px-2.5 py-2">
            <button
              onClick={() => void toggle()}
              disabled={busy || !state}
              className={`w-full rounded-sm border px-2 py-1.5 font-bold tracking-[0.14em] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                state?.on
                  ? "border-red-400/40 bg-red-400/15 text-red-200 hover:bg-red-400/25"
                  : "border-emerald-400/40 bg-emerald-400/15 text-emerald-200 hover:bg-emerald-400/25"
              }`}
            >
              {busy ? "SENDING…" : !state ? "LOADING…" : state.on ? "TURN FLASH OFF" : "TURN FLASH ON"}
            </button>
            {msg && (
              <div className={`mt-1.5 leading-relaxed ${msg.kind === "ok" ? "text-emerald-400" : "text-red-400"}`} role="status">
                {msg.text}
              </div>
            )}
            <div className="mt-1.5 text-zinc-600">
              Entry = mark price (TTL 3s) · Exit fill = fresh last · REFUTED khong bao gio vao lenh
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
'''

ANCHOR_IMPORT = 'import { AutodevBox } from "@/components/desk/autodev-box";'
NEW_IMPORT = ANCHOR_IMPORT + '\nimport { FlashBox } from "@/components/desk/flash-box";'
ANCHOR_CHIP = "            <AutodevBox />"
NEW_CHIP = "            <FlashBox />\n" + ANCHOR_CHIP

def main():
    changed = False

    if os.path.exists(COMP_PATH) and "FLASH box" in open(COMP_PATH, encoding="utf-8").read():
        print("da ton tai (flash-box.tsx) - bo qua ghi component.")
    else:
        os.makedirs(os.path.dirname(COMP_PATH), exist_ok=True)
        open(COMP_PATH, "w", encoding="utf-8").write(COMPONENT)
        print(f"+ tao component: {COMP_PATH}")
        changed = True

    if not os.path.exists(PAGE_PATH):
        print(f"KHONG THAY FILE: {PAGE_PATH}"); sys.exit(1)
    src = open(PAGE_PATH, encoding="utf-8").read()
    if "flash-box" in src:
        print("da ton tai (page import flash-box) - bo qua sua page.")
    else:
        if ANCHOR_IMPORT not in src:
            print("  [anchor fail import] grep -n 'AutodevBox' " + PAGE_PATH); sys.exit(2)
        if ANCHOR_CHIP not in src:
            print("  [anchor fail chip] grep -n 'AutodevBox' " + PAGE_PATH); sys.exit(2)
        bak = PAGE_PATH + ".bak_" + TAG
        shutil.copy2(PAGE_PATH, bak); print(f"  backup: {bak}")
        src = src.replace(ANCHOR_IMPORT, NEW_IMPORT, 1)
        src = src.replace(ANCHOR_CHIP, NEW_CHIP, 1)
        open(PAGE_PATH, "w", encoding="utf-8").write(src)
        print(f"+ chip FLASH vao header /desk: {PAGE_PATH}")
        changed = True

    if not changed:
        print("khong co gi thay doi - da ap dung truoc do.")
    print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
