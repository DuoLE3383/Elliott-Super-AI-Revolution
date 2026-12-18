// Offline test — entry-gate review fixes (no DB, no network):
//  B1 per-scan skip set (no starvation on one blocked candidate)
//  B2 LONG pre-filter penalties on a copy, applied once, re-checked vs floor
//  B3 HOT/WARM combos face the same floors as every row
//  B4 DQF never steps below the cfg panel floors
//  B5 EV gate judges the executed (manual) SL/TP
//  B6 leverage ATR input never falls back to SL%
// Run: npx -y tsx tests/entry-gates.test.mts
import { applyLongEntryPenalties, leverageAtrPct, pendingSettleFloors, ScanGateSkip } from "../src/lib/entry-funnel";
import { bestTradeableAvoid, type ScanRow } from "../src/lib/autotrade";
import { dqfDecide } from "../src/lib/dqf";

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed++;
    console.log(`  PASS ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
  }
}

function row(over: Partial<ScanRow>): ScanRow {
  return {
    symbol: "XUSDT", interval: "1h", acc: 90, auc: 0.8, prob: 0.8, confidence: 0.6, bias: "LONG",
    slPct: 0.3, tpPct: 2, atrCoef: 2.5, score: 100, samples: 1000, valSamples: 200, horizon: 4,
    trainedAt: 0, whale: { tag: "none" } as any, champAuc: 0, champAcc: 0, regressed: false,
    ...over,
  } as ScanRow;
}

// ── B1 ───────────────────────────────────────────────────────────────────────
{
  const skip = new ScanGateSkip();
  skip.sync(1000);
  skip.add("RUNEUSDT", "4h", "SHORT");
  check("B1 blocked candidate is skipped within the same scan", skip.has("RUNEUSDT", "4h", "SHORT"));
  check("B1 other side / combo not skipped", !skip.has("RUNEUSDT", "4h", "LONG") && !skip.has("XUSDT", "1h", "LONG"));
  skip.sync(1000);
  check("B1 same scan keeps the skip set", skip.has("RUNEUSDT", "4h", "SHORT"));
  skip.sync(2000);
  check("B1 a new scan clears the skip set (blocked combo is re-evaluated)", !skip.has("RUNEUSDT", "4h", "SHORT") && skip.size === 0);

  // simulated selection loop: first survivor not in skip set is chosen
  const cands = [row({ symbol: "RUNEUSDT", interval: "4h", bias: "SHORT" }), row({ symbol: "XUSDT" })];
  const pick = () => cands.find((c) => !skip.has(c.symbol, c.interval, c.bias)) ?? null;
  skip.sync(3000);
  check("B1 tick 1 selects the top-ranked candidate", pick()?.symbol === "RUNEUSDT");
  skip.add("RUNEUSDT", "4h", "SHORT"); // SL BLOCK
  check("B1 tick 2 moves on to the next candidate", pick()?.symbol === "XUSDT");
  skip.add("XUSDT", "1h", "LONG"); // e.g. BTC TREND BLOCK — still blocked, no bypass
  check("B1 when every candidate is gate-blocked nothing is selected", pick() === null);
}

// ── B2 ───────────────────────────────────────────────────────────────────────
{
  const shared = row({ score: 100, prob: 0.55 });
  let last = applyLongEntryPenalties(shared, false, 85);
  for (let i = 0; i < 9; i++) last = applyLongEntryPenalties(shared, false, 85);
  check("B2 shared scan row is never mutated (10 ticks)", shared.score === 100, shared.score);
  check("B2 penalty applied exactly once: -5 XOR, -5 prob<0.60", last.row.score === 90 && last.wyPenalty && last.probPenalty, last.row.score);
  check("B2 copy is a different object", last.row !== shared);
  const nearFloor = applyLongEntryPenalties(row({ score: 87, prob: 0.8 }), false, 85);
  check("B2 penalised row under the floor is excluded", nearFloor.belowFloor && nearFloor.row.score === 82);
  const clean = applyLongEntryPenalties(row({ score: 87, prob: 0.8 }), true, 85);
  check("B2 no penalty → same row, above floor", !clean.belowFloor && clean.row.score === 87 && !clean.wyPenalty && !clean.probPenalty);
  const exact = applyLongEntryPenalties(row({ score: 90, prob: 0.8 }), false, 85);
  check("B2 penalised row exactly at the floor still passes", !exact.belowFloor && exact.row.score === 85);
}

// ── B3 ───────────────────────────────────────────────────────────────────────
{
  const sym = "HOTUSDT";
  const trades = [1, 2, 3].map((i) => ({ id: `t${i}`, symbol: sym, interval: "1h", status: "closed", pnlPct: 5, side: "LONG", exitKind: "tp" })) as any[];
  const gate = (r: ScanRow) => bestTradeableAvoid([r], 0.75, 85, trades, 0, true, 0, 85, 0);
  check("B3 control: HOT combo at the floors passes", gate(row({ symbol: sym, auc: 0.75, acc: 85, score: 85 })).cands.length === 1);
  const aucLow = gate(row({ symbol: sym, auc: 0.74, acc: 90, score: 100 }));
  check("B3 HOT combo with AUC 0.74 < floor 0.75 is blocked", aucLow.cands.length === 0 && aucLow.blocked.floor === 1);
  const scoreLow = gate(row({ symbol: sym, auc: 0.8, acc: 90, score: 82 }));
  check("B3 HOT combo with score 82 < floor 85 is blocked", scoreLow.cands.length === 0 && scoreLow.blocked.floor === 1);
  const accLow = gate(row({ symbol: sym, auc: 0.8, acc: 83, score: 100 }));
  check("B3 HOT combo with ACC 83 < floor 85 is blocked", accLow.cands.length === 0 && accLow.blocked.floor === 1);
  const warmTrades = [{ id: "w1", symbol: "WARMUSDT", interval: "1h", status: "closed", pnlPct: 5, side: "LONG", exitKind: "tp" }] as any[];
  const warm = bestTradeableAvoid([row({ symbol: "WARMUSDT", score: 84 })], 0.75, 85, warmTrades, 0, true, 0, 85, 0);
  check("B3 WARM combo with score 84 < floor 85 is blocked", warm.cands.length === 0 && warm.blocked.floor === 1);
}

// ── B4 ───────────────────────────────────────────────────────────────────────
{
  // 30 winning trades at the DQF lower bound → band target 50/0.60/55, under cfg 60/0.74/72
  const rows = Array.from({ length: 30 }, () => ({ pnlPct: 5, auc: 0.6, acc: 55, score: 50 }));
  const cfg = { minScore: 60, minAuc: 0.74, minAcc: 72 };
  const { decision } = dqfDecide(rows, cfg, { floors: cfg, lastChangeAt: null, on: true }, 1_000_000_000);
  check("B4 effective DQF floors never below cfg", decision.floors.minScore >= 60 && decision.floors.minAuc >= 0.74 && decision.floors.minAcc >= 72, decision.floors);
  check("B4 DQF target never below cfg", !!decision.target && decision.target.minScore >= 60 && decision.target.minAuc >= 0.74 && decision.target.minAcc >= 72, decision.target);
  // tightening still works: prev at cap stays at cap
  const cap = { minScore: 85, minAuc: 0.75, minAcc: 85 };
  const { decision: d2 } = dqfDecide(rows, cfg, { floors: cap, lastChangeAt: 1_000_000_000, on: true }, 1_000_000_000 + 60_000);
  check("B4 DQF above cfg is kept (cooldown, no step)", d2.floors.minScore === 85 && d2.floors.minAuc === 0.75 && d2.floors.minAcc === 85, d2.floors);
}

// ── B5 ───────────────────────────────────────────────────────────────────────
{
  // row levels sl 2 / tp 1 with prob 0.70 → EV < 0; manual cfg sl 0.3 / tp 2 → EV > 0
  const r = row({ prob: 0.7, slPct: 2, tpPct: 1 });
  const rowLevels = bestTradeableAvoid([r], 0.75, 85, [], 0, true, 0, 85, 5);
  check("B5 control: train-time levels give EV < 0 → blocked.ev", rowLevels.cands.length === 0 && rowLevels.blocked.ev === 1);
  const manual = bestTradeableAvoid([r], 0.75, 85, [], 0, true, 0, 85, 5, { slPct: 0.3, tpPct: 2 });
  check("B5 manual executed levels (EV > 0) pass the EV gate", manual.cands.length === 1 && manual.blocked.ev === 0);
  const manualBad = bestTradeableAvoid([row({ prob: 0.7, slPct: 0.3, tpPct: 2 })], 0.75, 85, [], 0, true, 0, 85, 5, { slPct: 2, tpPct: 0.2 });
  check("B5 manual levels with EV < 0 are blocked even if row levels look good", manualBad.cands.length === 0 && manualBad.blocked.ev === 1);
  const floorStill = bestTradeableAvoid([row({ prob: 0.7, slPct: 2, tpPct: 1, score: 80 })], 0.75, 85, [], 0, true, 0, 85, 5, { slPct: 0.3, tpPct: 2 });
  check("B5 manual EV does not bypass the score floor", floorStill.cands.length === 0 && floorStill.blocked.floor === 1);
}

// ── B6 ───────────────────────────────────────────────────────────────────────
{
  check("B6 live ATR is preferred", leverageAtrPct(1.2, 2.6) === 1.2);
  check("B6 measured ATR used when no live ATR (manual mode)", leverageAtrPct(null, 2.6) === 2.6);
  check("B6 no ATR known → null (caller uses lowest leverage)", leverageAtrPct(undefined, null) === null);
  check("B6 non-positive / NaN ATR ignored", leverageAtrPct(0, Number.NaN) === null);
}

// ── pending settle floors: max(cfg, DQF) — never looser than either ─────────
{
  const a = pendingSettleFloors({ minScore: 60, minAuc: 0.74, minAcc: 72 }, { minScore: 85, minAuc: 0.75, minAcc: 85 });
  check("pending settle uses DQF when stricter", a.minScore === 85 && a.minAuc === 0.75 && a.minAcc === 85);
  const b = pendingSettleFloors({ minScore: 60, minAuc: 0.74, minAcc: 72 }, { minScore: 50, minAuc: 0.6, minAcc: 55 });
  check("pending settle keeps cfg when DQF is looser", b.minScore === 60 && b.minAuc === 0.74 && b.minAcc === 72);
  const c2 = pendingSettleFloors({ minScore: 70 }, {});
  check("pending settle tolerates missing fields", c2.minScore === 70 && c2.minAuc === 0 && c2.minAcc === 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
