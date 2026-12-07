#!/usr/bin/env python3
# patch_deskconnect2.py — nối pill EXCHANGES vào header /desk (idempotent, backup .bak_xconn2)
import re, shutil, sys, pathlib

desk = pathlib.Path("src/app/desk/page.tsx")
conn = pathlib.Path("src/components/exchange-connect.tsx")
TAG, MARK = "xconn2", "XCONN2"

def fail(msg):
    print(f"[xconn2] FAIL: {msg}"); sys.exit(1)

for p in (desk, conn):
    if not p.exists(): fail(f"missing {p}")

desk_txt = desk.read_text()
conn_txt = conn.read_text()

if MARK in desk_txt or "exchange-connect" in desk_txt:
    print("[xconn2] already applied — skip"); sys.exit(0)

style = name = None
m = re.search(r"export\s+default\s+function\s+(\w+)", conn_txt)
if m: style, name = "default", m.group(1)
if name is None:
    m = re.search(r"export\s+default\s+(\w+)\s*[;,]?\s*$", conn_txt, re.M)
    if m: style, name = "default", m.group(1)
if name is None:
    m = re.search(r"export\s+(?:function|const)\s+ExchangeConnect\b", conn_txt)
    if m: style, name = "named", "ExchangeConnect"
if name is None:
    fail("khong tim thay export trong exchange-connect.tsx — dung grep -n '^export' src/components/exchange-connect.tsx va dan ket qua")

imp = (f'import {name} from "@/components/exchange-connect"; // {MARK}' if style == "default"
       else f'import {{ {name} }} from "@/components/exchange-connect"; // {MARK}')

ANCHOR_IMP = 'import { FlashBox } from "@/components/desk/flash-box";'
ANCHOR_JSX = "            <FlashBox />"

n_imp = desk_txt.count(ANCHOR_IMP)
n_jsx = desk_txt.count(ANCHOR_JSX)
if n_imp != 1 or n_jsx != 1:
    print("--- context ---"); print(desk_txt[:1500])
    fail(f"anchor import={n_imp} jsx={n_jsx} (expected 1/1) — file desk/page.tsx khac mo ta, dan context cho toi")

shutil.copy2(desk, desk.with_name(desk.name + f".bak_{TAG}"))
desk_txt = desk_txt.replace(ANCHOR_IMP, ANCHOR_IMP + "\n" + imp)
desk_txt = desk_txt.replace(ANCHOR_JSX, f"            <{name} />\n" + ANCHOR_JSX)
desk.write_text(desk_txt)
print(f"[xconn2] OK — import {style} <{name}>, pill truoc FlashBox (backup .bak_{TAG})")
