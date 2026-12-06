#!/usr/bin/env bash
# audit_flash.sh — KIEM TOAN SO FLASH (chi-doc, SELECT only, khong sua gi)
# RR ke hoach = tpPct/slPct (ratio gia, lev triet tieu).
# R thuc te  = pnlPct/(slPct*lev)  — SL dung -> -1R, TP dung -> +RR ke hoach.
DB=/opt/elliott/data/custom.db
SQL=/tmp/audit_flash.sql
cat > "$SQL" <<'SQL'

.print ===== 0) MO + SO SACH =====
SELECT symbol, side, interval, leverage lev, stakeAmt stake, entryPrice entry,
       slPct, tpPct, ROUND(tpPct/slPct,2) rrPlan
FROM AutoTrade WHERE methodId LIKE 'flash%' AND status='open';

.print
.print ===== 1) TUNG LENH CLOSED (30 gan nhat, moi lenh 1 khoi) =====
SELECT symbol||' '||side||' '||interval
     || ' lev' || CAST(leverage AS INT)
     || ' S' || ROUND(stakeAmt,0)
     || ' kind=' || COALESCE(exitKind, exitBasis,'?')
     || ' plan RR' || ROUND(tpPct/slPct,2)
     || ' roe=' || ROUND(pnlPct,1) || '%'
     || ' R=' || ROUND(pnlPct/(slPct*leverage),2)
     || ' pnl$=' || ROUND(stakeAmt*pnlPct/100.0,1)
     || ' hold=' || CAST((julianday(exitTime)-julianday(entryTime))*1440 AS INT) || 'm'
FROM AutoTrade WHERE methodId LIKE 'flash%' AND status='closed'
ORDER BY exitTime DESC LIMIT 30;

.print
.print ===== 2) TONG HOP SACH FLASH =====
SELECT COUNT(*) n,
  SUM(CASE WHEN pnlPct>0 THEN 1 ELSE 0 END) wins,
  SUM(CASE WHEN pnlPct<=0 THEN 1 ELSE 0 END) losses,
  ROUND(100.0*SUM(CASE WHEN pnlPct>0 THEN 1 ELSE 0 END)/COUNT(),1) wrPct,
  ROUND(SUM(stakeAmt*pnlPct/100.0),2) pnlUsd,
  ROUND(SUM(CASE WHEN pnlPct>0 THEN stakeAmt*pnlPct/100.0 ELSE 0 END),2) grossWin,
  ROUND(SUM(CASE WHEN pnlPct<=0 THEN stakeAmt*pnlPct/100.0 ELSE 0 END),2) grossLoss,
  ROUND(SUM(CASE WHEN pnlPct>0 THEN stakeAmt*pnlPct/100.0 ELSE 0 END)
      / ABS(SUM(CASE WHEN pnlPct<=0 THEN stakeAmt*pnlPct/100.0 ELSE 0 END)),2) profitFactor,
  ROUND(AVG(stakeAmt*pnlPct/100.0),2) expectUsdPerTrade,
  ROUND(AVG(pnlPct/(slPct*leverage)),2) expectR,
  ROUND(AVG(CASE WHEN pnlPct>0 THEN pnlPct/(slPct*leverage) END),2) avgR_win,
  ROUND(AVG(CASE WHEN pnlPct<=0 THEN pnlPct/(slPct*leverage) END),2) avgR_loss,
  ROUND(AVG(tpPct/slPct),2) rrPlanAvg,
  ROUND(MAX(stakeAmt*pnlPct/100.0),1) bestUsd,
  ROUND(MIN(stakeAmt*pnlPct/100.0),1) worstUsd
FROM AutoTrade WHERE methodId LIKE 'flash%' AND status='closed';

.print
.print ===== 3) PHAN BO R (histogram: -1 = SL dung, +4.75 = TP dung voi RR 0.4/1.9) =====
SELECT ROUND(pnlPct/(slPct*leverage),1) R, COUNT(*) n,
       ROUND(SUM(stakeAmt*pnlPct/100.0),1) pnlUsd
FROM AutoTrade WHERE methodId LIKE 'flash%' AND status='closed'
GROUP BY R ORDER BY R;

.print
.print ===== 4) TRUOT GIA (exitFillPrice vs exitTriggerPrice, % gia) =====
SELECT symbol, COALESCE(exitKind,exitBasis,'?') kind,
       ROUND(exitTriggerPrice,6) trig, ROUND(exitFillPrice,6) fill,
       ROUND((exitFillPrice-exitTriggerPrice)/exitTriggerPrice*100,3) slipPct
FROM AutoTrade WHERE methodId LIKE 'flash%' AND status='closed'
  AND exitFillPrice IS NOT NULL AND exitTriggerPrice IS NOT NULL
ORDER BY exitTime DESC LIMIT 20;

.print
.print ===== 5) MFE/MAE + R tu AUTOPSY (thang chien da chay duoc bao xa vs lac bao sau) =====
SELECT symbol, COALESCE(exitKind,exitBasis,'?') kind,
       ROUND(json_extract(autopsy,'$.ev.rMultiple'),2) rAuto,
       ROUND(json_extract(autopsy,'$.ev.mfePct'),2) mfePct,
       ROUND(json_extract(autopsy,'$.ev.maePct'),2) maePct,
       CAST(json_extract(autopsy,'$.ev.durMin') AS INT) durMin
FROM AutoTrade WHERE methodId LIKE 'flash%' AND status='closed'
  AND autopsy IS NOT NULL
ORDER BY exitTime DESC LIMIT 15;

.print
.print ===== 6) SO KHOP VITI: settled (DryRunState) vs recompute ledger =====
SELECT (SELECT capital FROM DryRunState WHERE id='flash') startFlash,
       (SELECT capital FROM DryRunState WHERE id='flash-settled') settledFlash,
       (SELECT ROUND(settledFlash,2)) x,  -- placeholder de doc de
       (SELECT ROUND(SUM(stakeAmt*pnlPct/100.0),2) FROM AutoTrade
         WHERE methodId LIKE 'flash%' AND status='closed') ledgerRecompute,
       (SELECT COUNT(*) FROM AutoTrade WHERE methodId LIKE 'flash%' AND status='closed') nClosed;
SQL
sqlite3 -header -column "$DB" < "$SQL"
