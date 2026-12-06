#!/usr/bin/env python3
# patch_flashreport.py - FLASH KO BAO CAO TG (3 file, 2-pha, idempotent):
#   1. src/lib/autotrade.ts - statLines (HOURLY/DAILY/AUTO STATS digest):
#      recent + opened loai methodId=flash -> khoi "Last 1h/24h", bang
#      Top5/Bottom5 va "Lesson" rollup khong con gom lenh flash.
#   2. src/lib/engine.ts - closeTradeDirect: khong autopsy lenh flash
#      (tiet kiem 1 loi goi LLM + 1 tin TG cho moi lenh flash close).
#   3. src/lib/autopsy.ts - autopsyBackfill: bo qua row flash (query + count).
import os, shutil, sys

ATR = os.path.join("src", "lib", "autotrade.ts")
ENG = os.path.join("src", "lib", "engine.ts")
AUT = os.path.join("src", "lib", "autopsy.ts")
BAK = ".bak_flashreport"

ATR_EDITS = [
    (
        'import { fmtPrice } from "./i18n";',
        'import { fmtPrice } from "./i18n";\n'
        'import { isFlashMethod } from "./unified-balance";\n'
        '// TACH FLASH - lenh methodId=flash (vi lab rieng) khong vao bao cao TG.',
        "import",
    ),
    (
        """  const recent = st.trades
    .filter((x) => x.status === "closed" && x.exitTime && new Date(x.exitTime).getTime() >= sinceMs)""",
        """  // TACH FLASH - flash co desk rieng /desk, khong vao digest TG.
  const recent = st.trades
    .filter((x) => x.status === "closed" && x.exitTime && new Date(x.exitTime).getTime() >= sinceMs && !isFlashMethod(x.methodId))""",
        "recent",
    ),
    (
        "  const opened = st.trades.filter((x) => new Date(x.entryTime).getTime() >= sinceMs);",
        "  const opened = st.trades.filter((x) => !isFlashMethod(x.methodId) && new Date(x.entryTime).getTime() >= sinceMs);",
        "opened",
    ),
]

ENG_EDITS = [
    (
        """  if (pval("AUTOPSY_ON", AUTOPSY_ON)) {
    const { p } = eng();
    void (() => { const ep = resolveLlmEndpoint({ url: p.cfg.llmUrl, model: p.cfg.llmModel }); void autopsyClosedTrade({ ...updated, ...autopsyContext }, { url: ep.url, model: ep.model }); })();""",
        """  // TACH FLASH - flash ko can autopsy/bao cao (GUI LLM + tin TG per-trade).
  if (pval("AUTOPSY_ON", AUTOPSY_ON) && !isFlashMethod(updated.methodId)) {
    const { p } = eng();
    void (() => { const ep = resolveLlmEndpoint({ url: p.cfg.llmUrl, model: p.cfg.llmModel }); void autopsyClosedTrade({ ...updated, ...autopsyContext }, { url: ep.url, model: ep.model }); })();""",
        "autopsy-skip",
    ),
]

AUT_EDITS = [
    (
        'import { db } from "./db";',
        'import { db } from "./db";\n'
        'import { isFlashMethod } from "./unified-balance";\n'
        '// TACH FLASH - flash la vi lab rieng: khong autopsy (LLM + TG) lenh flash.',
        "import",
    ),
    (
        '    where: { status: "closed", autopsy: null, exitTime: { not: null } },',
        '    // TACH FLASH - bo qua row flash (da co autopsy rieng, khong can them).\n'
        '    where: { status: "closed", autopsy: null, exitTime: { not: null }, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },',
        "bf-where",
    ),
    (
        '    .count({ where: { status: "closed", autopsy: null, exitTime: { not: null } } })',
        '    .count({ where: { status: "closed", autopsy: null, exitTime: { not: null }, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } })',
        "bf-count",
    ),
]

def load(path):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    return open(path, encoding="utf-8").read()

def apply(path, src, edits, marker, label):
    if marker in src:
        print(f"da patch ({label}) - bo qua."); return src, False
    for i, (old, new, name) in enumerate(edits, 1):
        n = src.count(old)
        if n != 1:
            key = old.strip().splitlines()[0][:60]
            print(f"  [anchor fail {label}#{i}:{name}] grep -nF {key!r} {path} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    return src, True

def main():
    atr_src = load(ATR)
    eng_src = load(ENG)
    aut_src = load(AUT)
    atr_new, atr_chg = apply(ATR, atr_src, ATR_EDITS, "TACH FLASH", "autotrade")
    eng_new, eng_chg = apply(ENG, eng_src, ENG_EDITS, "!isFlashMethod(updated.methodId)", "engine")
    aut_new, aut_chg = apply(AUT, aut_src, AUT_EDITS, "TACH FLASH", "autopsy")
    if not atr_chg and not eng_chg and not aut_chg:
        print("ca ba file da patch - khong lam gi."); return
    for path, new, chg in [(ATR, atr_new, atr_chg), (ENG, eng_new, eng_chg), (AUT, aut_new, aut_chg)]:
        if not chg: continue
        bak = path + BAK
        if not os.path.exists(bak):
            shutil.copy2(path, bak); print(f"  backup: {bak}")
        open(path, "w", encoding="utf-8").write(new)
        print(f"+ sua {path}")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
