#!/usr/bin/env python3
# patch_flashkillrm.py - XOA SAN KILL-SWITCH khoi flashEngine (yeu cau "xoá
# KILL_N=20"): bo const KILL_N, bo khoi kiem tra expectancy trong flashScan,
# cap nhat header comment. Flash tu nay khong tu OFF nua (chi tat bang
# POST /api/flash {"on":false} hoac FLASH_DEFAULT_ON=0). Idempotent: skip khi
# "KILL_N" khong con trong file; backup .bak_flashkillrm khong ghi de.
import os, shutil, sys

FE = os.path.join("src", "lib", "flashEngine.ts")
BAK = ".bak_flashkillrm"

FE_EDITS = [
    (
        """// FLASH_KILL_N=0 de TAT kill-switch (khong tu OFF theo expectancy).
const KILL_N = Number(process.env.FLASH_KILL_N ?? 20);
""",
        "",
        "killn-const",
    ),
    (
        """    const recent = closed
      .sort((a, b) => (b.exitTime ? +new Date(b.exitTime) : 0) - (a.exitTime ? +new Date(a.exitTime) : 0))
      .slice(0, KILL_N);
    if (KILL_N > 0 && recent.length >= KILL_N) {
      const exp = recent.reduce((s, t) => s + (t.pnlPct ?? 0), 0) / recent.length;
      if (exp <= 0) {
        setFlashState(false, "expectancy " + exp.toFixed(2) + "% qua " + recent.length + " lenh");
        console.log("[flash] KILL-SWITCH: expectancy " + exp.toFixed(2) + "% -> engine OFF");
        return;
      }
    }
""",
        """    // KILL-SWITCH DA XOA (yeu cau) - flash khong tu OFF theo expectancy nua.
""",
        "kill-block",
    ),
    (
        """// KHONG officer, KHONG wyckoff/whale/memory gate. Giu: kill-switch expectancy
// 20 lenh, cooldown 60m sau lenh thua cung symbol|tf, hardGate vi-trong""",
        """// KHONG officer, KHONG wyckoff/whale/memory gate. KHONG kill-switch (da xoa).
// Giu: cooldown 60m sau lenh thua cung symbol|tf, hardGate vi-trong""",
        "header",
    ),
]

def main():
    if not os.path.exists(FE):
        print(f"KHONG THAY FILE: {FE}"); sys.exit(1)
    src = open(FE, encoding="utf-8").read()
    if "KILL_N" not in src and "KILL-SWITCH DA XOA" in src:
        print("da patch (flashkillrm) - bo qua."); return
    for i, (old, new, name) in enumerate(FE_EDITS, 1):
        n = src.count(old)
        if n != 1:
            key = old.strip().splitlines()[0][:60]
            print(f"  [anchor fail fe#{i}:{name}] grep -nF {key!r} {FE} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    bak = FE + BAK
    if not os.path.exists(bak):
        shutil.copy2(FE, bak); print(f"  backup: {bak}")
    open(FE, "w", encoding="utf-8").write(src)
    print(f"+ sua {FE} (kill-switch da xoa)")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
