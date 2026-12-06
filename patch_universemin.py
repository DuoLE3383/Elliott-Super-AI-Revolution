#!/usr/bin/env python3
# patch_universemin.py - Server kep watchlist toi thieu UNIVERSE_MIN_PAIRS pair.
import os, shutil, sys

E = os.path.join("src", "lib", "engine.ts")

A1_OLD = '''  if (Array.isArray(input.pairs)) {
    p.pairs = input.pairs
      .map((s) => String(s).toUpperCase().slice(0, 20))
      .filter((s) => /^[A-Z0-9]{5,20}$/.test(s))
      .filter((s, i, arr) => arr.indexOf(s) === i)
      .slice(0, 200);
  }'''
A1_NEW = '''  if (Array.isArray(input.pairs)) {
    p.pairs = input.pairs
      .map((s) => String(s).toUpperCase().slice(0, 20))
      .filter((s) => /^[A-Z0-9]{5,20}$/.test(s))
      .filter((s, i, arr) => arr.indexOf(s) === i)
      .slice(0, 200);
    // UNIVERSE MIN - browser sync khong duoc ha watchlist duoi
    // UNIVERSE_MIN_PAIRS (mac dinh 60): gop them pair tu UNIVERSE cho du tran.
    const minPairs = Number(process.env.UNIVERSE_MIN_PAIRS || 60);
    if (minPairs > 0 && p.pairs.length < minPairs) {
      p.pairs = [...new Set([...p.pairs, ...UNIVERSE])];
      console.log(`[engine] universe-min: ${input.pairs.length} pair sync < ${minPairs} -> mo rong ${p.pairs.length} pair (UNIVERSE)`);
    }
  }'''

A2_OLD = '      if (Array.isArray(raw.pairs)) p.pairs = raw.pairs.filter((x) => typeof x === "string").slice(0, 200);'
A2_NEW = '''      if (Array.isArray(raw.pairs)) p.pairs = raw.pairs.filter((x) => typeof x === "string").slice(0, 200);
      const minPairsLoad = Number(process.env.UNIVERSE_MIN_PAIRS || 60);
      if (minPairsLoad > 0 && p.pairs.length < minPairsLoad) p.pairs = [...new Set([...p.pairs, ...UNIVERSE])];'''

def main():
    if not os.path.exists(E):
        print(f"KHONG THAY FILE: {E}"); sys.exit(1)
    src = open(E, encoding="utf-8").read()
    if "UNIVERSE MIN" in src and A1_OLD not in src:
        print("da patch (universemin) - bo qua."); return
    for name, old in (("sync", A1_OLD), ("load", A2_OLD)):
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {name}] x{n}"); sys.exit(2)
    bak = E + ".bak_umin"
    if not os.path.exists(bak):
        shutil.copy2(E, bak); print(f"  backup: {bak}")
    src = src.replace(A1_OLD, A1_NEW).replace(A2_OLD, A2_NEW)
    open(E, "w", encoding="utf-8").write(src)
    print("+ engine.ts: kep watchlist >= UNIVERSE_MIN_PAIRS (60) o sync + load")

if __name__ == "__main__":
    main()
