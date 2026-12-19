# Open tuning issues

Record only. No thresholds or config were changed for these. Do not loosen the owner's gates; the engine stays dry-run (`LIVE_ORDERS=0`).

## T1. All order books are losing (recorded 2026-12-19 ~07:40 ICT)

Source: `custom.db` (read-only), closed trades since 2026-12-12. ROE = leveraged % per trade, as stored (`pnlPct` / `roePct`). PF = gross win / gross loss. USDT = sum of `stakeAmt * ROE` (paper).

| Book | Closed | Win rate | Sum ROE | Avg win / loss | PF | Paper USDT | Last 24 h |
|---|---|---|---|---|---|---|---|
| Flash (`AutoTrade`, methodId `flash`) | 1816 | 37.6% | -3031.1 | +4.27 / -5.25 | 0.49 | -25,248 | 172 trades, 27.9%, -281.8 ROE |
| B main (`AutoTrade`, non-flash) | 206 | 48.1% | -122.4 | +6.18 / -6.86 | 0.83 | -107.67 | 15 trades, 26.7%, -32.3 ROE |
| A Vulcan (`VulcanBook`) | 11 | 9.1% | -63.9 | +1.00 / -6.49 | 0.02 | -30.59 | 4 trades, 0 wins, -34.9 ROE |
| C Wyckoff (`WyckoffBook`) | 7 | 14.3% | +33.8 (see C1) | +45.84 / -2.01 | - | +8.83 | all 7 trades |
| D Liquid (`LiquidBook`) | 0 | - | - | - | - | - | - |
| E Live mirror (`LiveBook`) | 26 (23 with PnL) | 34.8% | -52.5 | +6.28 / -6.85 | 0.49 | n/a | none since 2026-12-12 |

The flash book settles to its own lab wallet (`flash-settled`). E has 3 rows closed as `reconciled` with unknown PnL.

### Flash (worst)
- By exit: `sl` 461 trades = -4075 ROE; `ttl` 1173 = +273 (46% win); `trail` 163 = +552; `tp` 19 = +219. Stop-outs erase everything else.
- `slPct` 0.5: 860 trades, -1947 ROE (about two thirds of the loss).
- 98% SHORT (1785 trades, -3016 ROE). 20x leverage: 622 trades, -2073 ROE.
- By day: 17/12 -1065, 15/12 -506, 18/12 -448 (25.9% win), 16/12 -424.
- Worst symbols: RUNE 101 trades -249, BNB 71 -228, TIA 72 -150, ATOM 96 -149.
- Worst trades (5m, 20x, sl 1.25): WLD -30.5 (17/12), TIA -29.2 (17/12), EVAA -28.5 (15/12), ETC -28.1 (16/12), RUNE -27.8 (17/12).
- 25 stop exits lost more than 3 ROE beyond planned SL plus fees (426 ROE of excess in total).

### B main
- `sl` 105 trades = -720.6 ROE; `trail` 99 = +602.5 (98 wins). Average loss is larger than average win.
- 1m: 58 trades, 32.8% win, -108 ROE. 5m: -36.8 USDT. 15m and 4h are positive (+27.1 / +17.0 ROE).
- 96% SHORT (197 trades, -110 ROE).
- Last 48 h: 23 trades, 30.4% win, -80 ROE.
- Worst: XLM -34.1 (12/12, 5m, 20x, sl 1.2), RIVER -24.3 (17/12, 1h, sl 0.5), WLFI -20.4 (12/12, 1m, sl 0.3), ATOM -15.3, BTC -14.6 (15/12). XLM and RIVER lost far more than the planned stop.

### A Vulcan
- 1 win in 11. LONG 0 of 7 (-53.4 ROE). Stops: 7 of 7 lost.
- Worst: FIGHT -19.7 (18/12), EVAA -11.9 (12/12), TIA -7.9, LITE -7.4 (18/12).

### C Wyckoff: C1, looks like a bug rather than tuning
- The same `MRVLUSDT` LONG was opened 7 times in 4 hours (about every 40 min) at the identical entry 174.08.
- The trailing stop (228.59) was above the entry price from the start, so the first check closed it. No cooldown prevents re-entry.
- Exit uses the last closed daily candle. The one +45.84% "win" closed at 254.05 just after 07:00 ICT (daily candle roll), about 19 minutes after entry, so it is very likely a pricing artefact. Without it C is -12.1 ROE, 0 of 6.

### E Live mirror
- Historical only (12/12, before `LIVE_ORDERS=0`). `sl` 15 trades = -102.8 ROE, `trail` 7 = +46.0.

## To look at later (nothing applied)
1. Fix C1: entry/exit price source, stop above entry, re-entry cooldown. Exclude these 7 rows from C statistics.
2. Flash: replay `slPct` 0.5 against noise (`scripts/sl-noise-test.mts`); consider pausing the lab book while studying it. Owner decides.
3. Stop overshoot: check how often stops are evaluated and filled (flash and B).
4. B main: review the 1m timeframe and the SHORT bias; any change may only tighten, never loosen owner thresholds.
5. A Vulcan: review LONG entries; the sample is small (11).
