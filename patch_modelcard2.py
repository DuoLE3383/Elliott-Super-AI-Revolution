#!/usr/bin/env python3
import os, re, shutil

ROOT = os.path.expanduser("~/Elliot/src")
TAG = ".bak_modelcard2"
# thu tu dai -> ngan de khong thay thieu
REPL = [
    ("Qwen 7B (llama-server)", "LLM pool (LiteLLM)"),
    ("llama-server (Qwen2.5-7B)", "the LLM pool"),
    ("Llama-server (Qwen2.5-7B)", "The LLM pool"),
    ("Qwen2.5-7B", "the pooled LLMs"),
    ("llama-server", "the LLM pool"),
    ("Llama-server", "The LLM pool"),
    ("LLama-server", "The LLM pool"),
    ("Qwen 7B", "the LLM pool"),
]

BASE = os.path.expanduser("~/Elliot")
changed = 0
for dirpath, _, files in os.walk(ROOT):
    for fn in files:
        if not fn.endswith((".ts", ".tsx")):
            continue
        p = os.path.join(dirpath, fn)
        src = open(p, encoding="utf-8").read()
        orig = src
        for old, new in REPL:
            src = src.replace(old, new)
        if src != orig:
            bak = p + TAG
            if not os.path.exists(bak):
                shutil.copy(p, bak)
            open(p, "w", encoding="utf-8").write(src)
            changed += 1
            print(f"+ patched: {os.path.relpath(p, BASE)}")
            for i, (a, b) in enumerate(zip(orig.splitlines(), src.splitlines())):
                if a != b:
                    print(f"    {i+1}: {a.strip()[:100]}")
                    print(f"      -> {b.strip()[:100]}")
print(f"\n{changed} file(s) patched.")

left = []
for dirpath, _, files in os.walk(ROOT):
    for fn in files:
        if not fn.endswith((".ts", ".tsx")):
            continue
        p = os.path.join(dirpath, fn)
        for i, line in enumerate(open(p, encoding="utf-8"), 1):
            if re.search(r"llama-server|Qwen", line, re.I):
                left.append(f"   con sot: {os.path.relpath(p, BASE)}:{i}: {line.strip()[:100]}")
print("\nCon sot (xem tay):" if left else "\nSach — khong con llama-server/Qwen nao trong src.")
print("\n".join(left))
print("\nTiep: npx tsc --noEmit && npm run build && pm2 restart elliott")
