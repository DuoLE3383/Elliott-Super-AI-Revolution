#!/usr/bin/env python3
# audit-db.py — KIEM TOAN DATABASE ELLIOTT (doc thang custom.db)
# Chay: cd ~/Elliot && clear && python3 scripts/audit-db.py [--fix] [--db /opt/elliott/data/custom.db]
# --fix: chi ghi lai pnlPct + capitalBefore/After khi lech (khong xoa, khong reset vi)
# Khong dung set -e, khong dung prisma — doc sqlite truc tiep de khong bi cache memory lua.
import sqlite3, sys, argparse, math
from datetime import datetime

def r2(x): return round(float(x)*100)/100 if x is not None else None
def fee_exact(lev, entry, exit_):
    if not lev or not entry or not exit_ or entry<=0 or exit_<=0: return 0.0
    return 0.05 * lev * (1 + exit_/entry)  # Binance: 0.05% notional moi ben

def expected_pnl(row):
    # row: dict
    entry, exit_, lev, side, kind = row.get('entryPrice'), row.get('exitPrice'), row.get('leverage'), row.get('side'), row.get('exitKind')
    p1, share = row.get('p1Pct'), row.get('p1Share')
    if entry is None or exit_ is None or not lev: return None
    move = ((entry-exit_)/entry*100) if side=='SHORT' else ((exit_-entry)/entry*100)
    rem = move*lev - fee_exact(lev, entry, exit_)
    if kind=='liquidation' or move <= -100/lev: rem = -100.0
    rem = max(-100.0, round(rem*100)/100)
    if p1 is not None and share is not None and share>0:
        s = share/100 if share>1 else share
        return round((s*p1 + (1-s)*rem)*100)/100
    return rem

ap = argparse.ArgumentParser()
ap.add_argument('--db', default='/opt/elliott/data/custom.db')
ap.add_argument('--fix', action='store_true')
ap.add_argument('--limit', type=int, default=200)
args = ap.parse_args()
db_path = args.db
print(f"== AUDIT DB: {db_path} | fix={args.fix} ==")
try:
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) if not args.fix else sqlite3.connect(db_path)
    con.row_factory = sqlite3.Row
except Exception as e:
    print(f"❌ Khong mo duoc DB: {e}"); sys.exit(1)
cur = con.cursor()
# 1. tables
tables = [r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
print(f"\n-- TABLES ({len(tables)}): {', '.join(tables)}")
# 2. wallet / capital
for t in ['CapitalState','DryRunState','UnifiedBalance','Wallet','Capital']:
    if t in tables:
        try:
            rows = cur.execute(f"SELECT * FROM \"{t}\"").fetchall()
            print(f"\n-- {t} ({len(rows)} rows):")
            for r in rows[:5]:
                print("  ", dict(r))
        except Exception as e: print(f"  (loi doc {t}: {e})")
# 3. AutoTrade (Book B)
if 'AutoTrade' not in tables:
    print("\n❌ Khong co bang AutoTrade"); sys.exit(1)
cols = [r[1] for r in cur.execute("PRAGMA table_info(AutoTrade)")]
print(f"\n-- AutoTrade cols: {', '.join(cols)}")
rows = cur.execute("SELECT * FROM AutoTrade ORDER BY entryTime ASC").fetchall()
closed = [r for r in rows if r['status']=='closed']
opens = [r for r in rows if r['status']=='open']
print(f"AutoTrade: tong {len(rows)} | closed {len(closed)} | open {len(opens)}")
# WR + PnL
wins = sum(1 for r in closed if (r['pnlPct'] or 0)>0)
wr = (wins/len(closed)*100) if closed else 0
pnl_usdt = sum((r['stakeAmt'] or 0)*(r['pnlPct'] or 0)/100 for r in closed)
net_roi = sum(r['pnlPct'] or 0 for r in closed)
print(f"WR Book B: {wins}/{len(closed)} = {wr:.2f}% | ΣROI margin {net_roi:+.2f}% | PnL USDT (stake*pnl) {pnl_usdt:+.2f} USDT")
# 4. tung lenh closed — check fee + PnL + capital chain
print(f"\n-- CHECK {len(closed)} lenh closed (hien {min(args.limit,len(closed))} lenh cuoi):")
issues=[]; fixed=0
# capital chain: sort theo exitTime
closed_sorted = sorted(closed, key=lambda r: str(r['exitTime'] or r['entryTime']))
# anchor = capitalBefore cua lenh dau tien neu co, khong thi 1000
anchor = None
if closed_sorted and closed_sorted[0]['capitalBefore'] is not None:
    anchor = float(closed_sorted[0]['capitalBefore'])
else:
    anchor = 1000.0
run_cap = anchor
for r in closed_sorted[-args.limit:]:
    d = dict(r)
    exp = expected_pnl(d)
    stored = d.get('pnlPct')
    stake = d.get('stakeAmt') or 0
    pnl_u = stake*(stored or 0)/100 if stake else 0
    flags=[]
    if exp is not None and stored is not None and abs(exp-stored)>0.01:
        flags.append(f"PnL LECH stored {stored:.2f} vs expected {exp:.2f} (fee exact)")
        issues.append((d['id'], 'pnl'))
    # capital chain
    cb, ca = d.get('capitalBefore'), d.get('capitalAfter')
    exp_cb = run_cap
    exp_ca = round((run_cap + pnl_u)*100)/100 if stake else None
    if cb is not None and abs(cb-exp_cb)>0.02:
        flags.append(f"capitalBefore LECH {cb:.2f} vs {exp_cb:.2f}")
        issues.append((d['id'], 'capBefore'))
    if ca is not None and exp_ca is not None and abs(ca-exp_ca)>0.02:
        flags.append(f"capitalAfter LECH {ca:.2f} vs {exp_ca:.2f}")
        issues.append((d['id'], 'capAfter'))
    if cb is None or ca is None:
        flags.append("capitalBefore/After NULL (chua ghi chuoi von)")
        issues.append((d['id'], 'capNull'))
    # update run_cap theo stored delta (de chuoi tiep tuc dung)
    if stake and stored is not None:
        run_cap = round((run_cap + pnl_u)*100)/100
    sym = d.get('symbol'); side=d.get('side'); lev=d.get('leverage')
    print(f"  {d.get('entryTime')} {sym} {side} x{lev} entry {d.get('entryPrice')} -> exit {d.get('exitPrice')} | stored {stored} % | PnL {pnl_u:+.2f} | cap {cb}->{ca} | {'OK' if not flags else ' | '.join(flags)}")
    if args.fix and flags:
        # chi fix khi co exp
        if exp is not None:
            new_pnl = exp
            new_pnl_u = stake*new_pnl/100 if stake else 0
            # capBefore = run_cap truoc lenh nay -> can tinh lai: dung exp_cb da tinh truoc khi cap nhat run_cap? o day run_cap da bi cong, nen tru lai
            # don gian: capBefore = run_cap - pnl_u (stored), capAfter = capBefore + new_pnl_u
            cap_b = round((run_cap - pnl_u)*100)/100
            cap_a = round((cap_b + new_pnl_u)*100)/100
            cur.execute("UPDATE AutoTrade SET pnlPct=?, capitalBefore=?, capitalAfter=? WHERE id=?", (new_pnl, cap_b, cap_a, d['id']))
            fixed+=1
            # sua lai run_cap cho lenh sau: run_cap = cap_a
            run_cap = cap_a
print(f"\n-- KET LUAN Book B: issues {len(issues)} | fixed {fixed} (neu --fix)")
print(f"   Anchor {anchor:.2f} -> FinalCapital tinh lai {run_cap:.2f} (anchor + sum stake*pnl)")
print(f"   Neu Balance card hien khac {run_cap:.2f} -> vi unified-balance chua sync, chay audit+repair tren /api/autotrade hoac --fix + reset vi ve {run_cap:.2f}")
# 5. Cac book khac — VulcanBook/LiveBook dung roePct (khong co pnlPct); LiveBook thieu stakeAmt → khong tinh PnL$
for book, col in [('VulcanBook','roePct'),('WyckoffBook','pnlPct'),('LiquidBook','pnlPct'),('LiveBook','roePct')]:
    if book in tables:
        try:
            stake_term = f"SUM(COALESCE(stakeAmt,0)*COALESCE({col},0)/100) pnlU" if book != 'LiveBook' else "0 pnlU"
            br = cur.execute(f"SELECT status, COUNT(*) c, SUM(CASE WHEN {col}>0 THEN 1 ELSE 0 END) w, SUM({col}) net, {stake_term} FROM \"{book}\" GROUP BY status").fetchall()
            print(f"\n-- {book}:")
            for r in br: print("  ", dict(r))
        except Exception as e: print(f"  (loi {book}: {e})")
# 6. Open positions — check trail / TP=Entry
if opens:
    print(f"\n-- OPEN ({len(opens)}): check TP=Entry / trail")
    for r in opens:
        d=dict(r)
        if d.get('tpPct')==0 or (d.get('entryPrice')==d.get('exitPrice')):
            print(f"  ⚠ {d.get('symbol')} tpPct=0 — UI phai hien TP Trail, khong hien Entry lam TP")
        else:
            print(f"  {d.get('symbol')} {d.get('side')} entry {d.get('entryPrice')} TP {d.get('tpPct')}% SL {d.get('slPct')}% lev {d.get('leverage')}")
if args.fix:
    con.commit(); print("\n✅ Da commit --fix")
con.close()
print("\n== DONE ==")

