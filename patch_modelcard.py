#!/usr/bin/env python3
import os, sys

ROOT = os.path.expanduser("~/Elliot/src")
REPL = [
  ("Qwen 7B (llama-server) — risk supervisor",
   "LLM pool (LiteLLM) — risk supervisor"),
  ("A local language model reads the pending trade context (prob, R:R, timeframe, whale) and only VETOES or APPROVES — no price prediction, no retraining.",
   "A pooled LLM issues the verdict: 12+ models across providers (OpenRouter, Groq, Gemini, z.ai, ModelScope, …) behind a LiteLLM proxy with automatic failover, 429 cooldowns and a circuit breaker. Before the LLM is even called, a deterministic code gate already enforces fee-inversion / liq-vs-SL / R:R / stake / leverage caps and BTC-regime direction vetoes. The LLM can only VETO or APPROVE — never predict price — and its reasons are fact-checked against the pre-computed checks block. Any pool failure is fail-closed: no verdict = no entry."),
  ("? Is llama-server (Qwen2.5-7B) used for finetuning?",
   "? Is the LLM pool used for finetuning?"),
  ("NO. Llama-server only runs inference for risk review.",
   "NO. The pool only runs inference for risk review — no model in it ever gets its weights tuned."),
  ("Qwen never gets its weights tuned.", ""),
]

changed_files = 0
for dirpath, _, files in os.walk(ROOT):
    for fn in files:
        if not fn.endswith((".ts", ".tsx")):
            continue
        p = os.path.join(dirpath, fn)
        src = open(p, encoding="utf-8").read()
        orig = src
        for old, new in REPL:
            if old in src:
                src = src.replace(old, new)
        if src != orig:
            bak = p + ".bak_modelcard"
            if not os.path.exists(bak):
                with open(bak, "w", encoding="utf-8") as f:
                    f.write(orig)
            with open(p, "w", encoding="utf-8") as f:
                f.write(src)
            changed_files += 1
            print(f"+ patched: {os.path.relpath(p, os.path.expanduser('~/Elliot'))}")
print(f"\n{changed_files} file(s) patched." if changed_files else "\nKhong tim thay anchor nao — text co the nam trong DB/panel hoac dung ky tu khac (em-dash, HTML entity).")

found = 0
for dirpath, _, files in os.walk(ROOT):
    for fn in files:
        if not fn.endswith((".ts", ".tsx")):
            continue
        p = os.path.join(dirpath, fn)
        for i, line in enumerate(open(p, encoding="utf-8"), 1):
            if "llama-server" in line and "lib/llm" not in p:
                print(f"   con sot: {os.path.relpath(p, os.path.expanduser('~/Elliot'))}:{i}")
                found += 1
if not found:
    print("Khong con 'llama-server' nao trong UI copy (lib/llm comment khong dem).")
