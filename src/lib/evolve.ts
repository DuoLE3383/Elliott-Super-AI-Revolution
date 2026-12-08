// ─── EVOLVE — vong "tu tien hoa" chien luoc enter trade (0.2.54) ────────────────
//
// Yeu cau dat exit: app TU tim phuong phap enter trade tot most → tu do hieu qua →
// tu chinh/nang cap lien tuc, thay because phu thuoc mot cong thuc/only bao co dinh.
// Xay above nen already has (not phat minh lai):
//   • Strategy Lab (strategy-lab.ts): sinh ung vien quanh cfg current + TU
//     feature importance of champion XGBoost (34 yeu to in progress train — du lieu
//     app in progress tich hop), backtest DUNG thuat toan engine above klines that.
//   • LLM proposer (llm.ts llmPropose): read boi canh tich hop (metrics ung
//     vien, importance, cac vong thu before, trade giay gan most) → de xuat
//     THEM 1 ung vien outside luoi. LLM dead → vong still chay (fail-open).
//   • AutoTrade DB: trade giay DA DONG — can cu do hieu qua THAT after when ap.
//
// Mot vong (evolveRound): chon combo dai dien → refresh lab → (tuy chon) them
// ung vien LLM → cham → if has ung vien exceed moc (expectancy + bien, DD not
// sau hon he so cho phep, du so trade toi thieu) then AP enter settings engine →
// write EvolveLog + tin Telegram. Sau when ap, evolveWatch theo doi n closed trade
// ke tiep: te hon moc → TU HOAN TAC cfg old; qua is → write "confirm".
//
// Nhip: 1 vong/6h + theo doi/30 phut (engine.ts dat lich). Vong not import
// engine.ts (tranh vong lap nhu strategy-lab) — engine truyen bridge enter.

import { db } from "./db";
import { fetchKlinesDirectResolved } from "./klines-direct";
import { llmPropose, openRouterEndpoint } from "./llm";
import {
  backtestLab,
  labCfgOf,
  runStrategyLab,
  type LabConfig,
  type LabMetrics,
} from "./strategy-lab";
import type { EngineSettings } from "./types";

// ─── Tuy chinh bang env (read luc goi — change xong need pm2 restart --update-env) ─
// EVOLVE_ON=1            bat vong (mac dinh 1) — 0 to tat hoan toan
// EVOLVE_ROUND_MIN=240   chu ky vong (phut) - 4h
// EVOLVE_COOLDOWN_H=24   nghi toi thieu between 2 lan AP (gio)
// EVOLVE_MIN_TRADES=10   ung vien must has ≥ n trade backtest new du dieu kien (code default 10, comment old write 12 is wrong)
// EVOLVE_WATCH_N=15      so trade giay close to cham ket thuc theo doi
// EVOLVE_MARGIN=0.1      bien expectancy%/trade must exceed moc
// EVOLVE_DD_FACTOR=1.5   DD ung vien not sau hon 1.5× DD moc
// EVOLVE_LLM=1           bat lane de xuat LLM (mac dinh 1)
const envNum = (k: string, d: number): number => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
const evolveOn = (): boolean => process.env.EVOLVE_ON !== "0";
const llmLaneOn = (): boolean => process.env.EVOLVE_LLM !== "0";
const ROUND_MIN = () => envNum("EVOLVE_ROUND_MIN", 240);
const COOLDOWN_H = () => envNum("EVOLVE_COOLDOWN_H", 24);
const MIN_TRADES = () => envNum("EVOLVE_MIN_TRADES", 10);
const WATCH_N = () => envNum("EVOLVE_WATCH_N", 15);
const MARGIN = () => envNum("EVOLVE_MARGIN", 0.1);
const DD_FACTOR = () => envNum("EVOLVE_DD_FACTOR", 1.5);

// ─── Types ────────────────────────────────────────────────────────────────────

export type EvolveDecision = "promote" | "keep" | "confirm" | "revert" | "error";

/** Ket qua mot vong/quet theo doi — tra cho API + log. */
export interface EvolveOutcome {
  decision: EvolveDecision;
  combo: string;
  note: string;
}

/**
 * Bridge engine → evolve. Engine giu state (settings/persist/TG/LLM endpoint)
 * should moi dung cham state di qua here — evolve thuan du lieu + DB.
 */
export interface EvolveBridge {
  /** settings engine in progress chay (baseline) */
  settings(): EngineSettings;
  /** pairs + runTf of engine — not gian chon combo dai dien */
  universe(): { pairs: string[]; runTf: string[] };
  /** va settings engine bang LabConfig win cuoc + persist */
  applyLab(cfg: LabConfig): void;
  /** trade giay already close tu `at` — n + expectancy% (mean pnlPct) */
  closedSince(at: Date): Promise<{ n: number; expectancy: number }>;
  /** endpoint LLM already resolve (env win → cfg engine) + timeout ms */
  llmEndpoint(): { url: string; model: string; timeoutMs: number };
  /** tin Telegram (HTML) — engine tu kiem tgReady */
  tg(html: string): void;
  log(msg: string): void;
}

interface MetricsRow {
  id: string;
  config: LabConfig;
  metrics: LabMetrics | null;
  name: string;
  hypothesis: string;
  baseline: boolean;
  applied: boolean;
  createdAt: Date;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

const configKey = (c: LabConfig): string =>
  [c.slPct, c.tpPct, c.atrKey, c.atrPeriod, c.smaFilter ? 1 : 0, c.smaFilter ? c.smaPeriod : 0].join("|");

const cfgShort = (c: LabConfig): string =>
  `SL ${r1(c.slPct)}% · TP ${r1(c.tpPct)}% · UT ${c.atrKey}·${c.atrPeriod} · SMA${c.smaFilter ? c.smaPeriod : "off"}`;

const labOf = (s: EngineSettings): LabConfig => ({
  slPct: s.slPct,
  tpPct: s.tpPct,
  atrKey: s.atrKey,
  atrPeriod: s.atrPeriod,
  smaFilter: s.smaFilter === true,
  smaPeriod: s.smaPeriod,
  leverage: s.leverage ?? 1,
});

const mLine = (m: LabMetrics | null): string =>
  m
    ? `${m.trades} trades · expectancy ${r3(m.expectancy)}% per trade · win rate ${r1(m.winRate)}% · drawdown ${r2(m.maxDd)}%`
    : "—";

/** Kep LLM proposal ve vung an toan — nguong khop chinh prompt in llm.ts. */
function clampProposal(
  p: { name: string; hypothesis: string; slPct: number; tpPct: number; atrKey: number; atrPeriod: number; smaFilter: boolean; smaPeriod: number },
): LabConfig {
  const sl = r1(clamp(p.slPct, 0.3, 20));
  return {
    slPct: sl,
    tpPct: r1(clamp(p.tpPct, 0.4, 28)),
    atrKey: clamp(Math.round(p.atrKey * 10) / 10, 0.5, 4),
    atrPeriod: Math.round(clamp(p.atrPeriod, 5, 30)),
    smaFilter: p.smaFilter === true,
    smaPeriod: Math.round(clamp(p.smaPeriod, 20, 250)),
    leverage: 1,
  };
}

async function logRow(
  combo: string,
  decision: EvolveDecision,
  name: string,
  detail: string,
  cfgBefore: LabConfig | null,
  cfgAfter: LabConfig | null,
  metrics: { base?: LabMetrics | null; best?: LabMetrics | null; watch?: { n: number; expectancy: number } } | null,
): Promise<void> {
  await db.evolveLog.create({
    data: {
      combo,
      decision,
      name: name.slice(0, 80),
      detail: detail.slice(0, 500),
      cfgBefore: cfgBefore ? JSON.stringify(cfgBefore) : "",
      cfgAfter: cfgAfter ? JSON.stringify(cfgAfter) : "",
      metrics: metrics ? JSON.stringify(metrics) : null,
    },
  });
}

/** promote gan most con "hieu luc" (not yet has confirm/revert after no). */
export async function activePromotion(): Promise<{
  id: string;
  at: Date;
  combo: string;
  name: string;
  detail: string;
  cfgBefore: LabConfig | null;
  cfgAfter: LabConfig | null;
  metrics: { base?: LabMetrics; best?: LabMetrics } | null;
} | null> {
  const rows = await db.evolveLog.findMany({
    where: { decision: { in: ["promote", "confirm", "revert"] } },
    orderBy: { createdAt: "desc" },
    take: 1,
  });
  const row = rows[0];
  if (!row || row.decision !== "promote") return null;
  const parse = (s: string): LabConfig | null => {
    try {
      const j = JSON.parse(s) as unknown;
      return j && typeof j === "object" ? (j as LabConfig) : null;
    } catch {
      return null;
    }
  };
  let metrics: { base?: LabMetrics; best?: LabMetrics } | null = null;
  if (row.metrics) {
    try {
      metrics = JSON.parse(row.metrics) as { base?: LabMetrics; best?: LabMetrics };
    } catch {
      metrics = null;
    }
  }
  return {
    id: row.id,
    at: row.createdAt,
    combo: row.combo,
    name: row.name,
    detail: row.detail,
    cfgBefore: parse(row.cfgBefore),
    cfgAfter: parse(row.cfgAfter),
    metrics,
  };
}

// ─── Chon combo dai dien ──────────────────────────────────────────────────────

/** Combo has champion XGBoost tot most (AUC) in pairs × runTf of engine —
 *  fallback BTCUSDT 15m. Day is combo that quyet dinh SL/TP/UT/SMA anh huong
 *  ro most, should dung no lam san backtest chung. */
async function wrongDirGlobal(): Promise<{ nSL: number; nWrong: number; nMid: number; nMaeThieu: number; nUnmeasured: number; nWinSkipped: number; rate: number; lossOnly: boolean; byRegime: Array<{ regime: string; nSL: number; nWrong: number; rate: number }> }> {
  const rows = await db.autoTrade.findMany({
    where: { status: "closed", exitKind: "sl", autopsy: { not: null }, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
    orderBy: { exitTime: "desc" }, take: 100,
    select: { slPct: true, tpPct: true, pnlPct: true, autopsy: true },
  });
  let nSL = 0, nWrong = 0, nMid = 0, nMaeThieu = 0, nUnmeasured = 0, nWinSkipped = 0;
  const byRegime = new Map<string, { nSL: number; nWrong: number }>();
  for (const r of rows) {
    // LOSS-only: WIN (pnl>0, vd trail chot loi but exitKind=sl) -> winners_watch, KHONG tinh vao wrongDir
    if ((r as any).pnlPct != null && (r as any).pnlPct > 0) { nWinSkipped += 1; continue; }
    let ev: { mfePct?: number; maePct?: number; covered?: boolean; candles?: number; regime?: string } = {};
    try { ev = (JSON.parse(r.autopsy ?? "") as { ev?: typeof ev }).ev ?? {}; } catch { nUnmeasured += 1; continue; }
    // Unmeasured rieng: covered=false HOAC candles<=2 -> KHONG tinh vao nSL/rate
    if (ev.covered === false || (ev.candles ?? 0) <= 2) { nUnmeasured += 1; continue; }
    nSL += 1;
    const rg = ev.regime ?? "unknown";
    const curReg = byRegime.get(rg) ?? { nSL: 0, nWrong: 0 };
    curReg.nSL += 1;
    byRegime.set(rg, curReg);
    const mfe = Math.abs(ev.mfePct ?? 0), mae = Math.abs(ev.maePct ?? 0);
    if (mfe < r.tpPct * 0.25 && mae >= r.slPct * 0.8) nWrong += 1;
    if (curReg) curReg.nWrong += 1;
    else if (mae < r.slPct * 0.8) nMaeThieu += 1;
    else if (mfe < r.tpPct * 0.5) nMid += 1;
  }
  const byRegimeArr: Array<{ regime: string; nSL: number; nWrong: number; rate: number }> = [];
  byRegime.forEach((v, k) => {
    byRegimeArr.push({ regime: k, nSL: v.nSL, nWrong: v.nWrong, rate: v.nSL ? v.nWrong / v.nSL : 0 });
  });
  return { nSL, nWrong, nMid, nMaeThieu, nUnmeasured, nWinSkipped, rate: nSL ? nWrong / nSL : 0, lossOnly: true, byRegime: byRegimeArr };
}

async function pickCombo(bridge: EvolveBridge): Promise<{ sym: string; itv: string }> {
  const { pairs, runTf } = bridge.universe();
  const syms = (pairs.length ? pairs : ["BTCUSDT"]).slice(0, 8);
  const itvs = (runTf.length ? runTf : ["15m"]).slice(0, 2);
  try {
    const runs = await db.finetuneRun.findMany({
      where: { OR: syms.flatMap((s) => itvs.map((i) => ({ symbol: s, interval: i }))) },
      orderBy: { createdAt: "desc" },
      take: 120,
    });
    const best = new Map<string, { sym: string; itv: string; auc: number }>();
    for (const r of runs) {
      const k = `${r.symbol}|${r.interval}`;
      const cur = best.get(k);
      if (!cur || r.auc > cur.auc) best.set(k, { sym: r.symbol, itv: r.interval, auc: r.auc });
    }
    const arr = [...best.values()].sort((a, b) => b.auc - a.auc);
    if (arr[0]) return { sym: arr[0].sym, itv: arr[0].itv };
  } catch {
    /* DB error → fallback */
  }
  return { sym: "BTCUSDT", itv: "15m" };
}

// ─── Mot vong tien hoa ────────────────────────────────────────────────────────


// --- Audit previous decision: backtest cfgBefore vs cfgAfter on candles after decision ---
// Called at start of each evolveRound. If last decision was promote and best still beats base -> CORRECT, else WRONG.
// If last decision was keep and rejected best would have beaten base on out-of-sample -> keep was WRONG (missed promote).
async function auditPreviousDecision(bridge: EvolveBridge): Promise<void> {
  try {
    const last = await db.evolveLog.findFirst({ where: { decision: { in: ["promote", "keep"] } }, orderBy: { createdAt: "desc" } });
    if (!last) return;
    if (last.name?.startsWith("AUDIT")) return;
    const parseCfg = (s: string | null): LabConfig | null => { try { return s ? (JSON.parse(s) as LabConfig) : null; } catch { return null; } };
    const before = parseCfg(last.cfgBefore);
    const after = parseCfg(last.cfgAfter);
    if (!before || !after) return;
    const parts = (last.combo || "BTCUSDT 15m").split(" ");
    const sym = parts[0] || "BTCUSDT";
    const itv = parts[1] || "15m";
    const { klines } = await fetchKlinesDirectResolved(sym, itv, 500);
    if (!klines || klines.length < 50) return;
    // Out-of-sample: only candles after decision time
    const afterTs = last.createdAt.getTime();
    const oos = klines.filter((k: any) => (k.t ?? k.time ?? 0) >= afterTs);
    const sample = oos.length >= 50 ? oos : klines.slice(-200);
    const mBefore = backtestLab(sample, before, sym, itv);
    const mAfter = backtestLab(sample, after, sym, itv);
    const afterBeats = mAfter.expectancy >= mBefore.expectancy + MARGIN();
    let verdict = "";
    if (last.decision === "promote") verdict = afterBeats ? "AUDIT: promote CORRECT - best still beats base on out-of-sample" : "AUDIT: promote WRONG - best no longer beats base on out-of-sample";
    else verdict = afterBeats ? "AUDIT: keep WRONG - rejected best would have beaten base on out-of-sample, missed promote" : "AUDIT: keep CORRECT - rejected best still does not beat base";
    const detail = `${verdict} | OOS ${sample.length} candles | before exp ${r3(mBefore.expectancy)} vs after exp ${r3(mAfter.expectancy)} | base DD ${r2(mBefore.maxDd)} vs after DD ${r2(mAfter.maxDd)}`;
    await logRow(last.combo, "keep", `AUDIT ${last.decision} ${last.name}`, detail, before, after, { base: mBefore, best: mAfter });
    bridge.log(detail);
  } catch (e) { bridge.log(`AUDIT error: ${e instanceof Error ? e.message : e}`); }
}

export async function evolveRound(bridge: EvolveBridge): Promise<EvolveOutcome> {
  const comboTag = (c: { sym: string; itv: string }) => `${c.sym} ${c.itv}`;
  try {
    if (!evolveOn()) return { decision: "keep", combo: "—", note: "EVOLVE_ON=0 — evolution loop is disabled." };
    await auditPreviousDecision(bridge);

    // 0 · cooldown between cac lan AP — chong dun vi tham so
    const lastPromote = await activePromotion();
    const lastAction = await db.evolveLog.findFirst({
      where: { decision: { in: ["promote", "revert"] } },
      orderBy: { createdAt: "desc" },
    });
    if (lastAction) {
      const coolMs = COOLDOWN_H() * 3_600_000;
      if (Date.now() - lastAction.createdAt.getTime() < coolMs) {
        const h = r1((coolMs - (Date.now() - lastAction.createdAt.getTime())) / 3_600_000);
        return { decision: "keep", combo: "—", note: `Cooldown: ${h}h remain before the next apply or revert.` };
      }
    }

    // 1 · combo dai dien + klines (1 lan fetch, dung chung moi backtest)
    const combo = await pickCombo(bridge);
    const wrongG = await wrongDirGlobal().catch(() => null);
    const KLINE_LIMIT_EVOLVE = 500;
    const { klines } = await fetchKlinesDirectResolved(combo.sym, combo.itv, KLINE_LIMIT_EVOLVE);

    // 2 · refresh lab — ung vien new tu grid + feature importance champion
    const before = labOf(bridge.settings());
    const beforeKey = configKey(before);
    await runStrategyLab(combo.sym, combo.itv, { klines, base: before });

    // 3 · nap lai bang ung vien vua write
    const since = new Date(Date.now() - 10 * 60_000);
    const raws = await db.strategyVariant.findMany({
      where: { symbol: combo.sym, interval: combo.itv, createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      take: 120,
    });
    const rows: MetricsRow[] = raws.map((r) => {
      let config: LabConfig = before;
      let metrics: LabMetrics | null = null;
      try {
        config = JSON.parse(r.config) as LabConfig;
      } catch {
        /* giu baseline */
      }
      if (r.metrics) {
        try {
          metrics = JSON.parse(r.metrics) as LabMetrics;
        } catch {
          metrics = null;
        }
      }
      return { id: r.id, config, metrics, name: r.name, hypothesis: r.hypothesis, baseline: r.baseline, applied: r.applied, createdAt: r.createdAt };
    });
    const baselineRow = rows.find((r) => r.baseline) ?? null;
    const baseMetrics = baselineRow?.metrics ?? null;

    // 4 · lane LLM (fail-open): de xuat them ung vien outside luoi, backtest nhu moi ung vien
    let llmNote = "";
    if (llmLaneOn()) {
      try {
        const cands = rows
          .filter((r) => !r.baseline && r.metrics)
          .sort((a, b) => (b.metrics!.expectancy ?? 0) - (a.metrics!.expectancy ?? 0))
          .slice(0, 8)
          .map((r) => ({
            name: r.name,
            expectancy: r3(r.metrics!.expectancy),
            trades: r.metrics!.trades,
            maxDd: r2(r.metrics!.maxDd),
            config: r.config,
          }));
        const tried = await db.evolveLog.findMany({ orderBy: { createdAt: "desc" }, take: 6 });
        const trades = await db.autoTrade.findMany({
          where: { status: "closed", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
          orderBy: { exitTime: "desc" },
          take: 10,
          select: { symbol: true, side: true, pnlPct: true, exitKind: true },
        });
        const champ = await db.finetuneRun.findFirst({
          where: { symbol: combo.sym, interval: combo.itv },
          orderBy: [{ auc: "desc" }, { createdAt: "desc" }],
        });
        let importance: { name: string; gain: number }[] = [];
        if (champ?.importance) {
          try {
            const arr = JSON.parse(champ.importance) as { name?: unknown; gain?: unknown }[];
            importance = (Array.isArray(arr) ? arr : [])
              .filter((x) => typeof x?.name === "string" && typeof x?.gain === "number")
              .slice(0, 12)
              .map((x) => ({ name: x.name as string, gain: Math.round((x.gain as number) * 1000) / 1000 }));
          } catch {
            /* importance hong → skip */
          }
        }
        const ctx = JSON.stringify({
          combo: comboTag(combo),
          current_config: before,
          baseline_backtest: baseMetrics && { trades: baseMetrics.trades, expectancy: r3(baseMetrics.expectancy), maxDd: r2(baseMetrics.maxDd), winRate: r1(baseMetrics.winRate) },
          candidates: cands,
          recent_evolution: tried.map((t) => ({ at: t.createdAt.toISOString(), decision: t.decision, name: t.name, detail: t.detail.slice(0, 160) })),
          recent_paper_trades: trades.map((t) => ({ symbol: t.symbol, side: t.side, pnlPct: t.pnlPct, exit: t.exitKind })),
          feature_importance: importance,
          wrong_dir_global: wrongG,
          rules: "1 candidate only. Must differ from current_config and from losing candidates. tpPct and slPct in % of price. English hypothesis. wrong_dir_global is LOSS-ONLY plus byRegime per-regime breakdown. Only propose regime-specific candidate if that regime nSL >= 20, else keep global candidate. (nWinSkipped = WIN excluded to winners_watch, nUnmeasured = covered=false or candles<=2 excluded). If wrong_dir_global.rate >= 0.35, prefer anti-wrong-direction candidates (raise minAcc / tighten gate / larger SL ATRx), do not propose TP change. NEVER propose SL/TP change based on WIN trades.",
        });
        const ep = bridge.llmEndpoint();
        const t0 = Date.now();
        const orEp = openRouterEndpoint();
        let pr = orEp ? await llmPropose(orEp.url, orEp.model, ctx, ep.timeoutMs) : await llmPropose(ep.url, ep.model, ctx, ep.timeoutMs);
        if (orEp && !pr.ok) pr = await llmPropose(ep.url, ep.model, ctx, ep.timeoutMs);
        bridge.log(`LLM lane ${pr.ok ? "ok" : `fail (${pr.detail})`} ${Date.now() - t0}ms`);
        if (pr.ok && pr.proposal) {
          const cfg = clampProposal(pr.proposal);
          const key = configKey(cfg);
          if (key !== beforeKey && !rows.some((r) => configKey(r.config) === key)) {
            const metrics = backtestLab(klines, cfg, combo.sym, combo.itv);
            await db.strategyVariant.create({
              data: {
                symbol: combo.sym,
                interval: combo.itv,
                name: `LLM — ${pr.proposal.name}`.slice(0, 80),
                hypothesis: (pr.proposal.hypothesis || "LLM proposal from integrated context").slice(0, 400),
                sourceFeature: "llm",
                config: JSON.stringify(cfg),
                baseline: false,
                scored: true,
                metrics: JSON.stringify(metrics),
                applied: false,
                scoredAt: new Date(),
              },
            });
            rows.push({ id: "", config: cfg, metrics, name: `LLM — ${pr.proposal.name}`, hypothesis: pr.proposal.hypothesis, baseline: false, applied: false, createdAt: new Date() });
            llmNote = " +1 LLM candidate";
          }
        }
      } catch (e) {
        bridge.log(`LLM lane error: ${e instanceof Error ? e.message : e}`);
      }
    }

    // 5 · cham + quyet dinh
    const eligible = rows.filter((r) => !r.baseline && r.metrics && r.metrics.trades >= MIN_TRADES());
    // Guardrail v2: live chua du mau -> keep, khong promote
    const live = await bridge.closedSince(new Date(Date.now() - 30 * 24 * 3600_000)).catch(() => ({ n: 0, expectancy: 0 }));
    if (live.n < 10) {
      return { decision: "keep", combo: comboTag(combo), note: `Guardrail: waiting for enough data — ${live.n}/10 live trades closed in the last 30 days; not promoting yet (live expectancy ${r3(live.expectancy)}% per trade).` };
    }

    const best = eligible.sort((a, b) => b.metrics!.expectancy - a.metrics!.expectancy)[0] ?? null;
    const passExp = !!best && !!baseMetrics && best.metrics!.expectancy >= baseMetrics.expectancy + MARGIN();
    const passDdMargin = !!best && !!baseMetrics && best.metrics!.maxDd >= baseMetrics.maxDd * DD_FACTOR();
    const passMargin = passExp && passDdMargin;
    const passDd = !best || !baseMetrics || best.metrics!.maxDd >= baseMetrics.maxDd * DD_FACTOR();
    const passDiff = !!best && configKey(best.config) !== beforeKey;
    const passApplied = !!best && !best.applied;

    if (best && baseMetrics && passMargin && passDd && passDiff && passApplied) {
      // AP — quyen quyet dinh thuoc backtest above klines that, LLM/grid only is nguoi de xuat
      bridge.applyLab(best.config);
      if (best.id) {
        try {
          await db.strategyVariant.update({ where: { id: best.id }, data: { applied: true, appliedAt: new Date() } });
        } catch {
          /* danh dau is moc kiem toan — error not anh huong viec ap cfg */
        }
      }
      const detail =
        `Outperformed baseline: expectancy ${r3(best.metrics!.expectancy)} vs ${r3(baseMetrics.expectancy)}% per trade · drawdown ${r2(best.metrics!.maxDd)} vs ${r2(baseMetrics.maxDd)}% · ${best.hypothesis}`;
      await logRow(comboTag(combo), "promote", best.name, detail, before, best.config, { base: baseMetrics, best: best.metrics });
      bridge.tg(
        `🧬 <b>SELF-EVOLUTION</b> — Agent HERCULES · Book B (XGB) · applied to engine: <b>${best.name}</b>\n` +
          `<code>${cfgShort(best.config)}</code> · test arena <code>${comboTag(combo)}</code>\n` +
          `Backtest: ${mLine(best.metrics)}\nOld baseline: ${mLine(baseMetrics)}\n` +
          `⏳ Monitor the next ${WATCH_N()} paper trades — if live expectancy falls below ${r3(baseMetrics.expectancy)}% per trade (baseline − 0.1), automatically revert to the previous configuration.\n` +
          `🔒 OLYMPUS: Book B requires ≥20 closed trades; Book C opens only after RISK_OFF ends.`,
      );
      bridge.log(`promote "${best.name}" on ${comboTag(combo)} — ${cfgShort(best.config)}`);
      return { decision: "promote", combo: comboTag(combo), note: `${best.name} — ${detail}` };
    }

    // Not du bien → write nhan to vong after hoc (LLM read recent_evolution)
    const why = !best
      ? "no candidate reached the minimum trade count"
      : !passExp
        ? `exp ${r3(best.metrics!.expectancy)} did not beat base ${r3(baseMetrics?.expectancy ?? 0)} + ${MARGIN()}`
        : !passDdMargin
          ? `DD ${r2(best.metrics!.maxDd)}% deeper than allowed base ${r2(baseMetrics?.maxDd ?? 0)}% * ${DD_FACTOR()}`
        : !passDd
          ? `DD ${r2(best.metrics!.maxDd)}% deeper than allowed`
          : !passDiff
            ? "candidate matches the active configuration"
            : "candidate was already applied";
    const note = best ? `${best.name}: ${why}${llmNote}` : `No candidate${llmNote}`;
    await logRow(comboTag(combo), "keep", best?.name ?? "", note, before, null, { base: baseMetrics, best: best?.metrics ?? null });
    bridge.log(`keep — ${note}`);
    return { decision: "keep", combo: comboTag(combo), note };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    try {
      await logRow("—", "error", "", msg.slice(0, 400), null, null, null);
    } catch {
      /* log error also error → skip */
    }
    return { decision: "error", combo: "—", note: msg };
  }
}

// ─── Theo doi after when ap — tu hoan tac if te hon moc ─────────────────────────

export async function evolveWatch(bridge: EvolveBridge): Promise<EvolveOutcome> {
  try {
    const active = await activePromotion();
    if (!active) return { decision: "keep", combo: "—", note: "No applied configuration is being monitored." };
    const w = await bridge.closedSince(active.at);
    if (w.n < WATCH_N()) return { decision: "keep", combo: active.combo, note: `Monitoring ${w.n}/${WATCH_N()} trades.` };
    // 0.6.150 — baseline: prefer metrics.base (backtest of the pre-promote cfg);
    // fall back to metrics.best (backtest of the applied cfg itself, e.g. after a
    // manual SET). If neither exists there is no fair reference — close monitoring
    // WITHOUT auto-revert instead of assuming 0 (which reverted almost always).
    // Live expectancy arrives on the lab basis (price-move %, fee-free, 1x — see
    // closedSince in engine.ts), so the comparison below is apples-to-apples.
    const baseExp = active.metrics?.base?.expectancy ?? active.metrics?.best?.expectancy ?? null;
    if (baseExp == null) {
      const detail = `Monitoring complete: ${w.n} live trades — no backtest baseline available for this configuration; keeping it (no auto-revert).`;
      await logRow(active.combo, "confirm", active.name, detail, null, active.cfgAfter, { watch: w });
      bridge.log(`confirm (no baseline) "${active.name}" — watch n ${w.n}`);
      return { decision: "confirm", combo: active.combo, note: detail };
    }
    const eps = 0.1; // margin — no revert if the gap is within 0.1%/trade
    if (w.expectancy <= baseExp - eps) {
      // TU HOAN TAC — cfg ve nhu before when ap
      if (active.cfgBefore) bridge.applyLab(active.cfgBefore);
      const detail = `Monitoring complete: ${w.n} live trades, expectancy ${r3(w.expectancy)}% per trade (price-move basis, fee-free — same units as backtest) — below the backtest baseline ${r3(baseExp)}; reverted to <code>${active.cfgBefore ? cfgShort(active.cfgBefore) : "—"}</code>.`;
      await logRow(active.combo, "revert", active.name, detail, active.cfgAfter, active.cfgBefore, { watch: w });
      bridge.tg(
        `↩️ <b>SELF-EVOLUTION — REVERT</b> ${active.combo}\n` +
          `<b>${active.name}</b> failed monitoring: ${w.n} trades, expectancy ${r3(w.expectancy)}%/trade (price-move basis) vs baseline ${r3(baseExp)}%.\n` +
          `Reverted configuration: <code>${active.cfgBefore ? cfgShort(active.cfgBefore) : "—"}</code>`,
      );
      bridge.log(`revert "${active.name}" — watch exp ${r3(w.expectancy)} vs ${r3(baseExp)}`);
      return { decision: "revert", combo: active.combo, note: detail };
    }
    const detail = `Monitoring complete: ${w.n} trades, expectancy ${r3(w.expectancy)}% per trade (price-move basis, fee-free) ≥ baseline ${r3(baseExp)} − 0.1; keeping the new configuration.`;
    await logRow(active.combo, "confirm", active.name, detail, null, active.cfgAfter, { watch: w });
    bridge.log(`confirm "${active.name}" — watch exp ${r3(w.expectancy)}`);
    return { decision: "confirm", combo: active.combo, note: detail };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { decision: "error", combo: "—", note: msg };
  }
}

// ─── Thong tin cho API/UI ─────────────────────────────────────────────────────

export interface EvolveInfo {
  on: boolean;
  llmLane: boolean;
  roundMin: number;
  cooldownH: number;
  watchN: number;
  minTrades: number;
  margin: number;
  active: Awaited<ReturnType<typeof activePromotion>>;
  watch: { n: number; need: number } | null;
  history: { at: string; combo: string; decision: string; name: string; detail: string; cfgAfter: string; cfgBefore: string; metrics: string | null }[];
}

export async function evolveInfo(bridge: Pick<EvolveBridge, "closedSince">): Promise<EvolveInfo> {
  const active = await activePromotion();
  let watch: { n: number; need: number } | null = null;
  if (active) {
    try {
      const w = await bridge.closedSince(active.at);
      watch = { n: w.n, need: WATCH_N() };
    } catch {
      watch = null;
    }
  }
  const rows = await db.evolveLog.findMany({ orderBy: { createdAt: "desc" }, take: 20 });
  return {
    on: evolveOn(),
    llmLane: llmLaneOn(),
    roundMin: ROUND_MIN(),
    cooldownH: COOLDOWN_H(),
    watchN: WATCH_N(),
    minTrades: MIN_TRADES(),
    margin: MARGIN(),
    active,
    watch,
    history: rows.map((r) => ({
      at: r.createdAt.toISOString(),
      combo: r.combo,
      decision: r.decision,
      name: r.name,
      detail: r.detail,
      cfgAfter: r.cfgAfter,
      cfgBefore: r.cfgBefore,
      metrics: r.metrics,
    })),
  };
}

// ─── SET thủ công — áp lại cfg snapshot của 1 event trong lịch sử ─────────────
// Nút "SET" trên /ai (Station 7) gọi API action "set" → hàm này. Tìm đúng row
// trong EvolveLog (combo + createdAt + decision), lấy cfgAfter (nếu rỗng thì
// cfgBefore — các event keep/confirm không đổi cfg nên snapshot nằm ở cfgBefore),
// kẹp vào vùng an toàn như clampProposal rồi apply qua bridge.applyLab — đúng
// đường promote. Sau đó ghi 1 row "promote" mới (name "SET ← …") để activePromotion
// nhận combo này làm active hiện tại và evolveWatch theo dõi như một promote mới.

/** Kẹp 1 LabConfig parse từ JSON history vào vùng an toàn (khop clampProposal).
 *  Trả null khi thiếu trường bắt buộc (slPct/tpPct không phải số). */
export function sanitizeLabCfg(raw: unknown): LabConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
  const sl = num(p.slPct);
  const tp = num(p.tpPct);
  if (!Number.isFinite(sl) || !Number.isFinite(tp)) return null;
  const ak = num(p.atrKey);
  const ap = num(p.atrPeriod);
  const sp = num(p.smaPeriod);
  return {
    slPct: r1(clamp(sl, 0.3, 20)),
    tpPct: r1(clamp(tp, 0.4, 28)),
    atrKey: clamp(Number.isFinite(ak) ? Math.round(ak * 10) / 10 : 1, 0.5, 4),
    atrPeriod: Math.round(clamp(Number.isFinite(ap) ? ap : 14, 5, 30)),
    smaFilter: p.smaFilter === true,
    smaPeriod: Math.round(clamp(Number.isFinite(sp) ? sp : 20, 20, 250)),
    leverage: 1,
  };
}

export interface EvolveSetInput {
  at?: string;
  combo?: string;
  decision?: string;
}

export async function evolveSetEvent(
  input: EvolveSetInput,
  bridge: Pick<EvolveBridge, "applyLab" | "settings" | "tg" | "log">,
): Promise<{ ok: boolean; combo: string; note: string }> {
  const combo = String(input.combo ?? "").trim();
  const atMs = Date.parse(String(input.at ?? ""));
  if (!combo || !Number.isFinite(atMs)) return { ok: false, combo, note: "missing/invalid at or combo" };
  const rows = await db.evolveLog.findMany({ where: { combo }, orderBy: { createdAt: "desc" }, take: 50 });
  const row = rows.find(
    (r) => r.createdAt.getTime() === atMs && (!input.decision || r.decision === String(input.decision)),
  );
  if (!row) return { ok: false, combo, note: "event not found in EvolveLog" };
  let raw: unknown = null;
  let fromAfter = true;
  for (const s of [row.cfgAfter, row.cfgBefore]) {
    if (s) {
      try {
        const j = JSON.parse(s) as unknown;
        if (j && typeof j === "object") {
          raw = j;
          fromAfter = s === row.cfgAfter;
          break;
        }
      } catch {
        /* thử cfgBefore */
      }
    }
  }
  const cfg = sanitizeLabCfg(raw);
  if (!cfg) return { ok: false, combo, note: "event has no usable cfg snapshot" };
  const before = labOf(bridge.settings());
  bridge.applyLab(cfg);
  const name = `SET ← ${row.decision}${row.name ? " " + row.name : ""}`.slice(0, 80);
  const detail = `manual SET from ${row.decision} @ ${row.createdAt.toISOString()} — ${cfgShort(cfg)}`;
  // 0.6.150 — carry the applied cfg's own backtest as the monitoring baseline
  // (cfgAfter on a promote row = the promoted cfg → metrics.best; fallback
  // cfgBefore on keep/confirm rows = the old cfg → metrics.base). Without it the
  // SET row has metrics=null → evolveWatch assumed baseline 0 and the manual SET
  // was auto-reverted on the first mildly negative watch window.
  let baseline: LabMetrics | null = null;
  if (row.metrics) {
    try {
      const j = JSON.parse(row.metrics) as { base?: LabMetrics | null; best?: LabMetrics | null };
      baseline = (fromAfter ? j.best : j.base) ?? null;
    } catch {
      /* unparsable metrics — baseline stays null, watch closes without revert */
    }
  }
  await logRow(combo, "promote", name, detail, before, cfg, baseline ? { base: baseline } : null);
  bridge.log(`SET ${combo} ← ${row.decision} @ ${row.createdAt.toISOString()} — ${cfgShort(cfg)}`);
  bridge.tg(`🧬 <b>SET</b> ${combo} — apply config from event <b>${row.decision}</b>\n${cfgShort(cfg)}`);
  return { ok: true, combo, note: cfgShort(cfg) };
}
