export const runtime = "nodejs";
// ─── /api/llm/stats-dive — LLM phan tich nguyen nhan goc above thong ke that ──
// POST (no body) → LlmTextResult { ok, text, detail, ms, url, model, prompt }.
// Gom StatsSnapshot (same nguon voi /api/stats — MOT nguon not the lech),
// Prompt is English-only long-form RCA. Does not touch engine state.
// Timeout floor 300s (up to 600s) — deeper generation than go/skip verdicts.
// 0.2.36: ket qua dive — ke ca fail — is LUU enter bang DiveReport (before gio
// chay xong only current above UI roi mat, not so sanh doc is). POST tra ngay,
// viec luu chay nen; GET ?limit → lich su cac lan dive already luu.

import { NextRequest, NextResponse } from "next/server";
import { engineSnapshot } from "@/lib/engine";
import { db } from "@/lib/db";
import { buildStatsSnapshot } from "@/lib/stats";
import { llmEnvEndpoint, llmStatsDive, LLM_MODEL_DEFAULT, LLM_TIMEOUT_MS, LLM_URL_DEFAULT } from "@/lib/llm";
import { pval } from "@/lib/params";

export const dynamic = "force-dynamic";

/** endpoint: env LLM_URL/LLAMA_SERVER_URL win → cfg engine → default —
 *  same thu tu uu tien voi /api/llm/test and /api/llm/review */
function resolveEndpoint(): { url: string; model: string } {
  const { url: envUrl, model: envModel } = llmEnvEndpoint();
  let cfgUrl = "";
  let cfgModel = "";
  try {
    const snap = engineSnapshot();
    cfgUrl = snap.cfg.llmUrl ?? "";
    cfgModel = snap.cfg.llmModel ?? "";
  } catch {
    // engine not yet init — still goi is voi default
  }
  return {
    url: envUrl || cfgUrl || LLM_URL_DEFAULT,
    model: envModel || cfgModel || LLM_MODEL_DEFAULT,
  };
}

// stripActions: drop the Actions block. Parameter proposals from the LLM are
// not backed by enough samples; the verdict already states when more n is needed.
function stripActions(text: string): string {
  const i = text.indexOf("**Actions**");
  return i === -1 ? text : text.slice(0, i).trimEnd();
}

export async function POST() {
  const { url, model } = resolveEndpoint();
  const snap = await buildStatsSnapshot();
  // Prefer engine cfg timeout when higher; floor 300s, cap 600s for long-form English RCA
  let timeoutMs = Math.max(pval("LLM_TIMEOUT_MS", LLM_TIMEOUT_MS), 300_000);
  try {
    const sec = engineSnapshot().cfg?.llmTimeoutSec;
    if (typeof sec === "number" && sec >= 60) timeoutMs = Math.min(600_000, Math.max(timeoutMs, sec * 1000));
  } catch {
    /* engine not ready */
  }
  const r = await llmStatsDive(url, model, JSON.stringify(snap), timeoutMs);
  // (OpenRouter) giu nguyen Actions — model lon + du sample thi actions co gia tri, khong strip nhu thoi local 7B
  // luu bai phan tich enter DB — fire-and-forget, ke ca !ok (error LLM also is du
  // kien dang nho: "hom that no dead, not audit is"); error luu only log.
  const modelName = (r.model ?? model ?? "").slice(0, 80);
  void db.diveReport
    .create({
      data: {
        source: "stats-dive",
        model: modelName || "unknown",
        ok: r.ok === true,
        ms: Math.max(0, Math.round(r.ms ?? 0)),
        text: (r.text ?? "").slice(0, 20_000),
        detail: r.detail ? r.detail.slice(0, 500) : null,
      },
    })
    .catch((e: unknown) => console.log("[stats-dive] failed to save DiveReport:", e instanceof Error ? e.message : e));
  return NextResponse.json(r);
}

// GET ?limit=10 → lich su cac lan dive already luu (new before) — UI /ai hien thi
// "dot before LLM ket luan gi" to doi chieu su thay change ket luan theo thoi gian.
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const n = Number(sp.get("limit"));
  const limit = Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 1), 50) : 10;
  try {
    const rows = await db.diveReport.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return NextResponse.json({
      reports: rows.map((r) => ({
        id: r.id,
        source: r.source,
        model: r.model,
        ok: r.ok,
        ms: r.ms,
        text: r.text,
        detail: r.detail,
        createdAt: r.createdAt.toISOString(),
      })),
    });
  } catch {
    // bang not yet has (DB old not yet bootstrap xong) → lich su rong, UI still chay
    return NextResponse.json({ reports: [] });
  }
}
