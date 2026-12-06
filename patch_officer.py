#!/usr/bin/env python3
# patch_officer.py — hard risk gate + direction veto + factCheck score hallucination
# Chạy: cd ~/Elliot && python3 patch_officer.py
import os, re, shutil, sys

ROOT = os.path.expanduser("~/Elliot")
LLM   = os.path.join(ROOT, "src/lib/llm.ts")
ROUTE = os.path.join(ROOT, "src/app/api/llm/review/route.ts")

def die(msg):
    print("PATCH FAILED:", msg)
    sys.exit(1)

def apply(path, old, new, label):
    if not os.path.exists(path):
        die(f"{path} khong ton tai")
    src = open(path, encoding="utf-8").read()
    if new.strip() and new in src and old not in src:
        print(f"  = {label}: da patch tu truoc, skip")
        return
    n = src.count(old)
    if n != 1:
        die(f"{label}: anchor xuat hien {n} lan (expect 1) — file khong dung ban, khong patch de")
    bak = path + ".bak_officer"
    if not os.path.exists(bak):
        shutil.copy(path, bak)
    open(path, "w", encoding="utf-8").write(src.replace(old, new))
    print(f"  + {label}: patched (backup: {os.path.basename(bak)})")

print("== 1/3 llm.ts: hard gate trong llmReview (truoc OFFICER GATE score<55) ==")
HARD_BLOCK = '''  // CODE GATE — hard position-risk + direction rules, enforce TRUOC khi goi LLM.
  // Cung cong thuc voi setupPrompt (feeRoi/liqPct) — LLM chi veto phan mem con lai.
  const hardRr = s.slPct > 0 ? s.tpPct / s.slPct : 0;
  const hardLiqPct = s.leverage > 1 ? 100 / s.leverage : 100;
  const hardLiqRatio = s.slPct > 0 ? hardLiqPct / s.slPct : 99;
  const hardNetTp = s.tpPct * s.leverage - feeRoi(s.leverage, 2);
  const hardRegime = (s.btcRegime ?? "").toLowerCase();
  const hard: string[] = [];
  if (hardNetTp <= 0) hard.push(`fee inversion: net tp ROI ${hardNetTp.toFixed(2)}% <= 0 at x${s.leverage}`);
  if (hardLiqRatio < 2) hard.push(`liquidation only ${hardLiqRatio.toFixed(2)}x beyond SL ${s.slPct.toFixed(2)}% - skip`);
  if (hardRr < 1) hard.push(`rr 1:${hardRr.toFixed(2)} below 1:1 - skip`);
  if (s.stakePct > 30) hard.push(`stake ${s.stakePct}% > 30% cap`);
  if (s.leverage > 25) hard.push(`leverage x${s.leverage} > 25 cap`);
  if (hardRegime.includes("down") && s.side === "LONG") hard.push(`BTC regime "${s.btcRegime}" - LONG alt vetoed (code)`);
  if (hardRegime.includes("up") && s.side === "SHORT") hard.push(`BTC regime "${s.btcRegime}" - SHORT alt vetoed (code)`);
  if (hard.length) {
    console.log(`[llm] ${s.symbol} ${s.interval} | provider=code | verdict=SKIP | reason=${hard[0]} | fallback=none | time=0.0s`);
    return { verdict: "skip", confidence: 1, reasons: hard, ms: 0 };
  }
  // OFFICER GATE PASS (code) - score <55 skip ngay, khong goi LLM.'''
apply(LLM,
      '  // OFFICER GATE PASS (code) - score <55 skip ngay, khong goi LLM.',
      HARD_BLOCK,
      "llmReview hard gate")

print("== 2/3 llm.ts: factCheckReasons — bat reason 'score' bia ==")
FC_OLD = """      if (s.auc >= 0.6 && /(val_auc|auc)/.test(low) && /(0\\.5|coin.?flip)/.test(low))
        return `${reason} ⚠ contradicts coinflip_check: val_auc=${s.auc.toFixed(2)} is ${(s.auc - 0.5).toFixed(2)} ABOVE 0.5`;
    }
    return reason;"""
FC_NEW = """      if (s.auc >= 0.6 && /(val_auc|auc)/.test(low) && /(0\\.5|coin.?flip)/.test(low))
        return `${reason} ⚠ contradicts coinflip_check: val_auc=${s.auc.toFixed(2)} is ${(s.auc - 0.5).toFixed(2)} ABOVE 0.5`;
    }
    if (typeof s.score !== "number" && /\\bscore\\b/i.test(low))
      return `${reason} ⚠ fact-check: this setup carries no score — score claims are invented`;
    if (typeof s.score === "number" && s.score >= 55 && /score\\s*<\\s*55/i.test(low))
      return `${reason} ⚠ fact-check: score=${s.score.toFixed(2)} >= 55 — contradicts gate_check`;
    return reason;"""
apply(LLM, FC_OLD, FC_NEW, "factCheckReasons score rule")

print("== 3/3 route.ts: sua comment fail-open stale (code that la fail-closed) ==")
apply(ROUTE,
      """// Fail-open everywhere: any failure resolves to { verdict: null } and the
// auto-trader proceeds on the XGBoost-only path. A small circuit breaker backs""",
      """// FAIL-CLOSED (engine.ts is the source of truth): a null verdict (pool dead,
// timeout, bad JSON) blocks the entry — never proceeds without the officer.
// A small circuit breaker backs""",
      "route.ts comment fix")

print("\n== Tu dong kiem tra tu vung computeRegime (cho rule trend_down/trend_up) ==")
for f in ("src/lib/engine.ts", "src/lib/universe.ts", "src/lib/params.ts", "src/lib/market.ts"):
    p = os.path.join(ROOT, f)
    if os.path.exists(p):
        src = open(p, encoding="utf-8").read()
        m = re.search(r"(?:export )?function computeRegime[\s\S]{0,700}", src)
        if m:
            print(f"--- computeRegime @ {f}:")
            print(m.group(0)[:700])
            break
else:
    print("Khong tim thay computeRegime — tu chay: grep -rn 'function computeRegime' src/lib")

print("""
DONE. Buoc tiep:
  1) npx tsc --noEmit          # hoac: npm run build
  2) pm2 restart elliott
  3) bam lai 6 case test (curl /api/llm/review) — xem bang ky vong trong reply
Rollback: cp src/lib/llm.ts.bak_officer src/lib/llm.ts && cp src/app/api/llm/review/route.ts.bak_officer src/app/api/llm/review/route.ts
""")
