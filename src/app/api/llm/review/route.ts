// ─── /api/llm/review — silent server-side LLM risk officer ───────────────────
// POST { url?, model?, setup } → LlmVerdict | { verdict: null }
//
// The browser never talks to the the LLM pool directly anymore: a direct
// browser → http://127.0.0.1:8888 fetch dies on mixed-content/CORS as soon as
// the app is served over HTTPS. Instead the browser posts the setup to this
// same-origin route and the SERVER calls the local LLM — no CORS, no mixed
// content, works identically on localhost and on a VPS.
//
// Priority for the endpoint: LLM_URL / LLM_MODEL env override → body url/model
// (kept from the old panel config in localStorage) → built-in defaults.
//
// FAIL-CLOSED (engine.ts is the source of truth): a null verdict (pool dead,
// timeout, bad JSON) blocks the entry — never proceeds without the officer.
// A small circuit breaker backs
// off for 10 minutes after 3 consecutive failures so a dead the LLM pool never
// stalls every entry attempt by its connect/timeout window.

import { NextRequest, NextResponse } from "next/server";
import { llmEnvEndpoint, llmReview, LLM_TIMEOUT_MS, LLM_URL_DEFAULT, LLM_MODEL_DEFAULT, type LlmSetup } from "@/lib/llm";
import { pval } from "@/lib/params";

export const dynamic = "force-dynamic";

// ⏱ BANG LLM_TIMEOUT_MS — llama 7B chay CPU/GPU-mot-phan need 30-90s cho 1
// verdict; timeout 10s old is "timeout chac chan" voi phan cung that. Ke hac
// old "do stall duong enter trade" KHONG con correct: engine goi llmReview truc
// tiep (90s), route this only phuc vu llmReviewViaApi (browser) — hai ben
// must same nhip, if not browser cho 95s in when server already buong 10s.
// Doc pval TAI LUC GOI (not cache module) — chinh LLM_TIMEOUT_MS above
// panel /ai has hieu luc cho request ke tiep, not need restart.
const attemptTimeoutMs = () => pval("LLM_TIMEOUT_MS", LLM_TIMEOUT_MS);
const BREAKER_TRIP = 3;
const BREAKER_COOLDOWN_MS = 10 * 60_000;

let fails = 0;
let quietUntil = 0;

const asStr = (v: unknown, re: RegExp): string | null =>
  typeof v === "string" && re.test(v.trim()) ? v.trim() : null;

export async function POST(req: NextRequest) {
  if (Date.now() < quietUntil) {
    return NextResponse.json({ verdict: null, detail: "breaker-backoff" });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const setup = body.setup as LlmSetup | undefined;
  if (!setup || typeof setup.symbol !== "string" || typeof setup.side !== "string") {
    return NextResponse.json({ error: "bad_setup" }, { status: 400 });
  }

  // endpoint resolution: env wins (LLM_URL or bi danh LLAMA_SERVER_URL) →
  // client-passed (old panel config) → default
  const env = llmEnvEndpoint();
  const url =
    asStr(env.url, /^https?:\/\/\S{1,150}$/) ??
    asStr(body.url, /^https?:\/\/\S{1,150}$/) ??
    LLM_URL_DEFAULT;
  const model =
    asStr(env.model, /^.{1,60}$/) ?? asStr(body.model, /^.{1,60}$/) ?? LLM_MODEL_DEFAULT;

  const v = await llmReview(url, model, setup, attemptTimeoutMs());
  if (v) {
    fails = 0;
    return NextResponse.json(v);
  }

  fails += 1;
  if (fails >= BREAKER_TRIP) {
    quietUntil = Date.now() + BREAKER_COOLDOWN_MS;
    fails = 0;
    console.log(`[llm] the LLM pool unreachable ×${BREAKER_TRIP} — backing off 10 min (${url})`);
  }
  return NextResponse.json({ verdict: null, detail: "no-verdict" });
}
