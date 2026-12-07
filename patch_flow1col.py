import shutil, sys

p = "src/app/auto/page.tsx"
src = open(p, encoding="utf-8").read()
if "FLOW1COL" in src:
    print("SKIP: da patch"); sys.exit(0)

pairs = [
    # A1 — bỏ khung đôi quanh StrategyCards
    ('<div className="shrink-0 rounded-md border border-white/10 bg-black/70 p-2.5">\n            <StrategyCards',
     '<div className="shrink-0">{/* FLOW1COL */}\n            <StrategyCards'),
    # A2 — bỏ khung đôi + scroll vùng Tune2Card (bảng tự co chiều cao)
    ('<div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-white/10 bg-black/70 p-2.5 desk-scroll">\n            <Tune2Card',
     '<div className="shrink-0">{/* FLOW1COL */}\n            <Tune2Card'),
    # A3 — bottom: bỏ grid 2 cột, AutoPanel full-width 1 khung
    ('<div className="grid shrink-0 gap-2.5 xl:h-[40%] xl:min-h-[300px] xl:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">\n            <div className="min-h-0 overflow-y-auto rounded-md border border-white/10 bg-black/70 p-2.5 desk-scroll">',
     '<div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-white/10 bg-black/70 p-2.5 desk-scroll">{/* FLOW1COL */}'),
    # A4 — bỏ cột phải rỗng + đóng wrapper grid
    ('''            </div>
            <div className="min-h-0 overflow-y-auto rounded-md border border-white/10 bg-black/70 p-2.5 desk-scroll">
            </div>
          </div>
        </main>''',
     '''            </div>
        </main>'''),
]
for k, (old, new) in enumerate(pairs, 1):
    n = src.count(old)
    if n != 1:
        print(f"FAIL anchor {k}: xuat hien {n} lan (can =1) — khong ghi file")
        sys.exit(1)
    src = src.replace(old, new)
    print(f"OK anchor {k}")

shutil.copy2(p, p + ".bak_flow1")
open(p, "w", encoding="utf-8").write(src)
print("FLOW1COL DONE")
