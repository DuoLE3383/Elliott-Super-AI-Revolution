export const runtime = 'nodejs';
// ─── /api/ai-info — trang "AI & Settings": model hoc gi, hoc bao nhieu ────────
// GET → gom mot cho cho trang /ai:
//   runs        — lich su train/finetune (FinetuneRun DB) + champion each combo
//   autoStats   — kinh nghiem dry-run: so closed trade/win → so mau bai hoc model nhan
//   reliability — bang do tin cay prob compute above du lieu THAT (not must val):
//                 trade dry-run already close + PHE suggestions already cham outcome
//   engine      — cfg current hanh (gate/leverage/stake/DCA/LLM…), workers, llmLast,
//                 cycle status, syncedAt
//   llm         — ping the LLM pool /health + fail mode (LLM_FAIL_CLOSED)
//   knobs       — toan bo tham so params.ts read-only, theo nhom
//   build       — build-id of ban in progress chay (so voi git HEAD)
// Not write gi — thuan read-only.

import { readFileSync } from "fs";
import { NextResponse } from "next/server";
import path from "path";
import { db } from "@/lib/db";
import { engineSnapshot } from "@/lib/engine";
import { llmApiKey, resolveLlmEndpoint, pingFailureDetail } from "@/lib/llm";
import {
  BCAST_ACC_MIN,
  BCAST_AUC_MIN,
  BCAST_PL1_MIN,
  BCAST_REPEAT_MS,
  BCAST_SCORE_MIN,
  BCAST_TOP_N,
  BCAST_VOL_MIN,
  CALIBRATE,
  LESSON_WEIGHT,
  LIVE_FLUSH_MS,
  LIVE_HEARTBEAT_MS,
  LIVE_MAX_AGE_MS,
  LIVE_POLL_MS,
  LIVE_REPAIR_MS,
  LIVE_TICKER_MS,
  LIVE_WS_PROBE_MS,
  LIVE_WS_STALE_MS,
  LLM_FAIL_CLOSED,
  LLM_MODEL_DEFAULT,
  LLM_TIMEOUT_MS,
  LLM_URL_DEFAULT,
  MAX_DIFFICULTY,
  NEAR_FRAC,
  NOISE_BAND,
  PLATT_MIN_VAL,
  PRESSURE_CAP_SHORT,
  PRESSURE_FLOOR_LONG,
  PROB_CAP,
  REGRESS_EPS,
  SCAN_FRESH_MS,
  SCAN_TTL,
  SESS_INTERVAL,
  SESS_KLINE_COUNT,
  SESS_SYMBOL,
  SIBLING_DISCOUNT,
  TICKERS_TTL,
  TUNE_GRID,
  UNIVERSE_INTERVAL,
  UNIVERSE_MIN_CANDLES,
  UNIVERSE_SCAN_MS,
  UNIVERSE_TOP,
  XGB_GRID,
  pval,
  xgbBase,
} from "@/lib/params";

export const dynamic = "force-dynamic";

/** build-id of ban in progress chay (giong /api/build-id — 2 vi tri cwd of standalone) */
function readBuildId(): string {
  for (const p of [
    path.join(process.cwd(), "public", "build-id.txt"),
    path.join(process.cwd(), "..", "public", "build-id.txt"),
  ]) {
    try {
      const v = readFileSync(p, "utf8").trim();
      if (v) return v;
    } catch {
      // thu vi tri ke tiep
    }
  }
  return "unknown";
}

// ─── Reliability theo prob — compute above du lieu THAT, not must val ─────────
// prob hien thi luon THEO PHIA (SHORT → 1−p) should bucket gom ca LONG lan SHORT
// enter same he quy chieu "tin phia that bao nhieu %". Thang = ket qua that of
// trade/PHE (not must acc tap val). flat of PHE is loai khoi mau.

const BUCKETS: { label: string; lo: number; hi: number }[] = [
  { label: "50–60%", lo: 0.5, hi: 0.6 },
  { label: "60–70%", lo: 0.6, hi: 0.7 },
  { label: "70–80%", lo: 0.7, hi: 0.8 },
  { label: "80%+", lo: 0.8, hi: 1.01 },
];

interface RelBucket {
  label: string;
  n: number;
  wins: number;
  wr: number; // %, 1 chu so; -1 = not yet du mau
}

function bucketize(rows: { p: number; won: boolean }[]): { n: number; buckets: RelBucket[] } {
  const buckets: RelBucket[] = BUCKETS.map((b) => ({ label: b.label, n: 0, wins: 0, wr: -1 }));
  let n = 0;
  for (const r of rows) {
    if (!(r.p >= 0.5)) continue; // below 0.5 after flip phia = du lieu co, skip
    const i = BUCKETS.findIndex((b) => r.p >= b.lo && r.p < b.hi);
    if (i < 0) continue;
    buckets[i].n += 1;
    if (r.won) buckets[i].wins += 1;
    n += 1;
  }
  for (const b of buckets) b.wr = b.n > 0 ? Math.round((b.wins / b.n) * 1000) / 10 : -1;
  return { n, buckets };
}

/** ping the LLM pool — Risk Officer live hay dead, tra kem do tre + CHI TIET error
 *  (detail) to badge /ai noi is LA SAO thay because only "NOT reachable · 2ms".
 *  KHONG only kiem /health: app nao also has the has /health (app Tarot tung nam
 *  same VPS cong 8888 voi /health tra 200 → badge "Connected" gia). Kiem them
 *  GET /v1/models — only the LLM pool/may tuong thich OpenAI new has, and KHONG
 *  ton GPU. Khi llama chay --api-key, /v1/models doi Bearer (llmApiKey).
 *  detail: "health http-<code>" / "models http-<code>" (models http-404 = cong
 *  that KHONG must llama) or ma error mang (ENOTFOUND/ECONNREFUSED/timeout…). */
async function pingLlm(url: string): Promise<{ ok: boolean; ms: number; detail?: string }> {
  const t0 = Date.now();
  const base = url.replace(/\/+$/, "").replace(/\/v1$/, "");
  const headers: Record<string, string> = llmApiKey() ? { Authorization: `Bearer ${llmApiKey()}` } : {};
  try {
    // OpenRouter khong co /health (404) — ping thang /v1/models
    if (url.includes("openrouter.ai")) {
      const models = await fetch(`${base}/v1/models`, {
        signal: AbortSignal.timeout(3500),
        cache: "no-store",
        headers,
      });
      return models.ok
        ? { ok: true, ms: Date.now() - t0 }
        : { ok: false, ms: Date.now() - t0, detail: `models http-${models.status}` };
    }
    const health = await fetch(`${base}/health`, {
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
      headers,
    });
    if (!health.ok) return { ok: false, ms: Date.now() - t0, detail: `health http-${health.status}` };
    // buoc 2 — correct is mot LLM server hay only is app different in progress chiem cong?
    const models = await fetch(`${base}/v1/models`, {
      signal: AbortSignal.timeout(3500),
      cache: "no-store",
      headers,
    });
    return models.ok
      ? { ok: true, ms: Date.now() - t0 }
      : { ok: false, ms: Date.now() - t0, detail: `models http-${models.status}` };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, detail: pingFailureDetail(e) };
  }
}

/** mot dong champion — best-ever of 1 combo symbol×interval */
type ChampRow = {
  symbol: string;
  interval: string;
  acc: number;
  auc: number;
  params: unknown;
  createdAt: string;
};

export async function GET() {
  // 1) engine snapshot — cfg current hanh + workers + llmLast + cycle (not nem when not yet sync)
  let engine: ReturnType<typeof engineSnapshot> | null = null;
  try {
    engine = engineSnapshot();
  } catch {
    engine = null;
  }
  // env (LLM_URL or bi danh LLAMA_SERVER_URL) win → cfg engine → default
  // (before here only nhin cfg — env change roi badge still ping URL old).
  // urlSource noi ro URL in progress an tu where: "env" (correct thiet ke) / "engine"
  // (cfg sync tu browser — env CHUA set!) / "default" (not cau hinh gi).
  const ep = resolveLlmEndpoint({
    url: engine?.cfg?.llmUrl,
    model: engine?.cfg?.llmModel,
  });
  const llmUrl = ep.url;
  const urlSource = ep.source;

  // 2) runs + auto stats + PHE suggestions + llm ping — song song, error DB not dead route
  let runsError = false;
  let tradesError = false;
  let pheError = false;
  let autopsyError = false;
  // mot dong autopsy hien thi above /ai — du hinh dang tu JSON in cot autopsy
  type AutopsyRow = {
    symbol: string;
    interval: string;
    side: string;
    exitKind: string | null;
    pnlPct: number | null;
    exitTime: string | null;
    tag: string;
    why: string[];
    lesson: string;
    ev: { mfePct?: number; maePct?: number; rMultiple?: number; durMin?: number } | null;
  };
  // ⚠ THU TU DESTRUCTURE PHAI KHOP THU TU Promise.all ben below (0.2.28 tung
  // chen 2 promise autopsy TRUOC query champion but quen day champRows down
  // cuoi → champRows nhan nhanh count autopsy (so 0) → `champions: 0` → trang
  // /ai MAT CA card champion VA card autopsy dem wrong — error that 01/11).
  const [runsRaw, tradesRaw, pheRaw, llm, autopsyCount, autopsyRows, champRows] = await Promise.all([
    db.finetuneRun
      .findMany({ orderBy: { createdAt: "desc" }, take: 400 })
      .then((rows) =>
        rows.map((r) => ({
          id: r.id,
          symbol: r.symbol,
          interval: r.interval,
          kind: r.kind,
          samples: r.samples,
          valSamples: r.valSamples,
          acc: r.acc,
          auc: r.auc,
          logloss: r.logloss,
          trees: r.trees,
          horizon: r.horizon,
          params: safeJson(r.params),
          applied: r.applied,
          createdAt: r.createdAt.toISOString(),
        })),
      )
      .catch(() => {
        runsError = true;
        return [];
      }),
    db.autoTrade
      .findMany({ select: { status: true, side: true, prob: true, pnlPct: true } })
      .then((rows) => {
        // DB luu "open"/"closed" (thuong) — ban old loc nham "OPEN" chu hoa lam
        // trade in progress open is dem is already close
        const closed = rows.filter((r) => r.status === "closed" && r.prob != null && r.pnlPct != null);
        const wins = rows.filter((r) => r.status !== "open" && (r.pnlPct ?? 0) > 0).length;
        return {
          opened: rows.length,
          closed: rows.filter((r) => r.status !== "open").length,
          wins,
          rows: closed.map((r) => ({
            p: r.side === "SHORT" ? 1 - (r.prob ?? 0.5) : (r.prob ?? 0.5),
            won: (r.pnlPct ?? 0) > 0,
          })),
        };
      })
      .catch(() => {
        tradesError = true;
        return { opened: 0, closed: 0, wins: 0, rows: [] as { p: number; won: boolean }[] };
      }),
    db.suggestion
      .findMany({
        where: { outcome: { not: null }, bias: { not: "NEUTRAL" } },
        select: { bias: true, prob: true, outcome: true },
        take: 2000,
        orderBy: { createdAt: "desc" },
      })
      .then((rows) =>
        rows
          .filter((r) => r.outcome === "win" || r.outcome === "loss") // flat → not compute hit-rate
          .map((r) => ({
            p: r.bias === "SHORT" ? 1 - r.prob : r.prob,
            won: r.outcome === "win",
          })),
      )
      .catch(() => {
        pheError = true;
        return [] as { p: number; won: boolean }[];
      }),
    pingLlm(llmUrl),
    // tong so trade already is giai phau (badge tong above /ai)
    db.autoTrade
      .count({ where: { status: "closed", autopsy: { not: null } } })
      .catch(() => 0),
    // 8 autopsy gan most (CA win lan loss) — nguyen cot autopsy is JSON
    db.autoTrade
      .findMany({
        where: { status: "closed", autopsy: { not: null } },
        orderBy: { exitTime: "desc" },
        take: 8,
      })
      .then((rows) =>
        rows
          .map((r): AutopsyRow | null => {
            if (!r.autopsy) return null;
            const a = safeJson(r.autopsy) as { tag?: unknown; why?: unknown; lesson?: unknown; ev?: unknown } | null;
            if (!a?.lesson) return null;
            return {
              symbol: r.symbol,
              interval: r.interval,
              side: r.side,
              exitKind: r.exitKind,
              pnlPct: r.pnlPct,
              exitTime: r.exitTime?.toISOString() ?? null,
              tag: typeof a.tag === "string" ? a.tag : "",
              why: Array.isArray(a.why) ? a.why.filter((x): x is string => typeof x === "string").slice(0, 3) : [],
              lesson: String(a.lesson),
              ev: (a.ev ?? null) as AutopsyRow["ev"],
            };
          })
          .filter((x): x is AutopsyRow => x != null),
      )
      .catch(() => {
        autopsyError = true;
        return [] as AutopsyRow[];
      }),
    // champion each combo — best-ever above TOAN BO lich su: distinct theo
    // symbol×interval above bang xep AUC decrease dan (hoa → ACC → new most).
    // Previous here champion is compute CHI above 400 run new most should after vai luot
    // train-all (~90 run/luot) cac combo old is roi khoi danh sach — trang /ai
    // coi nhu mat champion of chung.
    db.finetuneRun
      .findMany({
        orderBy: [{ createdAt: "desc" }], // HOTFIX: champion was best-ever AUC on 44k runs, max 0.99 vs avg 0.62, winner's curse. Use latest.
        distinct: ["symbol", "interval"],
        take: 400, // >400 combo then new cat — thuc te xa voi so combo in progress chay
        select: { symbol: true, interval: true, acc: true, auc: true, params: true, createdAt: true },
      })
      .then((rows) =>
        rows.map(
          (r): ChampRow => ({
            symbol: r.symbol,
            interval: r.interval,
            acc: r.acc,
            auc: r.auc,
            params: safeJson(r.params),
            createdAt: r.createdAt.toISOString(),
          }),
        ),
      )
      .catch(() => [] as ChampRow[]),
  ]);

  // 3) knobs — read-only, theo nhom (nguon: params.ts — MOT file config)
  const knobGroups = [
    {
      name: "Quality gate",
      note: "Live values come from the Auto panel (cfg.minScore/minAuc/minAcc) — these are defaults.",
      items: [
        ["BCAST_SCORE_MIN", BCAST_SCORE_MIN],
        ["BCAST_AUC_MIN", BCAST_AUC_MIN],
        ["BCAST_ACC_MIN", BCAST_ACC_MIN],
      ],
    },
    {
      name: "5-minute broadcast",
      note: "Telegram top-coin broadcast.",
      items: [
        ["BCAST_VOL_MIN", BCAST_VOL_MIN],
        ["BCAST_PL1_MIN", `${BCAST_PL1_MIN}%`],
        ["BCAST_TOP_N", BCAST_TOP_N],
        ["BCAST_REPEAT_MS", `${BCAST_REPEAT_MS / 3_600_000}h`],
        ["PRESSURE_FLOOR_LONG", PRESSURE_FLOOR_LONG],
        ["PRESSURE_CAP_SHORT", PRESSURE_CAP_SHORT],
      ],
    },
    {
      name: "Train / Prob",
      note: "Knobs that directly affect Prob and model quality.",
      items: [
        ["MAX_DIFFICULTY", MAX_DIFFICULTY],
        ["NOISE_BAND", NOISE_BAND],
        ["LESSON_WEIGHT", LESSON_WEIGHT],
        ["CALIBRATE", String(CALIBRATE)],
        ["PLATT_MIN_VAL", PLATT_MIN_VAL],
        ["TUNE_GRID", String(pval("TUNE_GRID", TUNE_GRID))],
      ],
    },
    {
      name: "Champion–challenger + confluence",
      note: "Candidate grid + probability cap after multi-TF confluence.",
      items: [
        ["XGB_BASE", xgbBase()], // base + override runtime (panel /ai)
        ["XGB_GRID", XGB_GRID.map((g) => g.name).join(", ")],
        ["REGRESS_EPS", REGRESS_EPS],
        ["NEAR_FRAC", NEAR_FRAC],
        ["SIBLING_DISCOUNT", SIBLING_DISCOUNT],
        ["PROB_CAP", PROB_CAP],
      ],
    },
    {
      name: "LLM Risk Officer (default)",
      note: "Qwen via the LLM pool — risk review only, never used for training.",
      items: [
        ["LLM_URL_DEFAULT", LLM_URL_DEFAULT],
        ["LLM_MODEL_DEFAULT", LLM_MODEL_DEFAULT],
        ["LLM_TIMEOUT_MS", `${pval("LLM_TIMEOUT_MS", LLM_TIMEOUT_MS) / 1000}s`],
        ["LLM_FAIL_CLOSED", String(LLM_FAIL_CLOSED)],
      ],
    },
    {
      name: "Universe / sessions / scan cadence",
      note: "Universe scan + broadcast + session alerts.",
      items: [
        ["UNIVERSE_INTERVAL", UNIVERSE_INTERVAL],
        ["UNIVERSE_SCAN_MS", `${UNIVERSE_SCAN_MS / 3_600_000}h`],
        ["UNIVERSE_TOP", pval("UNIVERSE_TOP", UNIVERSE_TOP)],
        ["UNIVERSE_MIN_CANDLES", UNIVERSE_MIN_CANDLES],
        ["SESS_SYMBOL", pval("SESS_SYMBOL", SESS_SYMBOL)],
        ["SESS_INTERVAL", SESS_INTERVAL],
        ["SESS_KLINE_COUNT", SESS_KLINE_COUNT],
        ["SCAN_FRESH_MS", `${SCAN_FRESH_MS / 60_000}m`],
        ["SCAN_TTL", `${SCAN_TTL / 60_000}m`],
        ["TICKERS_TTL", `${TICKERS_TTL / 1000}s`],
      ],
    },
    {
      name: "Chart realtime (LIVE)",
      note: "SSE /api/stream — follows Binance kline websocket.",
      items: [
        ["LIVE_FLUSH_MS", `${LIVE_FLUSH_MS / 1000}s`],
        ["LIVE_POLL_MS", `${LIVE_POLL_MS / 1000}s`],
        ["LIVE_TICKER_MS", `${LIVE_TICKER_MS / 1000}s`],
        ["LIVE_HEARTBEAT_MS", `${LIVE_HEARTBEAT_MS / 1000}s`],
        ["LIVE_MAX_AGE_MS", `${LIVE_MAX_AGE_MS / 60_000}m`],
        ["LIVE_REPAIR_MS", `${LIVE_REPAIR_MS / 1000}s`],
        ["LIVE_WS_PROBE_MS", `${LIVE_WS_PROBE_MS / 1000}s`],
        ["LIVE_WS_STALE_MS", `${LIVE_WS_STALE_MS / 1000}s`],
      ],
    },
  ];

  return NextResponse.json(
    {
      runs: runsRaw,
      champions: champRows,
      autoStats: {
        opened: tradesRaw.opened,
        closed: tradesRaw.closed,
        wins: tradesRaw.wins,
        // so sample "kinh nghiem" model nhan enter train: each closed trade lap LESSON_WEIGHT lan
        lessonSamples: tradesRaw.closed * LESSON_WEIGHT,
        lessonWeight: LESSON_WEIGHT,
      },
      // bang do tin cay prob above du lieu THAT (not must val split)
      reliability: {
        trades: bucketize(tradesRaw.rows),
        phe: bucketize(pheRaw),
        errors: { trades: tradesError, phe: pheError },
      },
      // giai phau trade (autopsy 0.2.28) — tong + 8 bai gan most, win lan loss
      autopsies: { n: autopsyCount, recent: autopsyRows, error: autopsyError },
      db: { runsError },
      build: readBuildId(),
      engine: engine
        ? {
            synced: engine.synced,
            syncedAt: engine.syncedAt,
            pairs: engine.pairs,
            cfg: engine.cfg,
            leverage: engine.leverage,
            workers: engine.workers,
            telegram: engine.telegram,
            llmLast: engine.llmLast,
            cycle: engine.cycle,
          }
        : null,
      llm: { url: llmUrl, urlSource, ping: llm, failClosed: engine?.cfg?.llmFailClosed === true },
      knobs: knobGroups,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
