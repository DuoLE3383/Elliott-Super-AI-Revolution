"use client";

// ─── AutoTopbar (v0.3.12) — header above of /auto redesign ────────────────────
// Theo mockup: pill "Binance API ✓ Connected" (click open/close the cau hinh
// BinanceApiCard ngay below), nhom Mode LIVE / DRY-RUN, pill Session Asia,
// nut START ALL (gradient xanh) / STOP ALL (gradient do), chuong thong bao.
// Trang thai Binance + LIVE fetch tu /api/binance-keys + /api/engine (poll 15s).

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Bell, ChevronDown, Globe, Play, ShieldCheck, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MetricInline } from "@/components/auto/metric-inline";
import { ExchangeConnect } from "@/components/exchange-connect"; // VENUE-ROUTE — connect 4 san giong /desk

interface BinanceStatus {
  configured: boolean;
  source: "store" | "env" | null;
  apiKeyMasked: string | null;
}

interface Props {
  /** engine live flag (LIVE that) */
  liveOn: boolean;
  /** book B dry-run in progress chay? (DRY-RUN pill sang when cfg.on) */
  dryOn: boolean;
  /** breadth Wyckoff — hien thi canh session when has */
  breadth: number | null;
  /** so canh bao in progress has (vd trade in progress open) — badge chuong, 0 = an */
  notifCount?: number;
  onStartAll: () => void;
  onStopAll: () => void;
  /** open/close the cau hinh Binance API ben below */
  onToggleApiCard: () => void;
  apiCardOpen: boolean;
  /** thong bao ket qua liveStart/liveStop len toast trang */
  onLiveNote?: (ok: boolean, note: string) => void;
}

export function AutoTopbar({ liveOn, dryOn, breadth, notifCount = 0, onStartAll, onStopAll, onToggleApiCard, apiCardOpen, onLiveNote }: Props) {
  const [binance, setBinance] = useState<BinanceStatus | null>(null);
  const [busy, setBusy] = useState<"start" | "stop" | null>(null);
  const busyRef = useRef(false);
  // VENUE-ROUTE — chọn sàn mirror khi bật LIVE (binance + venue đã cấu hình key)
  const [venueStatuses, setVenueStatuses] = useState<Record<string, { configured: boolean }>>({});
  const [venue, setVenue] = useState("binance");

  // ── LIVE toggle — hai buoc xac nhan, goi /api/engine liveStart/liveStop ──
  const [confirmLive, setConfirmLive] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const confirmTimer = useRef<number | null>(null);

  const setLive = async (on: boolean) => {
    if (liveBusy) return;
    setLiveBusy(true);
    try {
      const res = await fetch("/api/engine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: on ? "liveStart" : "liveStop", venue }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; note?: string; error?: string };
      onLiveNote?.(j.ok === true, j.note ?? j.error ?? (j.ok ? "LIVE updated" : "live action failed"));
      setConfirmLive(false);
    } catch (e) {
      onLiveNote?.(false, e instanceof Error ? e.message : "network error");
    } finally {
      setLiveBusy(false);
    }
  };

  const clickLive = () => {
    if (liveOn || liveBusy) return;
    if (!confirmLive) {
      setConfirmLive(true);
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmLive(false), 5000);
      return;
    }
    void setLive(true);
  };

  const clickDry = () => {
    if (!liveOn || liveBusy) return;
    void setLive(false);
  };

  const loadBinance = useCallback(async () => {
    try {
      const res = await fetch("/api/binance-keys", { cache: "no-store" });
      if (res.ok) setBinance((await res.json()) as BinanceStatus);
    } catch {
      /* giu old */
    }
  }, []);

  // VENUE-ROUTE — trạng thái key bybit/okx/mexc để hiện venue select khi xác nhận LIVE
  const loadVenues = useCallback(async () => {
    try {
      const res = await fetch("/api/exchange-keys", { cache: "no-store" });
      if (res.ok) setVenueStatuses((await res.json()) as Record<string, { configured: boolean }>);
    } catch {
      /* giu old */
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => { void loadBinance(); void loadVenues(); }, 0);
    const id = window.setInterval(() => { void loadBinance(); void loadVenues(); }, 30_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(id);
    };
  }, [loadBinance, loadVenues]);

  const run = (kind: "start" | "stop") => () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(kind);
    try {
      if (kind === "start") onStartAll();
      else onStopAll();
    } finally {
      window.setTimeout(() => {
        busyRef.current = false;
        setBusy(null);
      }, 900);
    }
  };

  const connected = binance?.configured === true;

  return (
    <header className="sticky top-9 z-30 border-b border-white/10 bg-black/70 backdrop-blur">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 sm:px-5">
        {/* mobile: back + ten gon */}
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1.5 border-[#24365c] bg-transparent px-2 text-xs text-zinc-300 hover:bg-[#0d1526] lg:hidden"
          asChild
        >
          <Link href="/">
            <ArrowLeft className="h-3.5 w-3.5" />
          </Link>
        </Button>
        <div className="mr-1 hidden min-w-0 lg:block">
          <h1 className="text-[15px] font-bold leading-tight text-white">AI Revolution Console</h1>
          <p className="text-[10px] leading-tight text-zinc-500">Four strategies — one engine</p>
        </div>

        {/* BINANCE-ICON-ONLY — compact desk-style icon button; connection state
            shows as a small dot, details live in the tooltip */}
        <button
          type="button"
          onClick={onToggleApiCard}
          aria-expanded={apiCardOpen}
          aria-label="Binance API"
          title={
            connected
              ? `Binance API connected (${binance?.apiKeyMasked ?? "env"})`
              : "Binance API — not configured (click to set up)"
          }
          className={`relative flex h-9 w-9 items-center justify-center rounded-xl border transition-colors ${
            connected
              ? "border-emerald-800/60 bg-emerald-950/30 hover:bg-emerald-950/50"
              : "border-zinc-700/60 bg-zinc-900/60 hover:bg-zinc-800/60"
          }`}
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>
            <path d="M12 2 L18.5 8.5 L15.5 11.5 L12 8 L8.5 11.5 L5.5 8.5 Z" fill="#f0b90b" />
            <path d="M7.5 12.5 L10.5 15.5 L7.5 18.5 L4.5 15.5 Z" fill="#f0b90b" />
            <path d="M16.5 12.5 L19.5 15.5 L16.5 18.5 L13.5 15.5 Z" fill="#f0b90b" />
            <path d="M9.8 16.5 L12 14.3 L14.2 16.5 L12 18.7 Z" fill="#f0b90b" />
          </svg>
          <span
            className={`absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full border border-black/60 ${
              connected ? "bg-emerald-400" : "bg-zinc-600"
            }`}
            aria-hidden
          />
        </button>

        {/* VENUE-ROUTE — pill EXCHANGES dung chung voi /desk: save/test key MEXC/OKX/BYBIT */}
        <ExchangeConnect />

        <span className="hidden h-7 w-px bg-[#1e2d4d] sm:block" aria-hidden />

        {/* Mode: LIVE / DRY-RUN — nut that: liveStart/liveStop qua /api/engine */}
        <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-black/60 px-2 py-1.5">
          <span className="hidden text-[10px] font-semibold uppercase tracking-wide text-zinc-500 sm:block">Mode</span>
          <button
            type="button"
            onClick={clickLive}
            disabled={liveBusy || !connected}
            title={
              !connected
                ? "Cần cấu hình Binance API key (bấm pill Binance API) trước khi bật LIVE"
                : liveOn
                  ? "LIVE đang bật — lệnh Book B đang mirror lên sàn thật"
                  : confirmLive
                    ? "Bấm lần nữa để XÁC NHẬN bật LIVE (lệnh thật)"
                    : "Bật LIVE — lệnh Book B sẽ được mirror thành lệnh Binance thật"
            }
            aria-pressed={liveOn}
            className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              liveOn
                ? "border-emerald-600 bg-emerald-950/60 text-emerald-300 shadow-[0_0_10px_rgba(34,197,94,0.25)]"
                : confirmLive
                  ? "animate-pulse border-amber-500 bg-amber-950/50 text-amber-300"
                  : "border-zinc-800 bg-zinc-950/60 text-zinc-600 hover:border-zinc-600 hover:text-zinc-400"
            }`}
          >
            {liveBusy ? "…" : liveOn ? "LIVE" : confirmLive ? "XÁC NHẬN LIVE?" : "LIVE"}
            {liveOn && <span className="ml-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400 align-middle" aria-hidden />}
          </button>
          {(() => {
            // VENUE-ROUTE — venue select chỉ hiện lúc xác nhận LIVE và có >1 sàn khả dụng
            const configured = Object.entries(venueStatuses).filter(([, v]) => v.configured).map(([id]) => id);
            const venueOptions = ["binance", ...configured];
            if (!confirmLive || venueOptions.length < 2) return null;
            return (
              <select
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                className="rounded-lg border border-amber-500/60 bg-zinc-950/80 px-1.5 py-1 font-mono text-[11px] font-bold uppercase text-amber-300 outline-none"
                aria-label="Sàn mirror cho LIVE"
              >
                {venueOptions.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            );
          })()}
          <button
            type="button"
            onClick={clickDry}
            disabled={liveBusy || !liveOn}
            title={liveOn ? "Tắt LIVE — quay lại dry-run thuần (lệnh open trên sàn tự quản)" : "Dry-run đang chạy"}
            aria-pressed={!liveOn}
            className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold transition-colors disabled:cursor-not-allowed ${
              !liveOn && dryOn
                ? "border-teal-700 bg-teal-950/50 text-teal-300"
                : liveOn
                  ? "border-zinc-700 bg-zinc-950/60 text-zinc-400 hover:border-rose-500 hover:text-rose-300"
                  : "border-zinc-800 bg-zinc-950/60 text-zinc-600"
            }`}
          >
            DRY-RUN
          </button>
        </div>

        {/* Session */}
        <span className="hidden items-center gap-1.5 rounded-lg border border-white/10 bg-black/60 px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 md:flex">
          <Globe className="h-3.5 w-3.5 text-sky-400" aria-hidden />
          Asia
          <ChevronDown className="h-3 w-3 text-zinc-500" aria-hidden />
        </span>
        <MetricInline liveOn={liveOn} />
        {breadth != null && (
          <span className="hidden rounded-lg border border-violet-900/60 bg-violet-950/30 px-2 py-1 font-mono text-[10px] text-violet-300 xl:block" title="Wyckoff breadth">
            breadth {breadth.toFixed(2)}%
          </span>
        )}

        <div className="flex-1" />

        {/* START ALL / STOP ALL */}
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            onClick={run("start")}
            disabled={busy != null}
            className="h-9 gap-1.5 rounded-xl border border-emerald-400/40 bg-gradient-to-b from-emerald-500 to-emerald-700 px-4 text-[12px] font-bold text-white shadow-[0_0_16px_rgba(16,185,129,0.35)] hover:from-emerald-400 hover:to-emerald-600 disabled:opacity-60"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            START ALL
          </Button>
          <Button
            size="sm"
            onClick={run("stop")}
            disabled={busy != null}
            className="h-9 gap-1.5 rounded-xl border border-rose-400/40 bg-gradient-to-b from-rose-500 to-rose-700 px-4 text-[12px] font-bold text-white shadow-[0_0_16px_rgba(244,63,94,0.3)] hover:from-rose-400 hover:to-rose-600 disabled:opacity-60"
          >
            <Square className="h-3 w-3 fill-current" />
            STOP ALL
          </Button>
        </div>

        {/* chuong — trang thai telegram/engine */}
        <span
          className="relative hidden h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-black/60 text-zinc-400 sm:flex"
          title="Telegram notifications — configure in the More tab"
          aria-hidden
        >
          <Bell className="h-4 w-4" />
          {notifCount > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 font-mono text-[9px] font-bold text-white">
              {notifCount > 9 ? "9+" : notifCount}
            </span>
          )}
        </span>

      </div>
    </header>
  );
}
