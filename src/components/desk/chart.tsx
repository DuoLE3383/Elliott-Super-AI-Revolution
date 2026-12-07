"use client";

import { useEffect, useRef, useState } from "react";
import type { Candle, Direction, Regime } from "@/lib/desk/engine";
import { fmtPrice } from "@/lib/desk/engine";

/**
 * Focus-coin candlestick chart — SVG, no deps. Candles come from the
 * desk engine's live feed (3 ticks per bar), with a last-price
 * tag on the price axis, an ENTRY marker when the desk holds the
 * focus coin, and a mini volume profile along the bottom.
 */

const UP = "#34d399";
const DOWN = "#f87171";
const GRID = "rgba(255,255,255,0.055)";
const AXIS = "#52525b";

const REGIME_LABEL: Record<Regime, string> = {
  TREND_UP: "TREND UP",
  TREND_DOWN: "TREND DOWN",
  CHOP: "CHOP",
};

export function PriceChart({
  candles,
  coin,
  dec,
  dir,
  regime,
  entry,
  sl,
  tp,
  agent,
}: {
  candles: Candle[];
  coin: string;
  dec: number;
  dir: Direction;
  regime: Regime;
  entry: number | null;
  sl: number | null;
  tp: number | null;
  agent: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 760, h: 420 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const PAD_R = 58;
  const PAD_B = 8;
  const VOL_H = 26;
  const w = Math.max(340, size.w);
  const h = Math.max(240, size.h);
  const plotW = w - PAD_R;
  const priceH = Math.max(120, h - PAD_B - VOL_H - 14);

  const cs = candles;
  const last = cs.length > 0 ? cs[cs.length - 1] : null;
  const up = last ? last.c >= last.o : true;
  const col = up ? UP : DOWN;

  let top = 1;
  let bot = 0;
  if (cs.length > 0) {
    const hi = Math.max(...cs.map((c) => c.h));
    const lo = Math.min(...cs.map((c) => c.l));
    const span = hi - lo || hi * 0.012 || 1;
    top = hi + span * 0.09;
    bot = lo - span * 0.09;
  }
  const y = (p: number) => ((top - p) / (top - bot)) * priceH;
  const cw = cs.length > 0 ? plotW / cs.length : plotW;
  const bodyW = Math.max(2, Math.min(9, cw * 0.62));
  const xi = (i: number) => i * cw + cw / 2;

  const axisTicks = [0, 1, 2, 3].map((k) => top - ((top - bot) * k) / 3);
  const volY0 = h - PAD_B - 2;

  const lastY = last ? y(last.c) : 0;
  const entryY = entry !== null && entry > 0 && entry < top && entry > bot ? y(entry) : null;
  const slY = sl !== null && sl > 0 && sl < top && sl > bot ? y(sl) : null;
  const tpY = tp !== null && tp > 0 && tp < top && tp > bot ? y(tp) : null;

  return (
    <article
      aria-label="Focus coin chart"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_28px_rgba(0,0,0,0.65)]"
    >
      {/* title bar — symbol · tf · regime · ohlc */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-100">
          <span className="h-1.5 w-1.5 rounded-full bg-sky-400 pulse-dot" />
          {coin}USDT
          <span className="text-[9px] font-normal tracking-wider text-zinc-500">1m · Binance candles</span>
        </span>
        <span
          className={`rounded-sm border px-1.5 py-0.5 text-[8.5px] tracking-[0.14em] ${
            regime === "TREND_UP"
              ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-400"
              : regime === "TREND_DOWN"
                ? "border-red-400/30 bg-red-400/10 text-red-400"
                : "border-amber-400/30 bg-amber-400/10 text-amber-400"
          }`}
        >
          {REGIME_LABEL[regime]}
        </span>
        {last ? (
          <span className="hidden items-baseline gap-1.5 text-[9.5px] tabular-nums md:flex">
            <span className="text-zinc-600">O</span>
            <span className="text-zinc-300">{fmtPrice(last.o, dec)}</span>
            <span className="text-zinc-600">H</span>
            <span className="text-zinc-300">{fmtPrice(last.h, dec)}</span>
            <span className="text-zinc-600">L</span>
            <span className="text-zinc-300">{fmtPrice(last.l, dec)}</span>
            <span className="text-zinc-600">C</span>
            <span style={{ color: col }} className="font-bold">
              {fmtPrice(last.c, dec)}
            </span>
          </span>
        ) : null}
        {agent ? (
          <span
            className={`ml-auto rounded-sm border px-1.5 py-0.5 text-[8.5px] font-bold tracking-[0.14em] ${
              dir === "LONG"
                ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                : "border-red-400/30 bg-red-400/10 text-red-300"
            }`}
          >
            {agent} · {dir}
          </span>
        ) : null}
      </div>

      {/* candle canvas */}
      <div ref={ref} className="relative min-h-0 flex-1">
        {cs.length === 0 ? (
          <div className="flex h-full items-center justify-center text-[11px] text-zinc-600">
            chart feed warming up…
          </div>
        ) : (
          <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img">
            {/* horizontal grid + price axis */}
            {axisTicks.map((p, i) => (
              <g key={i}>
                <line x1={0} x2={plotW} y1={y(p)} y2={y(p)} stroke={GRID} strokeWidth={1} />
                <text
                  x={w - 6}
                  y={Math.max(9, y(p) + 3)}
                  fontSize={8.5}
                  fill={AXIS}
                  textAnchor="end"
                  className="tabular-nums"
                >
                  {fmtPrice(p, dec)}
                </text>
              </g>
            ))}
            {/* volume bars */}
            {cs.map((c, i) => {
              const bh = Math.max(1, c.v * VOL_H);
              return (
                <rect
                  key={`v${c.t}-${i}`}
                  x={xi(i) - bodyW / 2}
                  y={volY0 - bh}
                  width={bodyW}
                  height={bh}
                  fill={c.c >= c.o ? UP : DOWN}
                  fillOpacity={0.22}
                />
              );
            })}
            {/* candles */}
            {cs.map((c, i) => {
              const cu = c.c >= c.o;
              const cc = cu ? UP : DOWN;
              const yo = y(c.o);
              const yc = y(c.c);
              const bh = Math.max(1.2, Math.abs(yc - yo));
              return (
                <g key={`${c.t}-${i}`}>
                  <line
                    x1={xi(i)}
                    x2={xi(i)}
                    y1={y(c.h)}
                    y2={y(c.l)}
                    stroke={cc}
                    strokeWidth={1}
                    strokeOpacity={0.85}
                  />
                  <rect
                    x={xi(i) - bodyW / 2}
                    y={Math.min(yo, yc)}
                    width={bodyW}
                    height={bh}
                    fill={cu ? cc : cc}
                    fillOpacity={cu ? 0.9 : 0.75}
                    stroke={cc}
                    strokeWidth={0.5}
                  />
                </g>
              );
            })}
            {/* TP / SL level lines — derived from the focused position's tpPct/slPct */}
            {tpY !== null ? (
              <g>
                <line x1={0} x2={plotW} y1={tpY} y2={tpY} stroke="#34d399" strokeWidth={1} strokeDasharray="5 4" strokeOpacity={0.7} />
                <rect x={4} y={tpY - 8} width={30} height={13} rx={2} fill="#34d399" />
                <text x={19} y={tpY + 1.5} fontSize={8.5} fontWeight={700} textAnchor="middle" fill="#0b0b12">TP</text>
                <text x={38} y={tpY + 1.5} fontSize={8.5} fontWeight={600} textAnchor="start" fill="#34d399" className="tabular-nums">
                  {fmtPrice(tp as number, dec)}
                </text>
              </g>
            ) : null}
            {slY !== null ? (
              <g>
                <line x1={0} x2={plotW} y1={slY} y2={slY} stroke="#fb7185" strokeWidth={1} strokeDasharray="5 4" strokeOpacity={0.7} />
                <rect x={4} y={slY - 8} width={30} height={13} rx={2} fill="#fb7185" />
                <text x={19} y={slY + 1.5} fontSize={8.5} fontWeight={700} textAnchor="middle" fill="#0b0b12">SL</text>
                <text x={38} y={slY + 1.5} fontSize={8.5} fontWeight={600} textAnchor="start" fill="#fb7185" className="tabular-nums">
                  {fmtPrice(sl as number, dec)}
                </text>
              </g>
            ) : null}
            {/* entry marker */}
            {entryY !== null ? (
              <g>
                <line
                  x1={0}
                  x2={plotW}
                  y1={entryY}
                  y2={entryY}
                  stroke="#a78bfa"
                  strokeWidth={1}
                  strokeDasharray="5 4"
                  strokeOpacity={0.8}
                />
                <rect x={4} y={entryY - 8} width={46} height={13} rx={2} fill="#a78bfa" />
                <text x={27} y={entryY + 1.5} fontSize={8.5} fontWeight={700} textAnchor="middle" fill="#0b0b12">
                  ENTRY
                </text>
              </g>
            ) : null}
            {/* last price line + axis tag */}
            {last ? (
              <g>
                <line
                  x1={0}
                  x2={plotW}
                  y1={lastY}
                  y2={lastY}
                  stroke={col}
                  strokeWidth={1}
                  strokeDasharray="3 3"
                  strokeOpacity={0.75}
                />
                <rect x={plotW + 1} y={lastY - 7.5} width={PAD_R - 3} height={15} rx={2.5} fill={col} />
                <text
                  x={plotW + (PAD_R - 2) / 2}
                  y={lastY + 3.5}
                  fontSize={9}
                  fontWeight={700}
                  textAnchor="middle"
                  fill="#0b0b12"
                  className="tabular-nums"
                >
                  {fmtPrice(last.c, dec)}
                </text>
              </g>
            ) : null}
            {/* volume baseline separator */}
            <line
              x1={0}
              x2={plotW}
              y1={priceH + 8}
              y2={priceH + 8}
              stroke={GRID}
              strokeWidth={1}
            />
            <text x={4} y={h - 2} fontSize={7.5} fill={AXIS} letterSpacing={1.5}>
              VOLUME
            </text>
            <text
              x={w - 6}
              y={h - 2}
              fontSize={7.5}
              fill={AXIS}
              textAnchor="end"
              letterSpacing={1.5}
            >
              SIM 1m · 60 BARS
            </text>
          </svg>
        )}
      </div>
    </article>
  );
}
