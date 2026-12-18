// ─── AGENT PRESETS — nguon duy most cho UI + engine + digest Telegram ────────
// Previous here HERCULES lech between auto-panel.tsx and engine.ts
// → panel set gate 66/0.78/76 in when backend chay 55/0.72/68. Mot nguon
// het lech sync. Chinh agent o here is ca panel, applyAgentPreset, hourly
// header same so.

import { HARD_MAX_STAKE_PCT } from "./hard-limits";

export type AgentId = "ATHENA" | "HERCULES" | "ZEUS" | "OLYMPUS";

export interface AgentPreset {
  riskPct: number;
  minAuc: number;
  minAcc: number;
  minScore: number;
  runTf: string[];
  cooldownMin: number;
  runnerSharePct: number;
  runnerTpMult: number;
  runnerTrailLock: number;
  slConfirmTicks: number;
}

/** Preset van hanh — engine apply when user chon Agent (OLYMPUS lock rieng). */
export const AGENT_PRESETS: Record<AgentId, AgentPreset> = {
  ATHENA: {
    riskPct: 10,
    minAuc: 0.80,
    minAcc: 78,
    minScore: 70,
    runTf: ["15m", "1h"],
    cooldownMin: 120,
    runnerSharePct: 30,
    runnerTpMult: 2,
    runnerTrailLock: 0.7,
    slConfirmTicks: 2,
  },
  // Balanced — khop gate in progress chay live / Telegram (55/0.72/68)
  HERCULES: {
    riskPct: 10,
    minAuc: 0.74,
    minAcc: 72,
    minScore: 60,
    runTf: ["5m", "15m", "1h"],
    cooldownMin: 60,
    runnerSharePct: 50,
    runnerTpMult: 2,
    runnerTrailLock: 0.5,
    slConfirmTicks: 2,
  },
  ZEUS: {
    riskPct: 10,
    minAuc: 0.72,
    minAcc: 68,
    minScore: 55,
    runTf: ["5m", "15m", "1h", "4h"],
    cooldownMin: 30,
    runnerSharePct: 70,
    runnerTpMult: 2.5,
    runnerTrailLock: 0.3,
    slConfirmTicks: 2,
  },
  OLYMPUS: {
    riskPct: 10,
    minAuc: 0.74,
    minAcc: 72,
    minScore: 60,
    runTf: ["15m", "1h"],
    cooldownMin: 60,
    runnerSharePct: 50,
    runnerTpMult: 2,
    runnerTrailLock: 0.5,
    slConfirmTicks: 2,
  },
};

// HARD-LIMITS — a preset can never ask for more than HARD_MAX_STAKE_PCT per trade
// (the literal riskPct values above are historical; engine clampStake also caps).
for (const preset of Object.values(AGENT_PRESETS)) {
  preset.riskPct = Math.min(preset.riskPct, HARD_MAX_STAKE_PCT);
}

export const AGENT_META: { id: AgentId; icon: string; desc: string }[] = [
  { id: "ATHENA", icon: "♻️", desc: "Safe" },
  { id: "HERCULES", icon: "☣️", desc: "Balanced" },
  { id: "ZEUS", icon: "🔱", desc: "Aggressive" },
  { id: "OLYMPUS", icon: "👑", desc: "Elliott 🏵" },
];

export function agentPresetOf(id: string | null | undefined): AgentPreset {
  const k = (id || "HERCULES") as AgentId;
  return AGENT_PRESETS[k] ?? AGENT_PRESETS.HERCULES;
}

/** Header digest: [riskPct, minScore, minAuc, minAcc] */
export function agentGateTuple(id: string | null | undefined): [number, number, number, number] {
  const p = agentPresetOf(id);
  return [p.riskPct, p.minScore, p.minAuc, p.minAcc];
}

export function agentIconOf(id: string | null | undefined): string {
  const m = AGENT_META.find((x) => x.id === (id || "HERCULES"));
  return m?.icon ?? "⚖";
}
