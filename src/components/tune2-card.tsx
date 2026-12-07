"use client";

// ─── Tune2Card (DESKTBL v1) — Level-2 tune thành bảng mono kiểu /desk ────────
// Bỏ hết card/icon/gradient: 1 bảng dày đặc, hàng ~24px, cột:
//   # | STRATEGY | RR | FLOOR | REC | (apply/dismiss)
// Header bar giữ: số trades · updated · Recompute. Footer 1 dòng:
// RR range · Floor range · Priority.
// LOGIC GIỮ NGUYÊN 0.3.0: GET/POST /api/tune2, apply book B → onBcfgApplied.

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { t, type Lang } from "@/lib/i18n";
import { TUNE2_MIN_N, type BookId, type Tune2Cur, type Tune2Item, type Tune2Stats } from "@/lib/tune2-types";

interface Tune2Response {
  ok: boolean;
  computedAt: string;
  books: Record<BookId, Tune2Stats | null>;
  items: Tune2Item[];
  current: Record<BookId, Tune2Cur>;
  applied?: number;
  cfgPatch?: Record<string, number>;
  note?: string;
  error?: string;
}

interface Props {
  lang: Lang;
  /** book B ap floor xong → trang cha patch cfg (localStorage + sync) khop engine */
  onBcfgApplied?: (patch: Record<string, number>) => void;
  pushToast: (toast: { kind: "entry" | "flip" | "error" | "warn" | "wy" | "xgb"; text: string }) => void;
}

const num = (v: number | undefined, d = 2): string => (v == null || !Number.isFinite(v) ? "—" : String(Math.round(v * 10 ** d) / 10 ** d));

const BOOK_META: Record<string, { letter: string; nameKey: string; dot: string }> = {
  a: { letter: "A", nameKey: "strat.a.name", dot: "text-amber-400" },
  b: { letter: "B", nameKey: "strat.b.name", dot: "text-cyan-400" },
  c: { letter: "C", nameKey: "strat.c.name", dot: "text-violet-400" },
  d: { letter: "D", nameKey: "strat.d.name", dot: "text-teal-400" },
};

const ROW_COLS = "grid grid-cols-[20px_minmax(0,1fr)_54px_54px_96px_52px] items-center gap-x-2";

export function Tune2Card({ lang, onBcfgApplied, pushToast }: Props) {
  const [data, setData] = useState<Tune2Response | null>(null);
  const [busy, setBusy] = useState<"refresh" | BookId | null>(null);
  const aliveRef = useRef(true);
  const toastRef = useRef(pushToast);
  const bcfgRef = useRef(onBcfgApplied);
  useEffect(() => {
    toastRef.current = pushToast;
    bcfgRef.current = onBcfgApplied;
  }, [pushToast, onBcfgApplied]);

  const load = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch("/api/tune2", { cache: "no-store" });
      const j = (await res.json()) as Tune2Response;
      if (aliveRef.current && res.ok && j.ok) setData(j);
    } catch {
      /* giu old */
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    const initial = window.setTimeout(() => void load(), 0);
    const id = window.setInterval(() => void load(), 60_000);
    return () => {
      aliveRef.current = false;
      window.clearTimeout(initial);
      window.clearInterval(id);
    };
  }, [load]);

  const post = useCallback(async (body: Record<string, unknown>, busyId: "refresh" | BookId): Promise<void> => {
    setBusy(busyId);
    try {
      const res = await fetch("/api/tune2", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await res.json()) as Tune2Response;
      if (res.ok && j.ok) {
        setData(j);
        if (busyId !== "refresh") {
          toastRef.current({ kind: "xgb", text: j.note ?? t(lang, "tune2.title") });
          if (j.cfgPatch && Object.keys(j.cfgPatch).length > 0) bcfgRef.current?.(j.cfgPatch);
        }
      } else {
        toastRef.current({ kind: "error", text: j.error ?? t(lang, "tune2.fail") });
      }
    } catch {
      toastRef.current({ kind: "error", text: t(lang, "tune2.fail") });
    } finally {
      setBusy(null);
    }
  }, [lang]);

  const itemsOf = (book: BookId): Tune2Item[] => data?.items.filter((i) => i.book === book) ?? [];
  const pendingOf = (book: BookId): number => itemsOf(book).filter((i) => i.status === "pending").length;

  // tong trades already close of cac book has du lieu tune2 (a/b/c)
  const totalTrades = data ? (["a", "b", "c", "d"] as BookId[]).reduce((s, b) => s + (data.books[b]?.n ?? 0), 0) : 0;
  const enoughData = totalTrades >= TUNE2_MIN_N;

  // dai RR / floor current hanh (skip book not yet has so)
  const curVals = data ? (["a", "b", "c", "d"] as BookId[]).map((b) => data.current[b]) : [];
  const rrs = curVals.map((c) => c?.rr).filter((v) => Number.isFinite(v) && v > 0);
  const floors = curVals.map((c) => c?.floor).filter((v) => Number.isFinite(v) && v > 0);
  const rrRange = rrs.length ? `${num(Math.min(...rrs))} – ${num(Math.max(...rrs))}` : "—";
  const floorRange = floors.length ? `${num(Math.min(...floors))} – ${num(Math.max(...floors))}` : "—";

  // book uu tien = book has de xuat pending — that, not bia
  const priorityBooks = data ? (["a", "b", "c", "d"] as BookId[]).filter((b) => pendingOf(b) > 0) : [];

  const updatedAt = data
    ? new Date(data.computedAt).toLocaleString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
      })
    : null;

  return (
    <section
      aria-label="Level-2 tune"
      className="overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_22px_rgba(0,0,0,0.6)]"
    >
      {/* header bar kiểu /desk */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          level-2 tune · rr / quality floor
        </span>
        <span className="flex shrink-0 items-center gap-2.5">
          <span className="font-mono text-[8.5px] tracking-[0.14em] text-zinc-500">
            {totalTrades > 0 ? `${totalTrades.toLocaleString("en-US")} TRADES` : "NO DATA"}
            {updatedAt ? ` · ${updatedAt}` : ""}
          </span>
          <button
            type="button"
            disabled={busy != null}
            onClick={() => void post({ action: "refresh" }, "refresh")}
            className="flex items-center gap-1 rounded border border-white/15 bg-white/[0.04] px-1.5 py-px text-[9px] font-bold tracking-wider text-zinc-300 hover:bg-white/[0.08] disabled:opacity-40"
          >
            <RefreshCw className={`h-2.5 w-2.5 ${busy === "refresh" ? "animate-spin" : ""}`} />
            {busy === "refresh" ? t(lang, "tune2.refreshing") : "RECOMPUTE"}
          </button>
        </span>
      </div>

      {/* hàng tiêu đề cột */}
      <div className={`${ROW_COLS} shrink-0 border-b border-white/5 px-2 py-[3px] text-[8px] tracking-[0.14em] text-zinc-600`}>
        <span>#</span>
        <span>STRATEGY</span>
        <span className="text-right">RR</span>
        <span className="text-right">FLOOR</span>
        <span>REC</span>
        <span className="text-right">SET</span>
      </div>

      {(["a", "b", "c", "d"] as const).map((book) => {
        const meta = BOOK_META[book];
        const cur = data?.current[book];
        const stats = data?.books[book] ?? null;
        const pending = pendingOf(book);
        const rec: "keep" | "up" | "wait" = !stats || (stats.n ?? 0) < TUNE2_MIN_N ? "wait" : pending > 0 ? "up" : "keep";
        return (
          <div key={book} className={`${ROW_COLS} border-b border-white/5 px-2 py-1 text-[10px] leading-4 odd:bg-white/[0.015]`}>
            <span className={`shrink-0 font-mono text-[10px] font-bold ${meta.dot}`}>{meta.letter}</span>
            <span className="min-w-0 truncate text-zinc-300">{t(lang, meta.nameKey)}</span>
            <span className="shrink-0 text-right font-mono tabular-nums text-zinc-100">{num(cur?.rr)}</span>
            <span className="shrink-0 text-right font-mono tabular-nums text-zinc-100">{num(cur?.floor)}</span>
            <span className="min-w-0 truncate font-mono text-[9.5px]">
              {rec === "keep" && <span className="text-emerald-400">keep</span>}
              {rec === "up" && <span className="text-cyan-300">slightly up</span>}
              {rec === "wait" && <span className="text-zinc-600">waiting…</span>}
            </span>
            <span className="flex shrink-0 items-center justify-end gap-1">
              {pending > 0 ? (
                <>
                  <button
                    type="button"
                    disabled={busy != null}
                    onClick={() => void post({ action: "apply", book }, book)}
                    className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1 py-px text-[9px] font-bold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                    title={t(lang, "tune2.apply")}
                  >
                    {busy === book ? "…" : "✓"}
                  </button>
                  <button
                    type="button"
                    disabled={busy != null}
                    onClick={() => void post({ action: "dismiss", book }, book)}
                    className="rounded border border-white/15 px-1 py-px text-[9px] font-bold text-zinc-400 hover:bg-white/[0.08] disabled:opacity-40"
                    title={t(lang, "tune2.dismiss")}
                  >
                    ✕
                  </button>
                </>
              ) : (
                <span className="text-zinc-700">—</span>
              )}
            </span>
          </div>
        );
      })}

      {/* footer 1 dòng: đủ dữ liệu + insight */}
      <div className="shrink-0 px-2 py-1 text-[9px] leading-[13px] text-zinc-500">
        <span className={enoughData ? "text-emerald-400" : ""}>
          {enoughData ? `✓ ${t(lang, "tune2.enough")}` : t(lang, "tune2.noData", { min: TUNE2_MIN_N, n: totalTrades })}
        </span>
        <span className="ml-2 font-mono">
          RR {rrRange} · FLOOR {floorRange} · PRIORITY{" "}
          {priorityBooks.length > 0 ? (
            <span className="text-cyan-300">{priorityBooks.map((b) => BOOK_META[b].letter).join(",")}</span>
          ) : (
            "—"
          )}
          {priorityBooks.length > 0 && (
            <span className="text-zinc-600">
              {" "}
              ({priorityBooks.map((b) => `${BOOK_META[b].letter}:${pendingOf(b)}× ${t(lang, "tune2.pending")}`).join(" · ")})
            </span>
          )}
        </span>
      </div>
    </section>
  );
}
