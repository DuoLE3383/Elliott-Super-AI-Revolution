// BRAKE-MAIN — result-feedback brake for the main book (methodId != flash*).
// Reads the last N closed main trades from DB; no model, no new analytics.
// States: NORMAL -> CAUTIOUS (enforce: stake x0.5) -> PAUSED (enforce: block).
// PAUSED admits 1 probe entry per BRAKE_PROBE_MIN minutes so the sliding
// window keeps updating and the brake can release itself.
// Modes (BRAKE_MODE): off | shadow (default — log only) | enforce.
// NOTE: the flash book has its own route and is never gated here.

import { db } from "./db";

const N = Number(process.env.BRAKE_N || 20);
const WR_PAUSE = Number(process.env.BRAKE_WR || 0.45);
const EXP_PAUSE = Number(process.env.BRAKE_EXP || 0);
const WR_CAUT = Number(process.env.BRAKE_WR_CAUT || 0.5);
const EXP_CAUT = Number(process.env.BRAKE_EXP_CAUT || 0.3);
const PROBE_MS = Number(process.env.BRAKE_PROBE_MIN || 45) * 60_000;
const LOG_MS = 5 * 60_000;

type Mode = "off" | "shadow" | "enforce";
export type BrakeState = "NORMAL" | "CAUTIOUS" | "PAUSED";
export type BrakeVerdict = {
  allow: boolean;
  state: BrakeState;
  stakeMul: number;
  why: string;
  mode: Mode;
  wr: number;
  exp: number;
};

function mode(): Mode {
  const m = (process.env.BRAKE_MODE || "shadow").trim().toLowerCase();
  return m === "off" || m === "enforce" ? (m as Mode) : "shadow";
}

let lastProbeAt = 0;
let lastLogAt = 0;

export async function brakeGate(methodId?: string | null): Promise<BrakeVerdict> {
  const md = mode();
  const meta = { mode: md, wr: NaN, exp: NaN };
  if (md === "off" || N <= 0) {
    return { allow: true, state: "NORMAL", stakeMul: 1, why: "off", ...meta };
  }
  // flash book is governed by its own gates (TTL etc.), never by this brake
  if (methodId && String(methodId).toLowerCase().startsWith("flash")) {
    return { allow: true, state: "NORMAL", stakeMul: 1, why: "flash-scope", ...meta };
  }
  try {
    const rows = await db.autoTrade.findMany({
      where: { status: "closed", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
      orderBy: { exitTime: "desc" },
      take: N,
      select: { pnlPct: true },
    });
    if (rows.length < N) {
      return { allow: true, state: "NORMAL", stakeMul: 1, why: "warmup " + rows.length + "/" + N, ...meta };
    }
    const pnls = rows.map((r) => Number(r.pnlPct) || 0);
    const wr = pnls.filter((x) => x > 0).length / pnls.length;
    const exp = pnls.reduce((a, b) => a + b, 0) / pnls.length;
    const paused = wr < WR_PAUSE || exp <= EXP_PAUSE;
    const cautious = !paused && (wr < WR_CAUT || exp < EXP_CAUT);
    const state: BrakeState = paused ? "PAUSED" : cautious ? "CAUTIOUS" : "NORMAL";
    if (md === "shadow") {
      // log-only: throttled summary so shadow mode stays visible but quiet
      if (state !== "NORMAL") {
        const now = Date.now();
        if (now - lastLogAt > LOG_MS) {
          lastLogAt = now;
          console.log("[brake] shadow " + state + " wr " + (wr * 100).toFixed(0) + "% exp " + exp.toFixed(2) + " (N=" + pnls.length + ")");
        }
      }
      return { allow: true, state, stakeMul: 1, why: "shadow", ...meta, wr, exp };
    }
    // enforce
    if (paused) {
      const now = Date.now();
      if (now - lastProbeAt > PROBE_MS) {
        lastProbeAt = now;
        return { allow: true, state, stakeMul: 0.5, why: "probe", ...meta, wr, exp };
      }
      return { allow: false, state, stakeMul: 0, why: "wr " + (wr * 100).toFixed(0) + "% exp " + exp.toFixed(2), ...meta, wr, exp };
    }
    return { allow: true, state, stakeMul: cautious ? 0.5 : 1, why: cautious ? "cautious" : "ok", ...meta, wr, exp };
  } catch (e) {
    // fail-open: a brake error must never block trading
    console.error("[brake] gate error (fail-open): " + (e instanceof Error ? e.message : e));
    return { allow: true, state: "NORMAL", stakeMul: 1, why: "error", ...meta, wr: NaN, exp: NaN };
  }
}
