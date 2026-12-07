"use client";

// ─── AutoAnalytics (0.2.97) — phan tich chi tiet book B o trang /auto ───────────
// Nguon: AutoState.analytics (compute server-side o autostate.readAutoState — mot
// nguon cho UI + Telegram). Ve: hang KPI (net/WR/expectancy/PF/maxDD/hold
// TB/streak), duong von SVG thuan, bang theo ly do thoat / theo symbol / theo
// khung / theo chieu, and 12 closed trade gan most.

import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { fmtPrice, t, type Lang } from "@/lib/i18n";
import { fetchAutoState, type AutoAnalytics, type AutoState, type BookKey } from "@/lib/autotrade";

const num = (x: number, d = 2): string => String(Math.round(x * 10 ** d) / 10 ** d);
const pctClass = (x: number): string => (x > 0 ? "text-emerald-400" : x < 0 ? "text-rose-400" : "text-zinc-400");

function EquitySpark({ equity, wallet, lang }: { equity: AutoAnalytics["equity"]; wallet: number | null; lang: Lang }) {
  const pts = equity.slice();
  if (wallet != null && wallet > 0 && pts.length === 0) pts.push({ t: new Date().toISOString(), capital: wallet });
  if (pts.length < 2) {
    return <p className="py-3 text-center text-xs text-zinc-600">{t(lang, "ana.equity.short")}</p>;
  }
  const caps = pts.map((p) => p.capital);
  const min = Math.min(...caps);
  const max = Math.max(...caps);
  const startCap = pts.at(0)?.capital ?? wallet ?? 0;
  const endCap = pts.at(-1)?.capital ?? wallet ?? 0;
  const W = 560;
  const H = 110;
  const path = pts.map((p, i) => {
      const x = (i / (pts.length - 1)) * W;
      const y = H - 4 - ((p.capital - min) / (max - min || 1)) * (H - 10);
      return `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
    }).join(" ");
  const up = endCap >= (wallet ?? startCap);
  return (
    <div>
      <p className="text-xs text-zinc-400">Start {num(startCap, 0)} End {num(endCap, 0)} USDT</p>
      <p className="text-xs text-zinc-600">Min {num(min, 0)} Max {num(max, 0)} USDT</p>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" aria-hidden>
        <path d={path} fill="none" stroke={up ? "#10b981" : "#f43f5e"} strokeWidth="1.6" />
        {pts.map((p, i) => {
          const x = (i / (pts.length - 1)) * W;
          const y = H - 4 - ((p.capital - min) / (max - min || 1)) * (H - 10);
          const peakSoFar = Math.max(...pts.slice(0, i + 1).map((q) => q.capital));
          const dd = peakSoFar > 0 ? ((peakSoFar - p.capital) / peakSoFar) * 100 : 0;
          const tip = new Date(p.t).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) + " | " + (p.symbol ?? "") + " " + (p.side ?? "") + " " + (p.exitKind ?? "") + " | PnL " + num(p.pnl ?? 0) + " | Capital " + num(p.capital, 0) + " | DD " + num(dd, 1) + "%";
          return (
            <g key={i}>
              <circle cx={x} cy={y} r="9" fill="transparent"><title>{tip}</title></circle>
              <circle cx={x} cy={y} r="1.5" fill={up ? "#10b981" : "#f43f5e"} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function MiniTable({ head, rows }: { head: string[]; rows: Array<Array<string | number>> }) {
  return (
    <table className="w-full font-mono text-[11px]">
      <thead>
        <tr className="text-left text-zinc-600">
          {head.map((h) => (
            <th key={h} className="py-0.5 pr-2 font-normal">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className="border-t border-zinc-800/60">
            {r.map((c, j) => (
              <td key={j} className="py-0.5 pr-2 text-zinc-300">
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AutoAnalytics({ lang, auto }: { lang: Lang; auto: AutoState | null }) {
  const [book, setBook] = useState<BookKey>('ALL');
  const a = auto?.analyticsByBook?.[book] ?? auto?.analytics;
  if (!a) return null;
  const closed = auto?.recentByBook?.[book] ?? auto?.trades.filter((x) => x.status === 'closed').slice(0, 12) ?? [];
  const tabs: Array<BookKey> = ['ALL', 'A', 'B', 'C', 'D'];
  const holdTxt = a.avgHoldMin >= 1440 ? `${(a.avgHoldMin / 1440).toFixed(2)}d` : a.avgHoldMin >= 60 ? `${(a.avgHoldMin / 60).toFixed(2)}h` : `${Math.round(a.avgHoldMin)}m`;

  const kpis: Array<{ label: string; value: string; cls?: string; tip?: string }> = [
    { label: t(lang, "ana.kpi.net"), value: `${(a.netPnlPct ?? 0) >= 0 ? "+" : ""}${num(a.netPnlPct ?? 0)}%`, cls: pctClass(a.netPnlPct ?? 0) },
    { label: t(lang, "ana.kpi.wr"), value: `${num(a.winRate ?? 0, 1)}%`, tip: `${a.wins ?? 0}/${a.closed ?? 0}` },
    { label: t(lang, "ana.kpi.exp"), value: `${a.expectancy >= 0 ? "+" : ""}${num(a.expectancy)}%`, cls: pctClass(a.expectancy), tip: t(lang, "ana.kpi.expTip") },
    { label: t(lang, "ana.kpi.pf"), value: num(a.profitFactor), cls: a.profitFactor >= 1 ? "text-emerald-400" : "text-rose-400", tip: t(lang, "ana.kpi.pfTip") },
    { label: t(lang, "ana.kpi.maxdd"), value: `−${num(a.maxDrawdownPct)}%`, cls: "text-rose-300", tip: t(lang, "ana.kpi.maxddTip") },
    { label: t(lang, "ana.kpi.hold"), value: holdTxt },
    {
      label: t(lang, "ana.kpi.streak"),
      value:
        a.streak.currentKind === "none"
          ? "—"
          : `${a.streak.currentKind === "win" ? "W" : "L"}${a.streak.current}`,
      cls: a.streak.currentKind === "win" ? "text-emerald-400" : a.streak.currentKind === "loss" ? "text-rose-400" : "",
      tip: `${t(lang, "ana.kpi.streakMax")}: W${a.streak.maxWin} / L${a.streak.maxLoss}`,
    },
  ];

  return (
    <Card className="border-zinc-800 bg-zinc-900/60">
      <CardHeader className="px-3 pb-2">
        <CardTitle className="text-[12px] font-semibold text-zinc-100">{t(lang, "ana.title")}</CardTitle>
        <div className="mt-2 flex gap-1">
          {tabs.map((tb) => (
            <button key={tb} onClick={() => setBook(tb)} className={`rounded-md border px-2.5 py-1 font-mono text-xs ${book === tb ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300' : 'border-zinc-700 text-zinc-400 hover:text-zinc-200'}`}>{tb === 'ALL' ? 'ALL' : `Book ${tb}`}</button>
          ))}
        </div>
                <p className="text-[11px] text-zinc-500">{t(lang, "ana.sub")}</p>
      </CardHeader>
      <CardContent className="space-y-3 px-3 pt-0">
        {/* KPI row */}
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-7">
          {kpis.map((k) => (
            <div key={k.label} className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-2 py-1.5" title={k.tip ?? ""}>
              <p className="text-[10px] uppercase tracking-wide text-zinc-600">{k.label}</p>
              <p className={`font-mono text-[10.5px] font-semibold ${k.cls ?? "text-zinc-200"}`}>{k.value}</p>
            </div>
          ))}
        </div>

        {/* duong von */}
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-2">
          <p className="mb-1 text-[10px] uppercase tracking-wide text-zinc-600">{t(lang, "ana.equity")}</p>
          <EquitySpark equity={a.equity} wallet={auto?.walletCapital ?? null} lang={lang} />
        </div>

        {/* bang phan nhom */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <p className="mb-1 text-[10px] uppercase tracking-wide text-zinc-600">{t(lang, "ana.byExit")}</p>
            <MiniTable
              head={[t(lang, "ana.col.kind"), "n", t(lang, "ana.col.net"), "WR"]}
              rows={a.byExitKind.map((x) => [x.kind, x.n, `${x.net >= 0 ? "+" : ""}${num(x.net)}%`, `${num(x.wr, 1)}%`])}
            />
          </div>
          <div>
            <p className="mb-1 text-[10px] uppercase tracking-wide text-zinc-600">{t(lang, "ana.bySymbol")}</p>
            <MiniTable
              head={[t(lang, "ana.col.sym"), "n", t(lang, "ana.col.net"), "WR"]}
              rows={a.bySymbol.map((x) => [x.symbol.replace("USDT", ""), x.n, `${x.net >= 0 ? "+" : ""}${num(x.net)}%`, `${num(x.wr, 1)}%`])}
            />
          </div>
          <div>
            <p className="mb-1 text-[10px] uppercase tracking-wide text-zinc-600">{t(lang, "ana.byInterval")}</p>
            <MiniTable
              head={[t(lang, "ana.col.tf"), "n", t(lang, "ana.col.net"), "WR"]}
              rows={a.byInterval.map((x) => [x.interval, x.n, `${x.net >= 0 ? "+" : ""}${num(x.net)}%`, `${num(x.wr, 1)}%`])}
            />
          </div>
          <div>
            <p className="mb-1 text-[10px] uppercase tracking-wide text-zinc-600">{t(lang, "ana.bySide")}</p>
            <MiniTable
              head={[t(lang, "ana.col.side"), "n", t(lang, "ana.col.net"), "WR"]}
              rows={a.bySide.map((x) => [x.side, x.n, `${x.net >= 0 ? "+" : ""}${num(x.net)}%`, `${num(x.wr, 1)}%`])}
            />
          </div>
        </div>

        {/* 12 closed trade gan most */}
        {closed.length > 0 && (
          <div>
            <p className="mb-1 text-[10px] uppercase tracking-wide text-zinc-600">{t(lang, "ana.recent")}</p>
            <div className="rail-scroll max-h-48 space-y-0.5 overflow-y-auto pr-0.5">
              {closed.map((tr) => (
                <div key={tr.id} className="flex items-center gap-2 rounded px-1.5 py-0.5 font-mono text-[10px] hover:bg-zinc-800/60">
                  <span className="shrink-0 text-zinc-600">{new Date(tr.exitTime ?? tr.entryTime).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })}</span>
                  <span className="whitespace-normal leading-snug text-zinc-300">
                    {tr.symbol} {tr.interval}
                  </span>
                  <Badge variant="outline" className={`shrink-0 border-zinc-700 px-1 py-0 text-[9px] ${tr.side === "SHORT" ? "text-rose-400" : "text-emerald-400"}`}>
                    {tr.side}
                  </Badge>
                  <span className="shrink-0 text-zinc-500">{tr.exitKind ?? "—"}</span>
                  <span className={`ml-auto shrink-0 font-semibold ${(tr.pnlPct ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                    {(tr.pnlPct ?? 0) >= 0 ? "+" : ""}
                    {num(tr.pnlPct ?? 0)}%
                  </span>
                  <span className="w-16 shrink-0 text-right text-zinc-500">{fmtPrice(tr.entryPrice)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Wrapper tu fetch (MVSTAT — chuyen tu /auto qua /stats) ── poll 30s ─────

export function AutoAnalyticsSection({ lang }: { lang: Lang }) {
  const [auto, setAuto] = useState<AutoState | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const st = await fetchAutoState();
        if (alive) setAuto(st);
      } catch {
        /* giu old */
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 30_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);
  return <AutoAnalytics lang={lang} auto={auto} />;
}
