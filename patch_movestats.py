import re, shutil, sys

def edit(path, pairs, append=None, tag="mvst"):
    src = open(path, encoding="utf-8").read()
    if "MVSTAT" in src and append:
        print(f"SKIP (da patch): {path}")
        return
    out = src
    for old, new in pairs:
        n = out.count(old)
        if n != 1:
            print(f"FAIL {path}: anchor xuat hien {n} lan (can =1):\n---\n{old[:120]}\n---")
            sys.exit(1)
        out = out.replace(old, new)
    if append:
        out = out.rstrip("\n") + "\n" + append
    shutil.copy2(path, f"{path}.bak_{tag}")
    open(path, "w", encoding="utf-8").write(out)
    print(f"OK {path}")

# 1) auto-analytics.tsx — thêm useEffect + fetchAutoState + wrapper tự fetch
edit("src/components/auto-analytics.tsx", [
    ('import { useMemo, useState } from "react";',
     'import { useEffect, useMemo, useState } from "react";'),
    ('import type { AutoAnalytics, AutoState, BookKey } from "@/lib/autotrade";',
     'import { fetchAutoState, type AutoAnalytics, type AutoState, type BookKey } from "@/lib/autotrade";'),
], append='''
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
''')

# 2) auto/page.tsx — gỡ import + render + function AutoAnalyticsSection
edit("src/app/auto/page.tsx", [
    ('import { AutoAnalytics } from "@/components/auto-analytics";\n', ""),
    ('''

          {/* analytics chi tiet book B */}
          <AutoAnalyticsSection lang={lang} />
''', "\n"),
])
src = open("src/app/auto/page.tsx", encoding="utf-8").read()
m = re.search(r"\n// ── Analytics — fetch /api/autotrade rieng.*?return <AutoAnalytics lang=\{lang\} auto=\{auto\} />;\n\}\n", src, re.S)
if not m:
    print("FAIL auto/page.tsx: khong tim thay function AutoAnalyticsSection")
    sys.exit(1)
open("src/app/auto/page.tsx", "w", encoding="utf-8").write(src[:m.start()] + "\n" + src[m.end():])
print("OK auto/page.tsx (function removed)")

# 3) auto-panel-history.tsx — gỡ khối combo (chuyển qua /stats)
COMBO = '''        {/* win-rate by pair \u00d7 timeframe */}
        {(auto?.byCombo?.length ?? 0) > 0 && (
          <div className="border-t border-zinc-800 pt-2">
            <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">{t(lang, "auto.combo.title")}</p>
            <div className="mt-1.5 overflow-hidden rounded-lg border border-zinc-800">
              <div className="grid grid-cols-[1fr_30px_44px_44px_54px_64px] gap-x-1 border-b border-zinc-800 bg-zinc-950/60 px-2 py-1 text-[9px] font-semibold uppercase tracking-wide text-zinc-500">
                <span>{t(lang, "auto.col.pair")}</span>
                <span>{t(lang, "auto.col.tf")}</span>
                <span className="text-right">{t(lang, "auto.combo.col.trades")}</span>
                <span className="text-right">{t(lang, "auto.combo.col.win")}</span>
                <span className="text-right">{t(lang, "auto.combo.col.net")}</span>
                <span className="text-right">TOTAL PNL</span>
              </div>
              <div className="rail-scroll max-h-36 overflow-y-auto">
                {(auto?.byCombo ?? []).map((c: any) => (
                  <button
                    key={`${c.symbol}-${c.interval}`}
                    type="button"
                    onClick={() => onPickPair(c.symbol, c.interval)}
                    className="grid w-full grid-cols-[1fr_30px_44px_44px_54px_64px] items-center gap-x-1 px-2 py-1 text-left font-mono text-[10px] hover:bg-zinc-800/60"
                  >
                    <span className="whitespace-normal leading-snug text-zinc-200">{c.symbol}</span>
                    <span className="text-zinc-500">{c.interval}</span>
                    <span className="text-right text-zinc-400">{c.closed}</span>
                    <span className={`text-right font-bold ${c.winRate >= 50 ? "text-emerald-400" : "text-rose-400"}`}>{c.winRate.toFixed(2)}%</span>
                    <span className={`text-right ${(c.netPnlPct ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                      {c.netPnlPct >= 0 ? "+" : ""}
                      {c.netPnlPct.toFixed(2)}%
                    </span>
                    <span className="text-right text-zinc-300">{(() => { const _t = (closedHist ?? []).filter((x: any) => x.symbol === c.symbol && x.interval === c.interval).reduce((s: number, x: any) => s + ((x.stakeAmt ?? ((x.capitalBefore ?? capitalNow) * (x.stakePct ?? 100) / 100)) * ((x.pnlPct ?? 0) / 100)), 0); return `${_t >= 0 ? "+$" : "-$"}${Math.abs(_t).toFixed(2)}`; })()}</span>
                  </button>
                ))}
              </div>
            </div>
            <p className="mt-1 text-[10px] leading-snug text-zinc-600">{t(lang, "auto.combo.hint")}</p>
          </div>
        )}

'''
edit("src/components/auto-panel-history.tsx", [(COMBO, "")])

# 4) stats/page.tsx — nối 2 panel dưới tabs Equity/Win rate/Exits
edit("src/app/stats/page.tsx", [
    ('import { ApmFlowMap, type ApmFlowCounts } from "@/components/apm-flow";',
     'import { ApmFlowMap, type ApmFlowCounts } from "@/components/apm-flow";\nimport { AutoAnalyticsSection } from "@/components/auto-analytics";\nimport { AutoComboTable } from "@/components/auto-combo-table";'),
    ('''              {/* tabs bottom \u2014 Equity / Win rate / Exits */}
              {bottomTabs}
''',
     '''              {/* tabs bottom \u2014 Equity / Win rate / Exits */}
              {bottomTabs}

              {/* MVSTAT — Analytics chi tiet book A/B/C/D + Win rate by pair/TF (tu /auto) */}
              <AutoAnalyticsSection lang={lang} />
              <AutoComboTable lang={lang} />
'''),
])
print("MVSTAT DONE")
