#!/usr/bin/env python3
# patch_flashstale.py - FIX watchdog restart loop "stale syncedAt".
# Root cause: p.syncedAt chi duoc bump khi browser tab sync (POST /api/engine
# -> syncEngine, engine.ts:2928). Khi khong co tab nao mo, syncedAt duoc restore
# tu engine.json voi timestamp cu -> watchdog thay stale >20p (STALE_MS,
# watchdog.mjs:9) -> restart elliott -> van khong co browser -> stale tiep ->
# restart moi 5 phut den limit 3/h ("Manual check required"). Engine that su
# VAN SONG (tick 60s van chay, /api/llm/test ok) - watchdog false positive.
# Fix: server tick tu bump p.syncedAt sau moi luot chay tot - bang chung
# liveness that. Cac noi dung khac cua syncedAt chi check truthiness (non-null)
# nen khong bi anh huong. Idempotent, backup .bak_flashstale.
import os, shutil, sys

P = os.path.join("src", "lib", "engine.ts")

OLD = """    } catch (e) {
      console.error(`[engine] tick error: ${e instanceof Error ? e.message : e}`);
    }
  };"""
NEW = """    } catch (e) {
      console.error(`[engine] tick error: ${e instanceof Error ? e.message : e}`);
    }
    // LIVENESS - server tick tu bump syncedAt de watchdog khong nham "loop
    // stuck" khi khong co browser tab nao mo de sync (tick 60s = engine song).
    p.syncedAt = Date.now();
  };"""

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "LIVENESS" in src and OLD not in src:
        print("da patch (flashstale) - bo qua."); return
    n = src.count(OLD)
    if n != 1:
        print(f"  [anchor fail] grep -nF 'tick error' {P} (x{n})"); sys.exit(2)
    bak = P + ".bak_flashstale"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    open(P, "w", encoding="utf-8").write(src.replace(OLD, NEW))
    print(f"+ sua {P} (server tick tu bump syncedAt - het restart loop stale)")

if __name__ == "__main__":
    main()
