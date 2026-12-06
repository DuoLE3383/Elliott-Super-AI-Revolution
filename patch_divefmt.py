#!/usr/bin/env python3
import os, shutil, sys
F = os.path.expanduser("~/Elliot/src/lib/llm.ts")
OLD = '"4) Actions — up to 5 items, ranked by expected impact. Each item MUST be: section key + a number from the JSON + one concrete engine/UI knob + expected effect. Do NOT strip or omit Actions.",'
NEW = '"4) Actions — up to 5 items, ranked by expected impact. Each item MUST start with KNOB=<key> where key is one of: minScore, minAuc, minProb, riskPct, disableTF, waitN, other. After KNOB: section key + a number from the JSON + current value + proposed value + expected effect. Do NOT strip or omit Actions.",'
src = open(F, encoding="utf-8").read()
if "KNOB=<key>" in src and OLD not in src:
    print("already patched"); sys.exit(0)
assert src.count(OLD) == 1, "anchor khong duy nhat"
shutil.copy(F, F + ".bak_divefmt")
open(F, "w", encoding="utf-8").write(src.replace(OLD, NEW))
print("patched; build + restart khi tien")
