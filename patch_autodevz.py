#!/usr/bin/env python3
# patch_autodevz.py — dua panel AUTO-DEV len tren moi thu tren /desk.
# Nguyen nhan: dropdown cua AutodevBox la absolute z-50 nhung nam BEN TRONG
# stacking context cua <header class="z-10"> (desk/page.tsx). <main> cung z-10
# nhung dung SAU header trong DOM -> khi panel tran xuong vung main, noi dung
# main (chart, box loi) ve de len panel — panel bi đe khi click.
# Fix: nang header len z-30 (khong co phan tu nao trong desk page cao hon z-30;
# crt overlays la z-0 pointer-events-none). Panel z-50 trong context z-30 se ve
# tren moi thu trong main (z-10, con cua no khong the thoat context cua main).
# Idempotent: backup .bak_autodevz, chi patch 1 lan.
import os, shutil, sys

BASE = os.path.expanduser("~/Elliot")
PAGE = os.path.join(BASE, "src/app/desk/page.tsx")

OLD = '<header className="z-10 shrink-0 border-b border-white/10 bg-black/70 backdrop-blur-sm">'
NEW = '<header className="z-30 shrink-0 border-b border-white/10 bg-black/70 backdrop-blur-sm">'

def main() -> int:
    if not os.path.isfile(PAGE):
        print("KHONG THAY: " + PAGE)
        return 1
    with open(PAGE, "r", encoding="utf-8") as f:
        src = f.read()
    if NEW in src and OLD not in src:
        print("da ton tai, bo qua: src/app/desk/page.tsx (header da la z-30)")
        return 0
    if OLD not in src:
        print("ANCHOR KHONG KHOP — khong sua. Paste output cua:")
        print("  grep -n '<header' " + PAGE)
        return 1
    shutil.copy2(PAGE, PAGE + ".bak_autodevz")
    with open(PAGE, "w", encoding="utf-8") as f:
        f.write(src.replace(OLD, NEW, 1))
    print("+ header z-10 -> z-30: src/app/desk/page.tsx (backup .bak_autodevz)")
    print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")
    return 0

if __name__ == "__main__":
    sys.exit(main())
