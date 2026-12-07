"use client";

// ─── StrategyCards (DESKTBL v1) — bảng dữ liệu mono kiểu /desk ──────────────
// Bỏ hết card: 1 bảng dày đặc, hàng ~24px, font mono 10px, border-white/10,
// bg-black/75 — giống hệt time&sales của /desk. Cột:
//   # | STRATEGY | STATUS | PNL | WR | C/O | ACTION
// LOGIC GIỮ NGUYÊN 0.2.98: arena/engine poll, cap từ useCapital, toggleBook
// POST sync riêng, advice heuristic, Auto-Flip switch, LIVE mirror.

import { useCallback, useEffect, useRef, useState } from "react";
import { t, type Lang } from "@/lib/i18n";
import { useCapital } from "@/components/auto/metric-tiles";
import type { BookStats, EquityPoint } from "@/lib/arena";

interface ArenaLite {
  a: BookStats;
  b: BookStats;
  c: BookStats;
  live: { on: boolean; nClosed: number; nOpen: number; wr: number; netRoi: number };
  aEquity?: EquityPoint[];
  bEquity?: EquityPoint[];
  cEquity?: EquityPoint[];
}

interface EngineLite {
  cfg: { on: boolean };
  books?: { a: boolean; c: boolean; d?: boolean };
  live?: { on: boolean; confirmedAt: number | null; keys: boolean };
  wyckoff?: { breadth: number | null; status: string; tickAt: number };
}

interface Props {
  lang: Lang;
  cfgOn: boolean;
  /** patch cfg bat ky (autoFlip...) — same nguon patchCfg of trang */
  onCfgPatch: (patch: Record<string, unknown>) => void;
  /** bat/tat book B (cfg.on) — dung cho nut START/STOP hang B */
  onCfgToggle: (on: boolean) => void;
  books: { a: boolean; c: boolean; d: boolean };
  onToggleBooks: (patch: { a?: boolean; c?: boolean }) => void;
  onPushToast: (toast: { kind: "entry" | "flip" | "error" | "wy" | "xgb"; text: string }) => void;
}

const num = (x: number | null | undefined, d = 1): string => (x == null ? "—" : String(Math.round(x * 10 ** d) / 10 ** d));

/** De xuat chien luoc — heuristic thuan tu so that (giu nguyen 0.2.97). */
export function strategyAdvice(
  books: Array<{ id: "a" | "b" | "c"; s: BookStats }>,
): Array<{ id: "a" | "b" | "c"; action: "on" | "off" | "hold"; reason: string }> {
  const active = books.filter((b) => b.s.nClosed >= 3);
  const out: Array<{ id: "a" | "b" | "c"; action: "on" | "off" | "hold"; reason: string }> = books.map((b) => ({ id: b.id, action: "hold", reason: "" }));
  for (const b of active) {
    const idx = out.findIndex((o) => o.id === b.id);
    if (b.s.netRoi <= -10 && b.s.wr < 35) {
      out[idx] = { id: b.id, action: "off", reason: `net ${num(b.s.netRoi)}% · WR ${num(b.s.wr)}% — paused so other books can run` };
    } else if (b.s.netRoi >= 5 && b.s.wr >= 40) {
      out[idx] = { id: b.id, action: "on", reason: `net +${num(b.s.netRoi)}% · WR ${num(b.s.wr)}% over ${b.s.nClosed} trades` };
    }
  }
  const ons = out.filter((o) => o.action === "on");
  if (ons.length > 1) {
    const best = books.filter((b) => ons.some((o) => o.id === b.id)).sort((x, y) => y.s.netRoi - x.s.netRoi)[0];
    for (const o of out) {
      if (o.action === "on" && o.id !== best.id) {
        o.action = "hold";
        o.reason = "";
      }
    }
  }
  return out;
}

interface RowSpec {
  id: "a" | "b" | "c" | "d";
  letter: string;
  name: string;
  sub: string;
  dot: string;
}

const ROW_COLS = "grid grid-cols-[20px_minmax(0,1fr)_92px_76px_46px_46px_70px] items-center gap-x-2";

export function StrategyCards({ lang, cfgOn, onCfgPatch, onCfgToggle, books, onToggleBooks, onPushToast }: Props) {
  const [arena, setArena] = useState<ArenaLite | null>(null);
  const [eng, setEng] = useState<EngineLite | null>(null);
  const cap = useCapital(arena?.live?.on ? "live" : "dry");
  const aliveRef = useRef(true);
  const toastRef = useRef(onPushToast);
  useEffect(() => {
    toastRef.current = onPushToast;
  }, [onPushToast]);

  useEffect(() => {
    aliveRef.current = true;
    const loadArena = async (): Promise<void> => {
      try {
        const res = await fetch("/api/arena", { cache: "no-store" });
        if (res.ok && aliveRef.current) setArena((await res.json()) as ArenaLite);
      } catch {
        /* giu old */
      }
    };
    const loadEng = async (): Promise<void> => {
      try {
        const res = await fetch("/api/engine", { cache: "no-store" });
        if (res.ok && aliveRef.current) setEng((await res.json()) as EngineLite);
      } catch {
        /* giu old */
      }
    };
    void loadArena();
    void loadEng();
    const a = window.setInterval(() => void loadArena(), 45_000);
    const e = window.setInterval(() => void loadEng(), 5_000);
    return () => {
      aliveRef.current = false;
      window.clearInterval(a);
      window.clearInterval(e);
    };
  }, []);

  const liveOn = eng?.live?.on === true;

  /** On/tat book — POST sync {books}; toast ket qua. (giu nguyen 0.2.98) */
  const toggleBook = useCallback(
    async (patch: { a?: boolean; c?: boolean; d?: boolean }) => {
      onToggleBooks(patch);
      try {
        const res = await fetch("/api/engine", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync", books: { ...books, ...patch } }),
        });
        if (!res.ok) toastRef.current({ kind: "error", text: t(lang, "strat.syncFail") });
      } catch {
        toastRef.current({ kind: "error", text: t(lang, "strat.syncFail") });
      }
    },
    [books, onToggleBooks, lang],
  );

  const statsOf = (id: "a" | "b" | "c" | "d"): BookStats | null => {
    if (!arena) return null;
    const byKey: Record<string, BookStats | undefined> = { a: arena.a, b: arena.b, c: arena.c };
    return byKey[id] ?? null;
  };
  const advice = arena ? strategyAdvice([{ id: "a", s: arena.a }, { id: "b", s: arena.b }, { id: "c", s: arena.c }]) : [];

  // DESKTBL — 4 hàng A/B/C/D, chỉ còn data, không icon/sparkline
  const ROWS: RowSpec[] = [
    { id: "a", letter: "A", name: t(lang, "strat.a.name"), sub: t(lang, "strat.a.sub"), dot: "text-amber-400" },
    { id: "b", letter: "B", name: t(lang, "strat.b.name"), sub: t(lang, "strat.b.sub"), dot: "text-cyan-400" },
    { id: "c", letter: "C", name: t(lang, "strat.c.name"), sub: t(lang, "strat.c.sub"), dot: "text-violet-400" },
    { id: "d", letter: "D", name: t(lang, "strat.d.name"), sub: t(lang, "strat.d.sub"), dot: "text-teal-400" },
  ];

  /** trang thai each book: on → "● ON"; off → "○ STANDBY" */
  const isOn = (id: "a" | "b" | "c" | "d"): boolean => {
    if (id === "b") return cfgOn || liveOn;
    if (id === "d") return ((books as Record<string, boolean | undefined>).d ?? true) === true;
    return (books as Record<string, boolean | undefined>)[id] === true;
  };

  const adviceMap = new Map(advice.map((x) => [x.id, x]));

  return (
    <section
      aria-label="Strategy status"
      className="overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_22px_rgba(0,0,0,0.6)]"
    >
      {/* header bar kiểu /desk */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          strategy status · 4 books
        </span>
        <span className="flex shrink-0 items-center gap-2.5">
          {liveOn && (
            <span className="rounded bg-emerald-400/15 px-1 py-px text-[8px] font-bold tracking-[0.14em] text-emerald-400">LIVE</span>
          )}
          <span className="flex items-center gap-1.5 text-[8.5px] tracking-[0.16em] text-zinc-500">
            AUTO-FLIP
            <AutoFlipSwitch lang={lang} onCfgPatch={onCfgPatch} />
          </span>
        </span>
      </div>

      {/* hàng tiêu đề cột */}
      <div className={`${ROW_COLS} shrink-0 border-b border-white/5 px-2 py-[3px] text-[8px] tracking-[0.14em] text-zinc-600`}>
        <span>#</span>
        <span>STRATEGY</span>
        <span>STATUS</span>
        <span className="text-right">PNL</span>
        <span className="text-right">WR</span>
        <span className="text-right">C/O</span>
        <span className="text-right">ACTION</span>
      </div>

      {ROWS.map((row) => {
        const st = statsOf(row.id);
        const on = isOn(row.id);
        const bk = cap?.books?.[row.id.toUpperCase() as "A" | "B" | "C" | "D"];
        const adv = adviceMap.get(row.id as "a" | "b" | "c");
        return (
          <div key={row.id}>
            <div className={`${ROW_COLS} border-b border-white/5 px-2 py-1 text-[10px] leading-4 odd:bg-white/[0.015]`}>
              <span className={`shrink-0 font-mono text-[10px] font-bold ${row.dot}`}>{row.letter}</span>
              <span className="min-w-0 truncate text-zinc-300" title={row.sub}>
                {row.name}
                {row.id === "c" && eng?.wyckoff?.status && (
                  <span className="ml-1.5 text-[9px] text-zinc-600">
                    {eng.wyckoff.breadth != null ? `breadth ${num(eng.wyckoff.breadth, 0)}% · ` : ""}
                    {eng.wyckoff.status}
                  </span>
                )}
              </span>
              <span className="shrink-0 font-mono text-[9.5px]">
                {on ? (
                  <span className="flex items-center gap-1 text-emerald-400">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" aria-hidden />
                    ON
                  </span>
                ) : (
                  <span className="text-amber-500/80">○ STANDBY</span>
                )}
              </span>
              <span className={`shrink-0 text-right font-mono tabular-nums ${bk?.pnlUsd == null ? "text-zinc-600" : bk.pnlUsd >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                {bk?.pnlUsd == null ? "—" : `${bk.pnlUsd >= 0 ? "+" : "−"}$${Math.abs(bk.pnlUsd).toFixed(2)}`}
              </span>
              <span className="shrink-0 text-right font-mono tabular-nums text-zinc-300">{bk?.wr != null ? `${num(bk.wr)}%` : "—"}</span>
              <span className="shrink-0 text-right font-mono tabular-nums text-zinc-400">{st ? `${st.nClosed}/${st.nOpen}` : "0/0"}</span>
              <span className="flex shrink-0 items-center justify-end">
                {row.id === "b" ? (
                  <button
                    type="button"
                    onClick={() => onCfgToggle(!cfgOn)}
                    className={`rounded border px-1.5 py-px text-[9px] font-bold tracking-wider ${
                      cfgOn
                        ? "border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                    }`}
                  >
                    {cfgOn ? t(lang, "auto.stop") : t(lang, "auto.start")}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void toggleBook({ [row.id]: !on } as { a?: boolean; c?: boolean })}
                    className={`rounded border px-1.5 py-px text-[9px] font-bold tracking-wider ${
                      on
                        ? "border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                    }`}
                  >
                    {on ? t(lang, "auto.stop") : t(lang, "auto.start")}
                  </button>
                )}
              </span>
            </div>
            {adv && adv.action !== "hold" && (
              <div className="border-b border-white/5 bg-white/[0.015] px-2 py-[2px] text-[9px] leading-[13px]">
                <span className={adv.action === "on" ? "text-emerald-400" : "text-rose-400"}>
                  {adv.action === "on" ? "▲ advice: on" : "▼ advice: off"}
                </span>
                <span className="ml-1.5 text-zinc-500">{adv.reason}</span>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** Switch Auto-Flip nhỏ — giữ nguyên logic poll/patch 15s. */
function AutoFlipSwitch({ lang, onCfgPatch }: { lang: Lang; onCfgPatch: (patch: Record<string, unknown>) => void }) {
  const [on, setOn] = useState<boolean | null>(null);
  const patchedAtRef = useRef(0);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/engine", { cache: "no-store" });
        if (!res.ok || !alive) return;
        const j = (await res.json()) as { cfg?: { autoFlip?: boolean } };
        if (alive && typeof j.cfg?.autoFlip === "boolean") {
          if (Date.now() - patchedAtRef.current < 15_000) return; // vua bam — giu lua chon user
          setOn(j.cfg.autoFlip);
        }
      } catch {
        /* giu old */
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 10_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);
  const cur = on === true;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={cur}
      aria-label="Auto-Flip"
      title={t(lang, "auto.flip.tip", { s: 0, a: "0", c: "0" })}
      onClick={() => {
        const next = !cur;
        patchedAtRef.current = Date.now();
        setOn(next);
        onCfgPatch({ autoFlip: next });
      }}
      className={`relative h-[14px] w-[26px] rounded-full transition-colors ${cur ? "bg-emerald-500" : "bg-zinc-700"}`}
    >
      <span className={`absolute top-[2px] h-[10px] w-[10px] rounded-full bg-white transition-all ${cur ? "left-[14px]" : "left-[2px]"}`} />
    </button>
  );
}
