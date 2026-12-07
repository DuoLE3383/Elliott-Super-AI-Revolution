#!/usr/bin/env python3
# patch_unipairs50.py - Merge universe top 50 vao danh sach pair cua trang
# /auto. Truoc do "Scan all" chi tinh tren 11 chip mac dinh + custom pairs
# (25 x 7 TF = 175) - khong phai UNIVERSE_TOP. Sau patch: allPairs = SYMBOLS
# + custom + uni top, cap 50 pair; doc /api/engine (universe.rows) moi 10p.
# Idempotent, backup .bak_uni50.
import os, shutil, sys

P = os.path.join("src", "app", "auto", "page.tsx")

A_OLD = '''  const [customPairs, setCustomPairs] = useState<string[]>([]);
  const hydratedRef = useRef(false);'''
A_NEW = '''  const [customPairs, setCustomPairs] = useState<string[]>([]);
  const [uniPairs, setUniPairs] = useState<string[]>([]);
  const hydratedRef = useRef(false);'''

B_OLD = '''  useEffect(() => {
    if (hydratedRef.current) localStorage.setItem("utp.pairs", JSON.stringify(customPairs));
  }, [customPairs]);'''
B_NEW = '''  useEffect(() => {
    if (hydratedRef.current) localStorage.setItem("utp.pairs", JSON.stringify(customPairs));
  }, [customPairs]);

  // UNIVERSE TOP 50 - merge dap uni rank (engineSnapshot.universe.rows) vao
  // danh sach pair cua trang; Scan all tinh tren danh sach nay. Doc lai 10p.
  useEffect(() => {
    let dead = false;
    const pull = () => {
      void fetch("/api/engine", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const rows = d?.universe?.rows;
          if (Array.isArray(rows) && !dead) {
            const syms = rows
              .map((r: { symbol?: string }) => String(r?.symbol ?? ""))
              .filter(Boolean)
              .slice(0, 50);
            setUniPairs(syms);
          }
        })
        .catch(() => {});
    };
    pull();
    const iv = window.setInterval(pull, 10 * 60_000);
    return () => {
      dead = true;
      window.clearInterval(iv);
    };
  }, []);'''

C_OLD = '''  const allPairs = useMemo(() => {
    const extra = customPairs.filter((c) => !(SYMBOLS as readonly string[]).includes(c));
    return [...SYMBOLS, ...extra];
  }, [customPairs]);'''
C_NEW = '''  const allPairs = useMemo(() => {
    const extra = customPairs.filter((c) => !(SYMBOLS as readonly string[]).includes(c));
    const uni = uniPairs.filter((c) => !(SYMBOLS as readonly string[]).includes(c) && !extra.includes(c));
    return [...SYMBOLS, ...extra, ...uni].slice(0, 50); // HARD TOP 50 pairs
  }, [customPairs, uniPairs]);'''

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "UNIVERSE TOP 50" in src:
        print("da patch (unipairs50) - bo qua."); return
    bad = False
    for tag, old in (("A (state)", A_OLD), ("B (effect)", B_OLD), ("C (allPairs)", C_OLD)):
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {tag}] x{n} (ky vong 1)"); bad = True
    if bad: sys.exit(2)
    bak = P + ".bak_uni50"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    src = src.replace(A_OLD, A_NEW).replace(B_OLD, B_NEW).replace(C_OLD, C_NEW)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (merge uni top 50 vao pairs)")

if __name__ == "__main__":
    main()
