#!/usr/bin/env python3
# patch_flash_officer.py — fix payload POST /api/llm/review trong flashEngine.ts.
# Nguyen nhan: route /api/llm/review doi { setup: LlmSetup } — flashEngine dang gui
# body phang { symbol, interval, side, prob: null, ... } -> 400 "bad_setup" moi lan
# -> fail-closed veto 100%, flash khong bao gio vao lenh khi officer bat.
# Fix: wrap dung contract LlmSetup (llm.ts): prob 0.5 / confidence, auc, acc, samples = 0
# (flash KHONG co model — trung thuc, khong gia model metrics), cGate "not_applicable",
# track ghi ro "officer chi xet position-risk" theo hien phap (model-quality gates thuoc
# XGB engine, officer khong nhan ban). Them AbortSignal.timeout 95s de verdict 30-90s
# khong treo scan loop vo han. Idempotent: backup .bak_officerfix, chi patch 1 lan.
import os, shutil, sys

BASE = os.path.expanduser("~/Elliot")
ENG = os.path.join(BASE, "src/lib/flashEngine.ts")

OLD = '''    const r = await fetch("http://127.0.0.1:3000/api/llm/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ symbol: c.sym, interval: c.tf, side: sig.side, prob: null, score: null, slPct: c.slPct, tpPct: c.tpPct, leverage: c.lev, stakePct: c.stake }),
    });'''

NEW = '''    const r = await fetch("http://127.0.0.1:3000/api/llm/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(95_000),
      body: JSON.stringify({
        setup: {
          symbol: c.sym,
          interval: c.tf,
          side: sig.side,
          prob: 0.5,
          confidence: 0,
          auc: 0,
          acc: 0,
          slPct: c.slPct,
          tpPct: c.tpPct,
          atrPct: +((sig.atr / sig.close) * 100).toFixed(3),
          cGate: "not_applicable",
          klinesStatus: "fresh",
          leverage: c.lev,
          stakePct: c.stake,
          horizon: 20,
          samples: 0,
          track: "FLASH lab engine (methodId=flash): EMA9/21 cross + EMA50 filter, KHONG co model XGB — auc/acc/samples khong ap dung. Officer chi xet position-risk (fee, liq vs SL, RR, stake/lev, BTC-regime), khong veto vi thieu model.",
        },
      }),
    });'''

MARK = 'prob: 0.5'

def main() -> int:
    if not os.path.isfile(ENG):
        print("KHONG THAY: " + ENG + " — chay patch_flash.py truoc")
        return 1
    with open(ENG, "r", encoding="utf-8") as f:
        src = f.read()
    if MARK in src and OLD not in src:
        print("da ton tai, bo qua: src/lib/flashEngine.ts (officer payload da la setup)")
        return 0
    if OLD not in src:
        print("ANCHOR KHONG KHOP trong flashEngine.ts — khong sua. Paste output cua:")
        print("  grep -n 'api/llm/review' -A 8 " + ENG)
        return 1
    shutil.copy2(ENG, ENG + ".bak_officerfix")
    with open(ENG, "w", encoding="utf-8") as f:
        f.write(src.replace(OLD, NEW, 1))
    print("+ sua officer payload: src/lib/flashEngine.ts (backup .bak_officerfix)")
    print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")
    return 0

if __name__ == "__main__":
    sys.exit(main())
