// Offline test — code-level risk ceilings (HARD_MAX_LEV 5x, HARD_MAX_STAKE_PCT 3%)
// and the hard code gate that runs before the LLM review.
// Run: npx -y tsx tests/hard-limits.test.mts
import {
  HARD_MAX_LEV,
  HARD_MAX_STAKE_PCT,
  HARD_MAX_SL_ROI_PCT,
  hardLev,
  hardStake,
  hardSlRoiCap,
  hardRiskVeto,
  liveCollateral,
} from "../src/lib/hard-limits";
import { allowDcaAdd, clampLev, clampStake, feeRoi, RISK_MAX_LEV, RISK_MAX_STAKE } from "../src/lib/params";
import { AGENT_PRESETS } from "../src/lib/agent-presets";
import { llmReview, resetLlmVerdictCacheForTest, type LlmSetup } from "../src/lib/llm";

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean): void {
  if (condition) {
    passed++;
    console.log(`  PASS ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}`);
  }
}
const g = globalThis as { __elliotParams?: Record<string, unknown> };
function withParams<T>(params: Record<string, unknown>, fn: () => T): T {
  const saved = g.__elliotParams;
  g.__elliotParams = { ...(saved ?? {}), ...params };
  try {
    return fn();
  } finally {
    g.__elliotParams = saved;
  }
}
const origWarn = console.warn;
console.warn = () => {};

console.log("constants");
check("HARD_MAX_LEV is 5", HARD_MAX_LEV === 5);
check("HARD_MAX_STAKE_PCT is 3", HARD_MAX_STAKE_PCT === 3);
check("runtime defaults do not exceed hard caps", RISK_MAX_LEV <= HARD_MAX_LEV && RISK_MAX_STAKE <= HARD_MAX_STAKE_PCT);

console.log("hardLev / hardStake");
check("hardLev(125) = 5", hardLev(125) === 5);
check("hardLev(3) = 3", hardLev(3) === 3);
check("hardLev(0 / NaN / -2) = 1", hardLev(0) === 1 && hardLev(NaN) === 1 && hardLev(-2) === 1);
check("hardStake(10) = 3", hardStake(10) === 3);
check("hardStake(1.5) = 1.5", hardStake(1.5) === 1.5);
check("hardStake(0 / NaN / -1) = 0", hardStake(0) === 0 && hardStake(NaN) === 0 && hardStake(-1) === 0);
check("hardSlRoiCap(0 = off) still = hard cap", hardSlRoiCap(0) === HARD_MAX_SL_ROI_PCT);
check("hardSlRoiCap(50) capped at hard cap", hardSlRoiCap(50) === HARD_MAX_SL_ROI_PCT);
check("hardSlRoiCap(10) tightens", hardSlRoiCap(10) === 10);

console.log("clampLev / clampStake cannot be raised by runtime params");
check("clampLev(25) = 5 (defaults)", clampLev(25) === 5);
check("clampLev(125) = 5 with RISK_MAX_LEV=125", withParams({ RISK_MAX_LEV: 125 }, () => clampLev(125)) === 5);
check("clampLev(20) = 5 with RISK_MAX_LEV=0 (off)", withParams({ RISK_MAX_LEV: 0 }, () => clampLev(20)) === 5);
check("clampLev(20) = 3 with RISK_MAX_LEV=3 (can lower)", withParams({ RISK_MAX_LEV: 3 }, () => clampLev(20)) === 3);
check("clampLev(NaN) = 1", clampLev(NaN) === 1);
check("clampStake(10) = 3 (defaults)", clampStake(10) === 3);
check("clampStake(50) = 3 with RISK_MAX_STAKE=50", withParams({ RISK_MAX_STAKE: 50 }, () => clampStake(50)) === 3);
check("clampStake(30) = 3 with RISK_MAX_STAKE=0 (off)", withParams({ RISK_MAX_STAKE: 0 }, () => clampStake(30)) === 3);
check("clampStake(2) = 2", clampStake(2) === 2);
check("clampStake(10) = 1 with RISK_MAX_STAKE=1 (can lower)", withParams({ RISK_MAX_STAKE: 1 }, () => clampStake(10)) === 1);
check("allowDcaAdd 2%+2% rejected (> 3%)", allowDcaAdd(2, 2) === false);
check("allowDcaAdd 1%+2% allowed", allowDcaAdd(1, 2) === true);
check("allowDcaAdd 20%+20% rejected even with RISK_MAX_STAKE=50", withParams({ RISK_MAX_STAKE: 50 }, () => allowDcaAdd(20, 20)) === false);

console.log("agent presets");
check("every agent preset riskPct <= 3%", Object.values(AGENT_PRESETS).every((p) => p.riskPct <= HARD_MAX_STAKE_PCT));

console.log("live collateral sizing (FREQ-SIZE + 3% of capital)");
const coll = liveCollateral({ available: 1000, balance: 1000, ratio: 0.95, slotsLeft: 5, stakePct: 10 });
check("slot size 190 capped to 3% of 1000 = 30", Math.abs(coll - 30) < 1e-9);
check("notional at hard lev <= 3% x 5 of capital", coll * hardLev(20) <= 1000 * 0.03 * 5 + 1e-9);
check("small slot below stake cap is kept", Math.abs(liveCollateral({ available: 100, balance: 1000, ratio: 0.95, slotsLeft: 5, stakePct: 3 }) - 19) < 1e-9);
check("stakePct 0 → collateral 0", liveCollateral({ available: 1000, balance: 1000, ratio: 0.95, slotsLeft: 1, stakePct: 0 }) === 0);

console.log("hardRiskVeto (code gate)");
const ok = { slPct: 1, tpPct: 2, leverage: 5, stakePct: 3 };
check("valid setup passes", hardRiskVeto(ok, feeRoi(5, 2), 20).length === 0);
check("leverage 10 vetoed", hardRiskVeto({ ...ok, leverage: 10 }, feeRoi(10, 2), 20).some((r) => r.includes("> 5 cap")));
check("leverage 25 vetoed (old cap no longer passes)", hardRiskVeto({ ...ok, slPct: 0.5, tpPct: 1, leverage: 25 }, feeRoi(25, 2), 20).some((r) => r.includes("> 5 cap")));
check("stake 5% vetoed", hardRiskVeto({ ...ok, stakePct: 5 }, feeRoi(5, 2), 20).some((r) => r.includes("> 3% cap")));
check("stake 30% vetoed", hardRiskVeto({ ...ok, stakePct: 30 }, feeRoi(5, 2), 20).some((r) => r.includes("> 3% cap")));
check("R:R < 1 vetoed", hardRiskVeto({ ...ok, slPct: 2, tpPct: 1.5 }, feeRoi(5, 2), 20).some((r) => r.startsWith("rr ")));
check("R:R = 1 passes", hardRiskVeto({ ...ok, slPct: 2, tpPct: 2 }, feeRoi(5, 2), 20).length === 0);
check("liq < 2x SL vetoed", hardRiskVeto({ ...ok, slPct: 12, tpPct: 24 }, feeRoi(5, 2), 0).some((r) => r.startsWith("liquidation")));
check("SL ROI 22.5% > 20% vetoed", hardRiskVeto({ ...ok, slPct: 4.5, tpPct: 9 }, feeRoi(5, 2), 20).some((r) => r.startsWith("SL ROI")));
check("SL ROI cap off (0) still enforces hard 20%", hardRiskVeto({ ...ok, slPct: 4.5, tpPct: 9 }, feeRoi(5, 2), 0).some((r) => r.startsWith("SL ROI")));
check("SL ROI tighter runtime cap (10%) applies", hardRiskVeto({ ...ok, slPct: 3, tpPct: 6 }, feeRoi(5, 2), 10).some((r) => r.startsWith("SL ROI")));
check("fee inversion vetoed", hardRiskVeto({ ...ok, slPct: 0.1, tpPct: 0.1 }, feeRoi(5, 2), 20).some((r) => r.startsWith("fee inversion")));
check("invalid SL vetoed", hardRiskVeto({ ...ok, slPct: 0 }, 0, 20).length > 0 && hardRiskVeto({ ...ok, slPct: NaN }, 0, 20).length > 0);

console.log("llmReview applies the hard gate before any provider call");
const setup: LlmSetup = {
  symbol: "HARDUSDT",
  interval: "1h",
  side: "SHORT",
  entryPrice: 1,
  prob: 0.7,
  confidence: 0.4,
  auc: 0.8,
  acc: 70,
  slPct: 1,
  tpPct: 2,
  leverage: 5,
  stakePct: 3,
  horizon: 1,
  samples: 100,
  score: 60,
  cGate: "no_signal",
  dcaOpen: false,
  klinesStatus: "fresh",
};
resetLlmVerdictCacheForTest();
const levBlocked = await llmReview("http://127.0.0.1:1", "flash", { ...setup, leverage: 10 });
check("llmReview leverage x10 → code skip", levBlocked?.verdict === "skip" && levBlocked.ms === 0 && levBlocked.reasons.some((r) => r.includes("> 5 cap")));
const stakeBlocked = await llmReview("http://127.0.0.1:1", "flash", { ...setup, stakePct: 10 });
check("llmReview stake 10% → code skip", stakeBlocked?.verdict === "skip" && stakeBlocked.reasons.some((r) => r.includes("> 3% cap")));
const roiBlocked = await llmReview("http://127.0.0.1:1", "flash", { ...setup, slPct: 4.5, tpPct: 9 });
check("llmReview SL ROI 22.5% → code skip", roiBlocked?.verdict === "skip" && roiBlocked.reasons.some((r) => r.startsWith("SL ROI")));

console.warn = origWarn;
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
