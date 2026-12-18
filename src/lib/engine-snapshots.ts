// ─── engine-snapshots — train-history + broadcast-verdict snapshot caches ────
// Extracted verbatim from engine.ts (pure refactor). The caches below are the
// single module-level instance; engine.ts imports them (ES live bindings) for
// engineSnapshot() and calls the refresh/invalidate helpers from its ticks.

import { db } from "./db";
import { lvOfRunParams, rollingChampions } from "./autotrade";
import { CHAMP_WINDOW, pval } from "./params";

// ─── train history snapshot (GET /api/engine → train) ───────────────────────
// "luu train history and has the chon ban tot most" — the history IS the
// FinetuneRun table; the snapshot exposes total + latest runs and crowns the
// best run per combo (champion). Cached 60s — the panel polls every 3s and
// sqlite shouldn't aggregate the whole history per poll.

export interface TrainRunLite {
  symbol: string;
  interval: string;
  kind: string;
  acc: number;
  auc: number;
  at: number;
  /** this run is its combo's champion (best-ever AUC → ACC) */
  best: boolean;
}

export interface TrainSnapshot {
  at: number;
  total: number;
  latest: TrainRunLite[];
}

export let trainCache: TrainSnapshot | null = null;

export async function trainSnapshot(): Promise<TrainSnapshot> {
  if (trainCache && Date.now() - trainCache.at < 60_000) return trainCache;
  try {
    const [total, runs, hist] = await Promise.all([
      db.finetuneRun.count(),
      db.finetuneRun.findMany({ orderBy: { createdAt: "desc" }, take: 12 }),
      db.finetuneRun.findMany({
        select: { symbol: true, interval: true, acc: true, auc: true, params: true },
        orderBy: { createdAt: "desc" },
        take: 4000,
      }),
    ]);
    // same luat champion voi scanCore (0.2.86): rolling N run lv-0 — nhan
    // "best" above panel khop voi cai gate engine in progress dung, not lech nguon
    const champ = rollingChampions(
      hist.map((r) => ({ symbol: r.symbol, interval: r.interval, acc: r.acc, auc: r.auc, lv: lvOfRunParams(r.params) })),
      pval("CHAMP_WINDOW", CHAMP_WINDOW),
    );
    const latest: TrainRunLite[] = runs.map((r) => {
      const c = champ.get(`${r.symbol}|${r.interval}`);
      return {
        symbol: r.symbol,
        interval: r.interval,
        kind: r.kind,
        acc: r.acc,
        auc: r.auc,
        at: new Date(r.createdAt).getTime(),
        best: c != null && r.auc >= c.auc && r.acc >= c.acc,
      };
    });
    trainCache = { at: Date.now(), total, latest };
  } catch {
    // DB down — keep whatever cache exists (or the empty snapshot)
    if (!trainCache) trainCache = { at: 0, total: 0, latest: [] };
  }
  return trainCache;
}

export function invalidateTrainSnapshot(): void {
  trainCache = null;
  void trainSnapshot();
}

// ─── broadcast verdict snapshot (GET /api/engine → bcast) ────────────────────
// "must dung chung thuat toan and chung 1 database tai backend chu!!" — bang
// BcastVerdict is nguon duy most: broadcast tick cham moi combo bang
// bcast-gate.gateRow() and upsert enter here; panel read snapshot this. Telegram
// only dang combo "pass" of CUNG bang that. Cached 60s nhu trainSnapshot.

export interface BcastVerdictLite {
  symbol: string;
  interval: string;
  side: string;
  score: number;
  auc: number;
  acc: number;
  verdict: string;
  reason: string;
  at: number;
}

export interface BcastSnapshot {
  at: number;
  pass: number;
  total: number;
  cooldown: number;
  rows: BcastVerdictLite[];
}

export let bcastCache: BcastSnapshot | null = null;

export async function bcastSnapshot(): Promise<BcastSnapshot> {
  if (bcastCache && Date.now() - bcastCache.at < 60_000) return bcastCache;
  try {
    const rows = await db.bcastVerdict.findMany({
      orderBy: [{ verdict: "asc" }, { score: "desc" }],
      take: 200,
    });
    const lite: BcastVerdictLite[] = rows.map((r) => ({
      symbol: r.symbol,
      interval: r.interval,
      side: r.side,
      score: r.score,
      auc: r.auc,
      acc: r.acc,
      verdict: r.verdict,
      reason: r.reason,
      at: new Date(r.at).getTime(),
    }));
    bcastCache = {
      at: Date.now(),
      pass: lite.filter((r) => r.verdict === "pass").length,
      total: lite.length,
      cooldown: lite.filter((r) => r.reason.includes("cooldown")).length,
      rows: lite,
    };
  } catch {
    // DB down — keep whatever cache exists (or the empty snapshot)
    if (!bcastCache) bcastCache = { at: 0, pass: 0, total: 0, cooldown: 0, rows: [] };
  }
  return bcastCache;
}

export function invalidateBcastSnapshot(): void {
  bcastCache = null;
  void bcastSnapshot();
}
