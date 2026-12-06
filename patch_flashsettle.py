#!/usr/bin/env python3
# patch_flashsettle.py - FIX SETTLE FLASH (vi phinh gia) + FLASH ON MAC DINH.
#   1. src/lib/engine.ts - closeTradeDirect: lenh flash* khi dong CHI cong pnl
#      vao flash-settled. Truoc day: luc mo flash KHONG qua settleOpen (khong tru
#      S, stake chi bi "locked" qua sumOpenStakeAmt) nhung khi dong lai cong
#      S+pnl nhu main -> hoan stake 2 lan -> flash-settled phinh dung Σ stake
#      (119,544.03 thay vi 99,050.42; du 20,493.61 = Σ 22 stakeAmt).
#      Main giu nguyen settleClose(S, pnl) nhu cu (main co settleOpen khi mo).
#   2. src/lib/flashEngine.ts - flashState() default ON theo yeu cau "bat chap"
#      (state file thieu/hong -> ON; FLASH_DEFAULT_ON=0 de ve OFF);
#      KILL_N doc tu env FLASH_KILL_N (0 = TAT kill-switch), guard KILL_N > 0.
# Idempotent 2-pha: marker per-file, backup .bak_flashsettle khong ghi de.
import os, shutil, sys

ENG = os.path.join("src", "lib", "engine.ts")
FE = os.path.join("src", "lib", "flashEngine.ts")
BAK = ".bak_flashsettle"

ENG_EDITS = [
    (
        'import { getLockedMargin, readUnifiedSettled, isFlashMethod } from "./unified-balance";',
        'import { bumpSettledWallet, getLockedMargin, readUnifiedSettled, isFlashMethod } from "./unified-balance";',
        "import",
    ),
    (
        '''    const closeScope = isFlashMethod(row.methodId) ? "flash" : "main";
    await settleToWallet(stakeAmt, pnlPct, closeScope); // settleClose -> B (methodId flash* -> flash wallet)''',
        '''    const closeScope = isFlashMethod(row.methodId) ? "flash" : "main";
    // FLASH SETTLE FIX - vi flash KHONG qua settleOpen khi mo (flashEngine tao row
    // truc tiep; stake chi bi "locked" qua sumOpenStakeAmt), nen khi dong CHI cong
    // pnl. Cong S+pnl cho flash = hoan stake 2 lan -> flash-settled phinh Σ stake.
    if (closeScope === "flash") await bumpSettledWallet((stakeAmt * pnlPct) / 100, "flash");
    else await settleToWallet(stakeAmt, pnlPct, closeScope); // settleClose -> B (main: co settleOpen khi mo)''',
        "settle",
    ),
]

FE_EDITS = [
    (
        "const KILL_N = 20;",
        "// FLASH_KILL_N=0 de TAT kill-switch (khong tu OFF theo expectancy).\nconst KILL_N = Number(process.env.FLASH_KILL_N ?? 20);",
        "killn",
    ),
    (
        '  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as FlashState; } catch { return { on: false }; }',
        '  // FLASH DEFAULT ON - state file thieu/hong -> ON (yeu cau "bat chap").\n'
        '  // FLASH_DEFAULT_ON=0 neu muon quay lai mac dinh OFF.\n'
        '  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as FlashState; } catch { return { on: process.env.FLASH_DEFAULT_ON !== "0" }; }',
        "default-on",
    ),
    (
        "    if (recent.length >= KILL_N) {",
        "    if (KILL_N > 0 && recent.length >= KILL_N) {",
        "kill-guard",
    ),
]

def load(path):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    return open(path, encoding="utf-8").read()

def apply(src, edits, marker, label, path):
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
    eng_src = load(ENG)
    fe_src = load(FE)
    eng_new, eng_chg = apply(eng_src, ENG_EDITS, "FLASH SETTLE FIX", "engine", ENG)
    fe_new, fe_chg = apply(fe_src, FE_EDITS, "FLASH_DEFAULT_ON", "flashEngine", FE)
    if not eng_chg and not fe_chg:
        print("ca hai file da patch - khong lam gi."); return
    for path, new, chg in [(ENG, eng_new, eng_chg), (FE, fe_new, fe_chg)]:
        if not chg: continue
        bak = path + BAK
        if not os.path.exists(bak):
            shutil.copy2(path, bak); print(f"  backup: {bak}")
        open(path, "w", encoding="utf-8").write(new)
        print(f"+ sua {path}")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")
    print("  SAU DO rebase DB flash-settled (lenh SQL rieng - xem huong dan).")

if __name__ == "__main__":
    main()
