import re, shutil, sys

def load(p): return open(p, encoding="utf-8").read()
def save(p, s):
    shutil.copy2(p, p + ".bak_mvst2")
    open(p, "w", encoding="utf-8").write(s)
def ctx(src, needle, n=90):
    i = src.find(needle)
    return "(NOT FOUND)" if i < 0 else repr(src[max(0, i - n):i + n])

# ── 1) auto/page.tsx ──
p = "src/app/auto/page.tsx"; src = load(p); changed = False
src2, n = re.subn(r'^import \{ AutoAnalytics \} from "@/components/auto-analytics";\n', "", src, flags=re.M)
if n: print(f"OK page: import removed x{n}"); src = src2; changed = True
src2, n = re.subn(r'\n?[ \t]*\{/\* analytics chi tiet book B \*/\}\n[ \t]*<AutoAnalyticsSection[^>]*/>', "", src)
if n: print(f"OK page: render removed x{n}"); src = src2; changed = True
else: print("WARN page: render khong thay —", ctx(src, "analytics chi tiet book B"))
i = src.find("function AutoAnalyticsSection")
if i >= 0:
    j = src.find("\n}\n", i)
    if j < 0: print("FAIL page: khong thay ket thuc function"); sys.exit(1)
    head = src.rfind("\n\n", 0, i)
    src = src[:head] + "\n" + src[j + 3:]
    print("OK page: function removed"); changed = True
else: print("SKIP page: function khong co (da sach?)")
if changed: save(p, src)
print("page con lai AutoAnalyticsSection:", src.count("AutoAnalyticsSection"))

# ── 2) auto-panel-history.tsx ──
p = "src/components/auto-panel-history.tsx"; src = load(p)
if "auto.combo.title" in src:
    src2, n = re.subn(r'\n[ \t]*\{/\* win-rate by pair.*?auto\.combo\.hint.*?\n[ \t]*</div>\n[ \t]*\)\}\n', "\n", src, flags=re.S)
    if n != 1:
        print("FAIL history: combo match", n, "lan —", ctx(src, "win-rate by pair")); sys.exit(1)
    save(p, src2)
    print("OK history: combo removed")
else: print("SKIP history: da sach")

# ── 3) stats/page.tsx ──
p = "src/app/stats/page.tsx"; src = load(p)
if "MVSTAT" not in src:
    src2, n = re.subn(r'(import \{ ApmFlowMap[^\n]*\n)',
        r'\1import { AutoAnalyticsSection } from "@/components/auto-analytics";\nimport { AutoComboTable } from "@/components/auto-combo-table";\n', src, count=1)
    if n != 1: print("FAIL stats: khong thay ApmFlowMap —", ctx(src, "ApmFlowMap")); sys.exit(1)
    src2, n = re.subn(r'(\{bottomTabs\}\n)',
        r'\1\n              {/* MVSTAT — Analytics chi tiet book A/B/C/D + Win rate by pair/TF (tu /auto) */}\n              <AutoAnalyticsSection lang={lang} />\n              <AutoComboTable lang={lang} />\n', src2, count=1)
    if n != 1: print("FAIL stats: khong thay bottomTabs —", ctx(src, "bottomTabs")); sys.exit(1)
    save(p, src2)
    print("OK stats: MVSTAT wired")
else: print("SKIP stats: da patch")
print("MVSTAT2 DONE")
