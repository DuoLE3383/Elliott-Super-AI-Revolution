// ─── /api/llm/test — duyet thu MOT trade qua correct duong risk officer ──────────
// POST (no body) → LlmDebugResult (prompt / raw / verdict / ms / detail / setupSource)
//
// Muc dich: the LLM pool is inference-only (KHONG has gi to "train"), should nut
// test above /ai gui mot setup qua DUNG ham llmReview production — same system
// prompt, same rubric, same duong parse JSON — to user thay is:
//   • the LLM pool con live not, phan hoi fast bao nhieu (ms)
//   • model noi gi voi setup DO (verdict go/skip + ly do)
//   • prompt that will is gui when engine duyet trade that
// Setup dung cho test (v0.2.24): THAT TRUOC — ung vien tot most in scan
// gan most of engine (correct bo loc auto-cycle), dan nhan setupSource; only when
// engine not yet has scan new dung setup GIA mid-strength (before here is mac dinh
// → LLM hay skip because acc/samples yeu — user tuong model ngheo, that exit is gia).
// Route this BYPASS circuit breaker of /api/llm/review (3 hong lien tiep →
// nghi 10 phut) — user bam nut then muon check NGAY, not muon an backoff.
// Not open trade, not dung engine state, not write DB.

import { NextResponse } from "next/server";
import { engineSnapshot } from "@/lib/engine";
import { llmTestSetup } from "@/lib/autotrade";
import { llmEnvEndpoint, llmReviewDebug, LLM_MODEL_DEFAULT, LLM_TIMEOUT_MS, LLM_URL_DEFAULT, type LlmSetup } from "@/lib/llm";
import { pval } from "@/lib/params";

export const dynamic = "force-dynamic";

/** endpoint: env LLM_URL/LLAMA_SERVER_URL (bi danh) win → cfg engine already sync
 *  → mac dinh params.ts — CUNG helper voi route review to hai duong not lech */
function resolveEndpoint(): { url: string; model: string } {
  const { url: envUrl, model: envModel } = llmEnvEndpoint();
  let cfgUrl = "";
  let cfgModel = "";
  try {
    const snap = engineSnapshot();
    cfgUrl = snap.cfg.llmUrl ?? "";
    cfgModel = snap.cfg.llmModel ?? "";
  } catch {
    // engine not yet init — still test is voi default
  }
  return {
    url: envUrl || cfgUrl || LLM_URL_DEFAULT,
    model: envModel || cfgModel || LLM_MODEL_DEFAULT,
  };
}

/** setup gia mid-strength — only dung when engine not yet has scan nao; du yeu to
 *  thay LLM neu ly do, and setupSource noi ro here is GIA */
const SAMPLE: LlmSetup = {
  symbol: "BTCUSDT",
  interval: "15m",
  side: "LONG",
  prob: 0.62,
  confidence: 0.24,
  auc: 0.72,
  acc: 58.3,
  slPct: 1.2,
  tpPct: 2.4,
  leverage: 5,
  stakePct: 25,
  horizon: 8,
  samples: 1200,
};

export async function POST() {
  const { url, model } = resolveEndpoint();
  // setup THAT before — top scan engine; fallback GIA only when not yet quet lan nao
  let setup: LlmSetup = SAMPLE;
  let setupSource = "Sample mid-strength setup (the engine has no scan data for a live setup).";
  try {
    const snap = engineSnapshot();
    // 0.3.2 — duyet thu voi san HIEU LUC (DQF tu hoc de cfg when bat): same bo
    // loc engine that dung, not con "preview bang san different engine"
    const fl = snap.floors;
    const cfgEff = fl
      ? { ...snap.cfg, minScore: fl.minScore, minAuc: fl.minAuc, minAcc: fl.minAcc }
      : snap.cfg;
    const picked = llmTestSetup(snap.scan?.rows ?? [], cfgEff, snap.leverage);
    if (picked) {
      setup = picked.setup;
      setupSource = picked.source;
    }
  } catch {
    // engine not yet init — giu setup gia
  }
  const dbg = await llmReviewDebug(url, model, setup, pval("LLM_TIMEOUT_MS", LLM_TIMEOUT_MS)); // llama CPU/tunnel has the 30-90s/verdict — panel /ai chinh is
  return NextResponse.json({ ...dbg, setupSource });
}
