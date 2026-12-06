#!/usr/bin/env python3
# patch_flashstale2.py - Heartbeat syncedAt chuyen tu CUOI tick ve DAU tick.
# Ly do: bump-o-cuoi chi chay sau khi toan bo pass cycle xong; 1 pass (scan
# 74 rows x 8 TF + gates + LLM) co the chay dai hon STALE_MS cua watchdog
# (20 phut) -> syncedAt van bi coi la stale -> restart loop quay lai.
# Bump DAU tick (ngay sau check null) = heartbeat 60s chac chan: chung minh
# event loop + scheduler con song, doc lap voi do dai tung pass.
# Yeu cau: da ap patch_flashstale.py (v1). Idempotent, backup .bak_flashstale2.
import os, shutil, sys

P = os.path.join("src", "lib", "engine.ts")

OLD_END = """    }
    // LIVENESS - server tick tu bump syncedAt de watchdog khong nham "loop
    // stuck" khi khong co browser tab nao mo de sync (tick 60s = engine song).
    p.syncedAt = Date.now();
  };"""
NEW_END = """    }
  };"""

OLD_START = """    if (!p.syncedAt) return; // idle until the first browser sync
    try {"""
NEW_START = """    if (!p.syncedAt) return; // idle until the first browser sync
    // LIVENESS - heartbeat o DAU tick (60s chac chan), doc lap voi do dai 1
    // pass cycle; watchdog dung tin hieu nay thay vi doc do dai pass.
    p.syncedAt = Date.now();
    try {"""

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "DAU tick" in src:
        print("da patch (flashstale2) - bo qua."); return
    if OLD_END not in src:
        print("  [anchor fail: chua ap v1?] grep -nF 'LIVENESS' " + P); sys.exit(2)
    n = src.count(OLD_START)
    if n != 1:
        print(f"  [anchor fail start] grep -nF 'idle until the first browser sync' {P} (x{n})"); sys.exit(2)
    bak = P + ".bak_flashstale2"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    src = src.replace(OLD_END, NEW_END).replace(OLD_START, NEW_START)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (heartbeat syncedAt -> dau tick)")

if __name__ == "__main__":
    main()
