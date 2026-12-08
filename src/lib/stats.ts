import { fetchBinance } from "@/lib/bfetch";
// ─── Stats toan app — /api/stats + LLM phan tich nguyen nhan goc ──────────────
// Mot nguon duy most tong hop so lieu THAT tu DB + engine cho:
//   • trang /stats  — each section kem 3 dong kiem toan:
//       CO SO LOGIC (so lieu tu where, cong thuc nao) — do server gan nhan;
//       NHAT QUAN (state ok/warn/na + note — cac kiem cheo CHAY THAT: doi chieu
//       hai duong compute doc lap, tim mau lech outcome, trades treo, scan stale);
//       CHUAN XAC ~% (Wilson 95% can below cho moi win-rate — thong ke trung thuc
//       voi mau small thay because "60% on 5 trades" nghe oai hon thuc te).
//   • /api/llm/stats-dive — chinh snapshot JSON this is nhet enter prompt to
//     LLM doi chieu and only exit diem yeu. LLM KHONG is bia: prompt cam dung
//     so outside JSON.
// 0.2.68 — each metric includes an explanatory tooltip; each
// section them accent (mau nhan dien theo luong: thi truong → model → scan →
// trade → lich su) + charts (du lieu tho to client ve SVG, not need dependency).
// Read-only 100% — not write gi enter DB.

import { db } from "@/lib/db";
import { engineSnapshot } from "@/lib/engine";
import { readAutoState } from "@/lib/autostate";
import { readUnifiedSettled, isFlashMethod } from "@/lib/unified-balance";
// SPLIT FLASH - flash is a separate lab wallet (settled in flash-settled): exclude
// vao ledger book B cua /auto tiles + strategy cards + /stats.
import { comboStats, isTradeable, type ScanRow } from "@/lib/autotrade";
import { readDqfFile, DQF_MIN_N, type DqfBand } from "@/lib/dqf";
import { outcomeOf, type XgbBiasRow } from "@/lib/history";
import { LESSON_WEIGHT, NOISE_BAND, SCAN_TTL, UNIVERSE_LOOKBACK_CANDLES, UNIVERSE_SCAN_MS, pval, feeRoi } from "@/lib/params";
import { SESSIONS, sessionOf, sessionOneHot, sessionOverlap, type SessionKey } from "@/lib/market";
import { UNIVERSE } from "@/lib/universe";

// ─── Wilson 95% lower bound — do tin cay can below of mot ti le ─────────────
// win-rate 60% on 5 trades has can below ~14.5% — so "minimum confidence floor" ta
// has the TIN; above 100 trades can below ~50.4%. Day is cach tra loi trung thuc
// cho cau "how confident is this rate": not computational accuracy of the
// compute (phep compute luon correct 100%), that is DO TIN CAY of con so when lam can cu.
export function wilsonLB(wins: number, n: number, z = 1.96): number {
  if (n <= 0) return 0;
  const p = wins / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.max(0, Math.round(((c - m) / d) * 1000) / 10);
}

export type StatState = "ok" | "warn" | "na";
/** 0.2.67 — mau ngu nghia of GIA TRI mot field: server gan tone theo nguong
 *  that (ok xanh = tot, warn vang = need chu y, bad do = xau, info teal = mo
 *  ta/live, dim xam = not du lieu/chan trang) — client only to, KHONG tu suy
 *  tu chu should not bao gio lech between server and man hinh. */
export type StatTone = "ok" | "warn" | "bad" | "info" | "dim";
/** 0.2.68 — mau nhan dien SECTION theo luong xu ly. Cac section noi tiep nhau
 *  in pipeline dung mau to nhan exit "phan this noi enter phan nao":
 *  market(cyan) → universe(sky) → combo(violet) → dock(amber) → auto(emerald)
 *  → open(rose) → hist(orange) / sg(indigo); journal(fuchsia), analysis(blue). */
export type StatAccent =
  | "cyan" | "sky" | "violet" | "emerald" | "amber" | "rose" | "orange" | "indigo"
  | "fuchsia" | "blue";

export interface StatMetric {
  k: string; // Display label shared with /api/ai-info.
  v: string;
  sub?: string;
  /** chiem tron ca hang (sm:col-span-2) — dong dai not is cat between chung */
  wide?: boolean;
  /** 0.2.67 — tone mau cho gia tri (client to theo bang TONE_TEXT/TONE_EDGE) */
  tone?: StatTone;
  /** 0.2.68 — tooltip hover TIENG ANH giai thich field: cong thuc + nguon */
  hint?: string;
}

/** 0.2.68 — du lieu tho cho bieu do; client ve SVG tay (stat-charts.tsx),
 *  KHONG them chart library nao — giu bundle nhe and dong bo theme toi. */
export type StatChart =
  | {
      /** duong von — x = thoi diem close trade (ms), y = von ao after trade */
      kind: "line";
      unit: string;
      points: { t: number; v: number }[];
      hint?: string;
    }
  | {
      /** cot — v has the am (PnL) or 0..max (win rate, score) */
      kind: "bars";
      unit: string;
      items: { label: string; v: number; /** (0.2.91) dong chi tiet current in tooltip hover TUNG cot */ sub?: string[] }[];
      /** tran co dinh truc Y (vd 100 cho win rate) — skip trong then tu scale */
      max?: number;
      hint?: string;
    }
  | {
      /** thanh xep lop mot hang + chu giai — phan bo kind/bias/outcome */
      kind: "stack";
      items: { label: string; n: number }[];
      hint?: string;
    }
  | {
      /** table: hourly and daily trade history, PNL pct and PNL USD visible */
      kind: "table";
      columns: string[];
      rows: string[][];
      details?: Record<string, Array<Array<string>>>;
      hint?: string;
    }
  | {
      /** timeline 24h of 4 phien UTC + moc "now" — client tu ve tu SESSIONS */
      kind: "timeline";
      hint?: string;
    };

export interface StatSection {
  key: string;
  state: StatState;
  /** kiem cheo already chay that + ket luan most quan voi logic engine */
  note: string;
  /** do tin cay of con so: Wilson LB cho ti le, 100 cho so dem/mo ta */
  accPct: number;
  accNote: string;
  metrics: StatMetric[];
  /** 0.2.68 — mau nhan dien section (vien above + tieu de + cham mau) */
  accent?: StatAccent;
  /** 0.2.68 — cac bieu do kem section (client render below luoi field) */
  charts?: StatChart[];
}
/** 0.3.4 — khoi so lieu THO cho layout APM of trang /stats (so do funnel
 *  Sankey + rail must Events/Health/Scorecard + cot Net result). Tach khoi
 *  metrics dang chu to client not must parse string — moi so here is so
 *  nguyen/that tu same nguon DB + engine voi cac section. */

export type LedgerBook = { start: number; pnlClosed: number; closed: number; wins: number };
export type Ledger = { perBook: Record<string, LedgerBook>; totalStart: number; pnlClosed: number; pnlOpen: number; totalPnl: number; totalEquity: number; wins: number; closed: number; open: number; winRate: number; netRoiClosed: number };
export interface StatsFlow {
  ledger: Ledger;
  totalEquity?: number;
  totalStartCapital?: number;
  // ── funnel quet (trai so do) ──
  universePool: number; // tong cap UNIVERSE (11 staples + open rong)
  publishedTop: number; // cap is cham diem lan re-rank gan most
  uptrend: number; // in that in progress uptrend
  universeAgeMin: number | null;
  scanCombos: number; // combo quet lan scan gan most
  scanAgeMin: number | null;
  gatePass: number; // "GATE PASSED (RECENT)" — combo in progress pass gate (BcastVerdict) cham in 24h gan most
  directional: number; // combo has phia LONG/SHORT
  neutral: number; // combo NEUTRAL (skip)
  bcastPass: number;
  bcastTotal: number;
  // ── book trade (between/must so do) ──
  tradesTotal: number;
  openTrades: number;
  closedTrades: number;
  wins: number;
  winRate: number; // %
  wilson: number; // Wilson 95% LB — do tin cay can below
  netRoi: number; // % tong ROI rong
  avgRoi: number; // % ROI binh quan/trade
  tp: number;
  sl: number;
  trail: number;
  flip: number;
  manual: number;
  unlabeled: number;
  last7d: number;
  // ── dry-run von + trade in progress open ──
  autoOn: boolean;
  equity: number | null;
  open: { symbol: string; side: string; roi: number | null; ageH: number } | null;
  openPositions?: Array<{ symbol: string; side: string; roi: number | null; ageH: number }>;
  // ── phien ──
  activeSessions: string[];
  nextSession: string;
  nextInMin: number; // dem nguoc open phien ke (phut)
  // ── tinh trang kiem cheo cac section ──
  ok: number;
  warn: number;
  na: number;
}

export interface StatsSnapshot {
  at: number;
  /** 0.3.2 — cong tac DQF (san chat luong dong) — trang /stats dung cho Switch */
  dqfOn?: boolean;
  /** 0.3.4 — so lieu tho cho so do APM (null = DB dead, trang still render) */
  flow?: StatsFlow | null;
  sections: StatSection[];
}

const min = (ms: number): number => Math.round(ms / 60_000);
const ago = (ts: number | null | undefined): string =>
  ts ? `${min(Date.now() - ts)}m ago` : "none";

const SESSION_VI: Record<SessionKey, string> = {
  sydney: "Sydney",
  tokyo: "Tokyo",
  london: "London",
  newyork: "New York",
};

/** boc mot section — DB dead then section that "na" chu ca trang not dead */
async function safe(key: string, fn: () => Promise<Omit<StatSection, "key">>): Promise<StatSection> {
  try {
    return { key, ...(await fn()) };
  } catch (e) {
    return {
      key,
      state: "na",
      note: `Aggregation failed: ${e instanceof Error ? e.message : String(e)}`,
      accPct: 0,
      accNote: "no data",
      metrics: [],
    };
  }
}

export async function buildStatsSnapshot(): Promise<StatsSnapshot> {
  const now = Date.now();
  const eng = engineSnapshot(); // not nem — tu catch ben in qua try o caller
  const cfg = eng.cfg;

  // 0.3.4 — read trang thai dry-run MOT lan dung chung cho 3 noi (auto / open
  // / flow) thay because each section tu read; DB dead → null, safe() tung section
  // still tu xu ly correct
  const st0 = await readAutoState().catch(() => null);
  // Flow hien du opens: B (st0.opens) + A/C/D (db truc tiep, giong /api/books-open)
  let booksOpens: any[] = [];
  try {
    const [aRows, cRows, dRows] = await Promise.all([
      (db as any).vulcanBook?.findMany({ where: { status: "open" } }) ?? [],
      (db as any).wyckoffBook?.findMany({ where: { status: "open" } }) ?? [],
      (db as any).liquidBook?.findMany({ where: { status: "open" } }) ?? [],
    ]);
    const mapBook = (r: any, lev: number) => ({ symbol: r.symbol, side: r.side, entryPrice: Number(r.entryPrice ?? 0), leverage: lev, entryTime: r.entryTime ?? r.createdAt ?? null });
    booksOpens = [...aRows.map((r: any) => mapBook(r, 5)), ...cRows.map((r: any) => mapBook(r, 1)), ...dRows.map((r: any) => mapBook(r, 3))];
  } catch { booksOpens = []; }
  const allOpens: any[] = [...(st0?.opens ?? (st0?.open ? [st0.open] : [])), ...booksOpens];
  // gia live cho trade in progress open — fetch MOT lan dung chung (before here open tu
  // fetch; gio flow + open chia se, tiet kiem 1 round-trip Binance each poll)
  let livePrice: number | null = null;
  const priceMap: Record<string, number> = {};
  if (allOpens.length > 0) {
    const syms = Array.from(new Set(allOpens.map((x: any) => x.symbol).filter(Boolean)));
    const results = await Promise.all(syms.map(async (sym) => {
      try {
        const r = await fetchBinance(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${sym}`);
        if (r.ok) return [sym, Number((await r.json()).price) || null];
      } catch {}
      return [sym, null];
    }));
    for (const [sym, px] of results) { if (px != null) priceMap[sym as string] = px as number; }
    if (st0?.open?.symbol && priceMap[st0.open.symbol] != null) livePrice = priceMap[st0.open.symbol];
  }

  // ─── 1. Market Model — du bao xu huong (thay panel Trading sessions 0.2.68) ─
  // Du bao = TONG HOP output cac model in progress chay, not must model new:
  //   • lean = (Σ prob LONG − Σ prob SHORT) / (Σ prob ca hai), skip NEUTRAL —
  //     prob already can theo phia bias luc scan should cong thang is.
  //   • regime tu universe (ti le cap uptrend) + vector phien one-hot model
  //     in progress nhan + cua book thanh khoan. Nguong ±15% new goi is nghieng han.
  const market = await safe("market", async () => {
    const active = sessionOf(now);
    const ov = sessionOverlap(now);
    const d = new Date(now);
    const minsNow = d.getUTCHours() * 60 + d.getUTCMinutes();
    const fmtDur = (m: number): string => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;

    // dem nguoc toi luc PHIEN KE open (phut) — skip phien in progress open (wait = 0)
    let nextInMin = 1440;
    let nextKey: SessionKey = "sydney";
    for (const s of SESSIONS) {
      const wait = (s.from * 60 - minsNow + 1440) % 1440;
      if (wait > 0 && wait < nextInMin) {
        nextInMin = wait;
        nextKey = s.key;
      }
    }

    // ── dong thuan tu scan new most (same nguon voi Signal dock) ──
    const scanRows: ScanRow[] = eng.scan?.rows ?? [];
    const age = eng.scan ? min(now - eng.scan.at) : null;
    const stale = !eng.scan || age == null || age > SCAN_TTL / 60_000;
    const longs = scanRows.filter((r) => r.bias === "LONG");
    const shorts = scanRows.filter((r) => r.bias === "SHORT");
    const wLong = longs.reduce((a, r) => a + r.prob, 0);
    const wShort = shorts.reduce((a, r) => a + r.prob, 0);
    const wTotal = wLong + wShort;
    const lean = wTotal > 0 ? (wLong - wShort) / wTotal : 0; // −1..+1
    const dirN = longs.length + shorts.length;
    const dirShare = scanRows.length > 0 ? dirN / scanRows.length : 0;
    const best = [...longs, ...shorts].sort((a, b) => b.prob - a.prob)[0] ?? null;

    // ── regime tu universe ──
    const uRows = eng.universe?.rows ?? [];
    const upN = uRows.filter((r) => r.trend > 0).length;
    const upShare = uRows.length > 0 ? upN / uRows.length : 0;

    const forecast: { v: string; tone: StatTone } =
      wTotal === 0
        ? { v: "no directional signal", tone: "dim" }
        : lean >= 0.15
          ? { v: "LONG", tone: "ok" }
          : lean <= -0.15
            ? { v: "SHORT", tone: "bad" }
            : { v: "BALANCED", tone: "info" };

    const oneHot = sessionOneHot(now);

    return {
      state: (scanRows.length === 0 ? "na" : stale ? "warn" : "ok") as StatState,
      note: stale
        ? `Scan ${age == null ? "unknown" : `${age}m`} old (past SCAN_TTL) — the forecast below is aggregated from that older scan; auto-cycle refreshes next 5m bucket.`
        : "Forecast = probability-weighted consensus of the FRESH scan: lean = (Σprob LONG − Σprob SHORT)/(Σboth), NEUTRAL excluded; ≥ +15% calls LONG, ≤ −15% calls SHORT, else BALANCED. Regime context from universe uptrend share. Same scan rows as the Signal dock — consistent by construction; sessions are definition-only (fixed UTC table).",
      accPct: 100,
      accNote: "aggregation of live model outputs — formula-true, no estimate",
      accent: "cyan" as StatAccent,
      charts: [
        {
          kind: "timeline" as const,
          hint: "The 4 UTC sessions across 24h (fixed table in market.ts) — red line = now. The model consumes these as one-hot features; London+NY overlap 12–16h UTC is the deep-liquidity window.",
        },
      ],
      metrics: [
        {
          k: "Forecast",
          v: forecast.v,
          sub: `${(lean * 100).toFixed(2)}% lean · Σprob LONG ${wLong.toFixed(2)} vs SHORT ${wShort.toFixed(2)}`,
          tone: forecast.tone,
          hint: "Trend forecast = probability-weighted consensus of the latest scan: lean = (Σprob LONG − Σprob SHORT) / (Σprob both), NEUTRAL excluded. lean ≥ +15% → LONG, ≤ −15% → SHORT, else BALANCED. Aggregation of existing model outputs, not a new predictive model.",
        },
        {
          k: "Directional coverage",
          v: scanRows.length > 0 ? `${(dirShare * 100).toFixed(2)}% (${dirN}/${scanRows.length})` : "—",
          sub: "scan combos with a LONG/SHORT bias",
          tone: dirShare >= 0.3 ? "ok" : dirShare > 0 ? "info" : "dim",
          hint: "Share of scanned combos currently directional (not NEUTRAL). Low coverage = the models see no clear edge right now — a balanced/flat market.",
        },
        ...(best
          ? [{
              k: "Strongest signal",
              v: `${best.symbol.replace("USDT", "")} ${best.interval}`,
              sub: `${best.bias} · prob ${(best.prob * 100).toFixed(2)}% · score ${best.score.toFixed(2)}`,
              tone: (best.bias === "LONG" ? "ok" : "bad") as StatTone,
              hint: "Highest-probability directional row in the latest scan (prob already aligned to the bias side) — the model's most confident call right now.",
            }]
          : []),
        {
          k: "Trend regime",
          v: uRows.length > 0 ? `${upN}/${uRows.length} uptrend` : "—",
          sub: "universe pairs with EMA20>EMA89 trend",
          tone: uRows.length === 0 ? "dim" : upShare > 0.5 ? "ok" : upN > 0 ? "warn" : "bad",
          hint: "Share of universe pairs in an uptrend (positive trend component of the universe score) — regime context: >50% = broad uptrend, mixed = choppy.",
        },
        {
          k: "Session input",
          v: `one-hot [${oneHot.join(" · ")}]`,
          sub: `order: Sydney · Tokyo · London · New York · liqFlag=${ov}`,
          tone: "info",
          hint: "The one-hot session vector the model receives THIS minute (train-time encoding) + the London∩NY deep-liquidity flag. Sessions are fixed UTC ranges — same frame as training.",
        },
        {
          k: "Open now",
          v: active.length ? active.map((s) => SESSION_VI[s]).join(" + ") : "between sessions",
          tone: active.length ? "ok" : "dim",
          hint: "Sessions currently open (UTC convention). Green = market hours with live liquidity, gray = quiet hours.",
        },
        {
          k: "Next session",
          v: `${SESSION_VI[nextKey]} opens in ${fmtDur(nextInMin)}`,
          tone: "info",
          hint: "Countdown to the next session open — session opens often bring volume/stop-runs; the model sees this boundary via one-hot features.",
        },
        {
          k: "Notes",
          v: "Forecast strength scales with directional coverage — a lean on 2/20 combos is noise. London + New York overlap 12–16h UTC = peak liquidity; Sydney/Tokyo hours run thinner.",
          wide: true,
          tone: "dim",
          hint: "Reading guidance: always check Directional coverage next to the Forecast — the lean % is only meaningful when enough combos are directional.",
        },
      ],
    };
  });

  // ─── 2. Win rate theo pair/TF ─────────────────────────────────────────────
  const combo = await safe("combo", async () => {
    const rows = (await db.autoTrade.findMany({
      where: { status: "closed" },
      select: { symbol: true, interval: true, status: true, pnlPct: true, methodId: true },
    })).filter((r: any) => !isFlashMethod(r.methodId)); // TACH FLASH - so chinh khong tinh flash
    const combos = comboStats(rows).slice(0, 6);
    const closed = rows.length;
    const wins = rows.filter((r) => (r.pnlPct ?? 0) > 0).length;
    // kiem cheo DOC LAP: dem win bang 1 query count rieng roi doi voi tong
    // wins do comboStats cong tay — lech ⇒ du lieu/cong thuc has van de
    const winsByCount = await db.autoTrade.count({ where: { status: "closed", pnlPct: { gt: 0 }, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } });
    const match = winsByCount === wins;
    return {
      state: (match ? "ok" : "warn") as StatState,
      note: match
        ? "Two independent paths (direct win count vs comboStats sum) match — consistent with win = ROI > 0 in autotrade.comboStats."
        : `Count mismatch: count()=${winsByCount} vs sum=${wins} — check null/odd pnlPct rows.`,
      accPct: wilsonLB(wins, closed),
      accNote: `Wilson 95% lower bound on ${closed} closed trades — worst-case WR still credible`,
      accent: "violet" as StatAccent,
      ...(combos.length > 0
        ? {
            charts: [
              {
                kind: "bars" as const,
                unit: "%",
                max: 100,
                items: combos.map((c) => ({
                  label: `${c.symbol.replace("USDT", "")} ${c.interval}`,
                  v: c.winRate,
                  // (0.2.91) chi tiet hover tung cot: so trade + ROI rong
                  sub: [`${c.closed} trades`, `net ${c.netPnlPct >= 0 ? "+" : ""}${c.netPnlPct.toFixed(2)}%`],
                })),
                hint: "Win rate per pair+timeframe (top 6 by closed trades, 0–100%). Bars ≥50% are green-tinted on the page. Hover a bar for trades count and net ROI.",
              },
              {
                // (0.2.91) ROI trung binh MOI LENH theo combo — WR high that avg
                // am is win few but lo to: chat luong trade dang after WR
                kind: "bars" as const,
                unit: "%",
                items: combos.map((c) => ({
                  label: `${c.symbol.replace("USDT", "")} ${c.interval}`,
                  v: c.closed > 0 ? c.netPnlPct / c.closed : 0,
                  sub: [`${c.closed} trades`, `WR ${c.winRate.toFixed(2)}%`, `net tong ${c.netPnlPct >= 0 ? "+" : ""}${c.netPnlPct.toFixed(2)}%`],
                })),
                hint: "Average ROI per closed trade for each pair+timeframe (net ROI sum ÷ trades) — the trade QUALITY behind the win rate: 67% WR can still lose money when losses outweigh wins. Hover a bar for trades, WR and net sum.",
              },
            ],
          }
        : {}),
      metrics: [
        { k: "Closed trades", v: String(closed), sub: `${wins} wins`, tone: "info", hint: "All AutoTrade rows with status=closed across every pair/timeframe; a win = ROI (pnlPct) > 0.",},
        { k: "Combos with data", v: String(comboStats(rows).length), tone: "info", hint: "Distinct symbol+interval combos with at least one closed trade.",},
        ...combos.map(
          (c): StatMetric => ({
            k: `${c.symbol.replace("USDT", "")} ${c.interval}`,
            v: `${c.winRate.toFixed(2)}%`,
            sub: `${c.closed} trades · net ${c.netPnlPct >= 0 ? "+" : ""}${c.netPnlPct.toFixed(2)}%`,
            // WR ≥50% xanh, ≥40% vang, below do — same nguong voi bang theo cap
            tone: c.winRate >= 50 ? "ok" : c.winRate >= 40 ? "warn" : "bad",
            hint: "Win rate of this pair+timeframe (win = ROI > 0). Tint: ≥50% green, 40–49% amber, <40% red. Sub shows trade count and net ROI sum.",
          }),
        ),
      ],
    };
  });

  // ─── 3. Universe scan ─────────────────────────────────────────────────────
  const universe = await safe("universe", async () => {
    const u = eng.universe;
    const ageMin = u ? min(now - u.at) : null;
    const stale = !u || ageMin == null || ageMin > pval("UNIVERSE_SCAN_MS", UNIVERSE_SCAN_MS) / 60_000 + 60;
    const rows = u?.rows ?? [];
    const top = rows[0];
    const upN = rows.filter((r) => r.trend > 0).length;
    return {
      state: (stale ? "warn" : "ok") as StatState,
      note: stale
        ? "Last re-rank older than 8h (+1h tolerance) — universe job may be idle; panel shows last snapshot by design (display only, not traded)."
        : "Universe snapshot within 8h re-rank window — consistent with scheduler (UNIVERSE_SCAN_MS). Score = 60% trend (EMA20/50 spread + 20-bar Donchian position) + 40% ATR% (caps at 5%), over 240 closed 1h bars (~10 days).",
      accPct: 100,
      accNote: "ranking metrics — 100% from universe.ts formula",
      accent: "sky" as StatAccent,
      ...(rows.length > 0
        ? {
            charts: [
              {
                kind: "bars" as const,
                unit: "score",
                items: rows.slice(0, 8).map((r) => ({ label: r.symbol.replace("USDT", ""), v: r.score })),
                hint: "Top-8 universe scores (60% trend + 40% ATR%, 0–5 scale). The ranking feeds pair selection candidates — higher = stronger trend/volatility mix.",
              },
            ],
          }
        : {}),
      metrics: [
        { k: "Universe pool", v: `${UNIVERSE.length} pairs`, sub: "11 staple pairs always included", tone: "info", hint: "Hardcoded candidate pool in universe.ts; the 11 staple pairs are always re-scored even if they fall out of the top.",},
        { k: "Published top", v: `${rows.length} pairs`, sub: u ? `scored ${ago(u.at)}` : "no snapshot yet", tone: rows.length > 0 ? "info" : "warn", hint: "Pairs included in the latest published snapshot (re-ranked every 8h by the scheduler).",},
        ...(top
          ? [{
              k: "Top ranked",
              v: top.symbol.replace("USDT", ""),
              sub: `score ${top.score.toFixed(2)} · ATR ${top.atrPct.toFixed(2)}% · trend ${(top.trend * 100).toFixed(2)}% · 10d ${(top.ret10d * 100).toFixed(2)}%`,
              tone: "info" as StatTone,
              hint: "Best score right now. Sub: total score, ATR% (volatility), trend share (0–100%) and 10-day return of that pair.",
            }]
          : []),
        { k: "Uptrend count", v: `${upN}/${rows.length}`, tone: rows.length === 0 ? "dim" : upN / rows.length > 0.5 ? "ok" : upN > 0 ? "warn" : "bad", hint: "Pairs with a positive trend component in the snapshot — the same regime signal the Market Model panel uses as context.",},
        { k: "Scoring window", v: `${UNIVERSE_LOOKBACK_CANDLES} 1h bars (~10 days)`, tone: "dim", hint: "Lookback used for the ranking formula — long enough to smooth intraday noise, short enough to catch regime shifts.",},
      ],
    };
  });

  // ─── 4. Auto Trade — Dry-run ──────────────────────────────────────────────
  const auto = await safe("auto", async () => {
    const st = st0 ?? (await readAutoState());
    const lw = pval("LESSON_WEIGHT", LESSON_WEIGHT);
    // H8 — chain check new: MOI closed trade must has stakeAmt > 0 (nguon delta USDT
    // keep single ledger). capitalBefore/capitalAfter chain already dead.
    const closedCurve = (await db.autoTrade.findMany({
      // SPLIT FLASH - filter flash in DB before take (filtering after take loses old history)
      where: { status: "closed", exitTime: { not: null }, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
      select: { exitTime: true, stakeAmt: true, pnlPct: true, methodId: true },
      orderBy: { exitTime: "desc" },
      take: 300,
    }));
    const chainOk = closedCurve.length === 0 || closedCurve.every((r) => (r.stakeAmt ?? 0) > 0);
    // capital curve: rebuild from delta = stakeAmt x pnlPct/100, anchored to settled wallet
    // current behavior - last point of curve always equals real balance (no UI/Telegram drift)
    const deltas = closedCurve.map((r) => ((r.stakeAmt ?? 0) * (r.pnlPct ?? 0)) / 100);
    const settledNow = (await readUnifiedSettled().catch(() => null))?.balance ?? null;
    let cum = settledNow != null ? Math.round((settledNow - deltas.reduce((s, x) => s + x, 0)) * 100) / 100 : 0;
    const eqPoints = closedCurve
      .slice()
      .reverse()
      .map((r, i) => {
        cum = Math.round((cum + deltas[closedCurve.length - 1 - i]) * 100) / 100;
        return { t: new Date(r.exitTime as Date).getTime(), v: cum };
      });
    return {
      state: (chainOk ? "ok" : "warn") as StatState,
      note: chainOk
        ? "Equity chain OK: every closed trade carries stakeAmt — deltas anchored to the live settled wallet. Paper dry-run only (AutoTrade DB)."
        : "Equity chain INCOMPLETE: some closed trades lack stakeAmt (legacy rows) — their USDT delta is unknown, the curve may drift for old trades.",
      accPct: st.stats.closed > 0 ? wilsonLB(st.stats.wins, st.stats.closed) : 0,
      accNote: st.stats.closed > 0 ? `Wilson 95% lower bound on ${st.stats.closed} trades` : "no closed trades yet",
      accent: "emerald" as StatAccent,
      ...(eqPoints.length >= 2
        ? {
            charts: [
              {
                kind: "line" as const,
                unit: "$",
                points: eqPoints,
                hint: "Equity curve: settled wallet + Σ(stakeAmt × pnlPct/100) per closed trade, anchored so the last point equals the live settled balance. Rising = compounded paper profits; hover a dot for time + exact value.",
              },
            ],
          }
        : {}),
      metrics: [
        { k: "Mode", v: cfg.on ? "Auto ON" : "Auto OFF", sub: "paper dry-run only", tone: cfg.on ? "ok" : "warn", hint: "Engine auto-trading switch (cfg.on). Green = engine may open dry-run trades automatically; amber = manual only. No real orders either way.",},
        { k: "Equity", v: st.capital != null ? `$${st.capital.toFixed(2)}` : "—", sub: "start $1000", tone: st.capital == null ? "dim" : st.capital > 1000 ? "ok" : st.capital < 1000 ? "bad" : "info", hint: "Current virtual capital. Above $1000 = net paper profit (green), below = net loss (red). See the equity curve below for the path.",},
        { k: "Closed / wins", v: `${st.stats.closed} / ${st.stats.wins}`, sub: `win rate ${st.stats.winRate.toFixed(2)}%`, tone: st.stats.closed === 0 ? "dim" : st.stats.winRate >= 50 ? "ok" : st.stats.winRate >= 40 ? "warn" : "bad", hint: "Closed trades / wins of the dry-run engine. Win-rate tint: ≥50% green, 40–49% amber, <40% red.",},
        { k: "Net ROI sum", v: `${st.stats.netPnlPct >= 0 ? "+" : ""}${st.stats.netPnlPct.toFixed(2)}%`, tone: st.stats.netPnlPct > 0 ? "ok" : st.stats.netPnlPct < 0 ? "bad" : "dim", hint: "Sum of per-trade ROI (pnlPct, leverage-inclusive, net of round-trip fees since 0.2.77) over closed trades — NOT compounded; the equity curve shows the compounded path.",},
        { k: "Lesson samples", v: `${st.stats.closed * lw}`, sub: `${st.stats.closed} trades × LESSON_WEIGHT ${lw}`, tone: "info", hint: "Pseudo-sample count feeding the self-learning loop: each closed trade counts LESSON_WEIGHT times when re-ranking parameters.",},
      ],
    };
  });

  // ─── 4b. DQF — DYNAMIC quality floor learning from whole Elliott session (0.3.2) ────
  // Only READ DATA_DIR/dqf-state.json (engine tick writes after measuring) — DO NOT touch DB here
  // (stats polls often, DB only touched where controlled — integrity lesson).
  const dqfSec = await safe("dqf", async () => {
    const f = readDqfFile();
    const s = f.state;
    const sess = s?.session;
    const wins = sess && sess.n > 0 ? Math.round((sess.wr * sess.n) / 100) : 0;
    const nSess = sess?.n ?? 0;
    const fmtF = (x: { minScore: number; minAuc: number; minAcc: number }): string =>
      `${Math.round(x.minScore)} / ${x.minAuc.toFixed(2)} / ${Math.round(x.minAcc)}`;
    const bandLabel = (b: DqfBand): string => { const hi = (b as unknown as { hi: number | null }).hi; return hi == null || hi === Infinity ? `≥${b.lo}` : `${b.lo}–${hi}`; };
    const bandBars = (bands: DqfBand[] | undefined) =>
      (bands ?? [])
        .filter((b) => b.n > 0)
        .map((b) => ({
          label: bandLabel(b),
          v: Math.round(b.exp * 100) / 100,
          sub: [`${b.n} trades · WR ${b.wr.toFixed(2)}% · avg ${b.exp >= 0 ? "+" : ""}${b.exp.toFixed(2)}%/trade`],
        }));
    const bandChart = (bands: DqfBand[] | undefined, _unitName: string, hint: string) =>
      (bands ?? []).some((b) => b.n > 0)
        ? [
            {
              kind: "bars" as const,
              unit: "%",
              items: bandBars(bands),
              hint,
            },
          ]
        : [];
    const hist0 = f.hist[0] ?? null;
    const atTarget = s?.target ? s.floors.minScore === s.target.minScore && s.floors.minAuc === s.target.minAuc && s.floors.minAcc === s.target.minAcc : false;
    const lastChange = hist0
      ? `${ago(hist0.at)} — ${Math.round(hist0.from.minScore)}/${hist0.from.minAuc.toFixed(2)}/${Math.round(hist0.from.minAcc)} → ${Math.round(hist0.to.minScore)}/${hist0.to.minAuc.toFixed(2)}/${Math.round(hist0.to.minAcc)}${atTarget ? " · Stable at target, no step needed" : ""}`
      : atTarget ? "Stable at target — no step needed" : "never changed";
    return {
      state: (!f.on ? "warn" : s && s.src === "dqf" ? "ok" : "warn") as StatState,
      note: f.on
        ? s && s.src === "dqf"
          ? `DQF holds floor authority (${fmtF(s.floors)}) — decided from ${nSess} closed trades, band target ${s.target ? fmtF(s.target) : "not enough group samples"}. Engine funnel + flip use these floors.`
          : `DQF on but NOT enough samples (need ≥ ${DQF_MIN_N} closed trades) — passthrough cfg panel floors, not evolved yet.`
        : "DQF OFF — engine uses cfg panel floors (minScore/minAuc/minAcc as in Auto panel).",
      accPct: nSess > 0 ? wilsonLB(wins, nSess) : 0,
      accNote: nSess > 0 ? `Wilson 95% lower bound on ${nSess} closed trades (whole session)` : "no closed trades yet",
      accent: "cyan" as StatAccent,
      charts: [
        ...bandChart(
          s?.bands.score,
          "%",
          "Expectancy (avg ROI%/trade, leverage+fee included) cumulated per ENTRY-SCORE band from the ENTIRE Elliott session. The DQF floor moves toward the break-even boundary: smallest floor whose band-group ≥ 0. Hover for n/WR.",
        ),
        ...bandChart(
          s?.bands.auc,
          "%",
          "Same break-even read by ENTRY-AUC band. Bands below the historical floor are thin/empty — that is expected (the old floor gated them out).",
        ),
        ...bandChart(
          s?.bands.acc,
          "%",
          "Same break-even read by ENTRY-ACC band.",
        ),
      ],
      metrics: [
        { k: "Switch", v: f.on ? "DQF ON" : "DQF OFF", sub: f.on ? "learned floors from session" : "floors = cfg panel", tone: f.on ? "ok" : "warn", hint: "DQF master switch (POST /api/dqf). ON = the dynamic quality floor learns from the whole Elliott session and overrides the panel floors at entry/flip time. OFF = panel cfg floors only. Either way nothing is applied below the safe defaults (50/0.60/55)." },
        { k: "Effective floors", v: s ? fmtF(s.floors) : fmtF({ minScore: 50, minAuc: 0.6, minAcc: 55 }), sub: s ? `source: ${s.src === "dqf" ? "DQF learned" : "cfg panel (not enough samples/off)"}` : "no cycle ran yet", tone: s?.src === "dqf" ? "ok" : "info", hint: "The floors the engine ACTUALLY used last cycle: minScore / minAuc / minAcc (entry + flip + funnel tooltips). Source shows who decided: DQF (learned) vs cfg (panel)." },
        { k: "Band target", v: s?.target ? fmtF(s.target) : "—", sub: "break-even threshold per metric", tone: "info", hint: "Band-derived target: for each metric the smallest floor whose entry-group has expectancy ≥ 0 (min 10 trades). Floors evolve ONE step (±2 score / ±0.01 AUC / ±1 ACC) toward it every ≤30min, clamped to defaults..caps." },
        { k: "Session (all)", v: `${nSess} trades`, sub: sess ? `WR ${sess.wr.toFixed(2)}% · exp ${sess.exp >= 0 ? "+" : ""}${sess.exp.toFixed(2)}%/trade · sum ROI ${sess.net >= 0 ? "+" : ""}${sess.net.toFixed(2)}%` : "—", tone: !sess ? "dim" : sess.exp >= 0 ? "ok" : "bad", hint: "The WHOLE Elliott dry-run session (every closed AutoTrade row with PnL, flips included) — the dataset DQF learns from. Need ≥ 20 closed trades before it may speak. Sum ROI is the plain sum of per-trade ROI, not compounded capital — capital ROI lives in Recent Trades." },
        { k: "Payoff", v: sess && Number.isFinite(sess.payoff) ? sess.payoff.toFixed(2) : "—", sub: "avg win / avg loss", tone: !sess ? "dim" : sess.payoff >= 1 ? "ok" : "warn", hint: "Average win / average loss of the session — payoff < 1 with low WR is the bleed pattern that pushes floors up." },
        { k: "Current reason", v: s?.why ? (s.why.length > 64 ? `${s.why.slice(0, 64)}…` : s.why) : "—", wide: true, tone: "info", hint: s?.why ?? "Full reason with numbers from the last DQF decision (also in pm2 logs at every change)." },
        { k: "Latest evolution", v: lastChange, wide: true, tone: hist0 ? "info" : "dim", hint: "Latest floor step: time + from → to (one step per change; full history below via the charts and DATA_DIR/dqf-state.json)." },
      ],
    };
  });

  // ─── 5. Signal dock — scan gan most + cong chat luong ────────────────────
  const dock = await safe("dock", async () => {
    const scan = eng.scan;
    const rows: ScanRow[] = scan?.rows ?? [];
    const age = scan ? min(now - scan.at) : null;
    const stale = !scan || age == null || age > SCAN_TTL / 60_000;
    // correct bo loc ung vien of auto-cycle: isTradeable + not regressed +
    // outside dai nhieu NOISE_BAND — here is hang will is xet enter trades
    const nb = pval("NOISE_BAND", NOISE_BAND);
    const cands = rows.filter(
      (r) => isTradeable(r, cfg.minAuc, cfg.minAcc, cfg.minScore) && !r.regressed && Math.abs(r.prob - 0.5) >= nb,
    );
    const bcast = await db.bcastVerdict.findMany();
    const pass = bcast.filter((b) => b.verdict === "pass").length;
    const biasStack = [
      { label: "LONG", n: rows.filter((r) => r.bias === "LONG").length },
      { label: "SHORT", n: rows.filter((r) => r.bias === "SHORT").length },
      { label: "NEUTRAL", n: rows.filter((r) => r.bias === "NEUTRAL").length },
    ];
    return {
      state: (stale ? "warn" : "ok") as StatState,
      note: stale
        ? `Latest scan ${age == null ? "unknown" : `${age}m`} old — past SCAN_TTL ${SCAN_TTL / 60_000}m: panel keeps last scan by design; auto-cycle refreshes next 5m bucket.`
        : `Fresh scan (< ${SCAN_TTL / 60_000}m). Candidates counted with the same auto-cycle filters: gate minAuc ${cfg.minAuc}/minAcc ${cfg.minAcc}/minScore ${cfg.minScore} + not regressed vs champion + outside noise band ±${(nb * 100).toFixed(2)}%.`,
      accPct: 100,
      accNote: "live scan metrics — counted on ScanRow",
      accent: "amber" as StatAccent,
      ...(rows.length > 0
        ? {
            charts: [
              {
                kind: "stack" as const,
                items: biasStack,
                hint: "Bias distribution of the latest scan across all combos — green LONG, red SHORT, gray NEUTRAL. The Market Model panel aggregates the same rows into the lean %.",
              },
            ],
          }
        : {}),
      metrics: [
        { k: "Latest scan", v: scan ? ago(scan.at) : "not scanned", sub: `${rows.length} combo`, tone: scan ? "info" : "bad", hint: "Age of the last full-pool scan (scheduler runs every 5m bucket). Past SCAN_TTL it is stale but kept by design.",},
        { k: "Gate-pass candidates", v: `${cands.length}/${rows.length}`, sub: cands[0] ? `best ${cands[0].symbol.replace("USDT", "")} ${cands[0].interval} score ${cands[0].score.toFixed(2)}` : "—", tone: cands.length > 0 ? "ok" : "warn", hint: "Rows passing the EXACT auto-cycle filter: quality gate (minAuc/minAcc/minScore) + not regressed vs champion + |prob−0.5| ≥ NOISE_BAND. Green when at least one candidate is actionable.",},
        { k: "NEUTRAL (skipped)", v: String(rows.filter((r) => r.bias === "NEUTRAL").length), tone: "dim", hint: "Combos the model tagged NEUTRAL — intentionally skipped, never traded.",},
        { k: "Bcast gate 5m", v: `${pass}/${bcast.length} pass`, sub: "single gate algorithm for panel + Telegram", tone: bcast.length > 0 && pass === bcast.length ? "ok" : pass > 0 ? "info" : "warn", hint: "Broadcast verdicts stored in the DB that passed the gate — the SAME algorithm filters panel display and Telegram messages.",},
      ],
    };
  });

  // ─── 6. Open auto position ────────────────────────────────────────────────
  const openPos = await safe("open", async () => {
    const st = st0 ?? (await readAutoState());
    const o = st.open;
    if (!o) {
      return {
        state: "na" as StatState,
        note: "No open auto trade — engine stays flat until a gated candidate + LLM go.",
        accPct: 100,
        accNote: "empty state — by design",
        accent: "rose" as StatAccent,
        metrics: [{ k: "Position", v: "No open trade", tone: "dim", hint: "The engine holds at most ONE dry-run position at a time. Gray = flat right now.",}],
      };
    }
    const durMs = now - new Date(o.entryTime).getTime();
    const durH = durMs / 3_600_000;
    // gia live do buildStatsSnapshot fetch san MOT lan dung chung voi flow
    const last: number | null = livePrice;
    const roi =
      last != null
        ? ((o.side === "SHORT" ? (o.entryPrice - last) / o.entryPrice : (last - o.entryPrice) / o.entryPrice) * 100 * o.leverage)
        : null;
    const slDist = last != null ? Math.abs((last - o.entryPrice) / o.entryPrice) * 100 - o.slPct : null;
    return {
      state: (durH > 24 ? "warn" : "ok") as StatState,
      note:
        durH > 24
          ? `Position open ${durH.toFixed(2)}h (>24h) — long vs 5m/flip cadence; only if no TP/SL/flip signal was strong enough. Worth LLM review.`
          : "Single dry-run position at a time. ROI = live Binance futures move × leverage — same formula as closeTradeDirect.",
      accPct: 100,
      accNote: "live price at request time (if Binance responds)",
      accent: "rose" as StatAccent,
      metrics: [
        // LONG xanh / SHORT do — correct quy uoc side of ca app (suggestions, auto-panel…)
        { k: "Position", v: `${o.side} ${o.symbol.replace("USDT", "")} ${o.interval}`, sub: `×${o.leverage} · stake ${o.stakePct ?? 100}%`, tone: o.side === "LONG" ? "ok" : "bad", hint: "The single dry-run position: side (green LONG / red SHORT), pair, timeframe; sub = leverage and % of virtual capital staked.",},
        { k: "Entry", v: String(o.entryPrice), sub: `${durH.toFixed(2)}h ago`, tone: "info", hint: "Entry price recorded when the trade opened; sub = age of the position in hours.",},
        ...(roi != null ? [{ k: "Unrealized ROI", v: `${roi >= 0 ? "+" : ""}${roi.toFixed(2)}%`, tone: (roi >= 0 ? "ok" : "bad") as StatTone, hint: "Floating ROI = price move toward the side × leverage, priced from the Binance futures ticker at request time — the same formula closeTradeDirect uses to settle.",}] : []),
        { k: "SL / TP", v: `${o.slPct}% / ${o.tpPct}%`, ...(slDist != null ? { sub: `to SL ${slDist >= 0 ? "+" : ""}${slDist.toFixed(2)} pts %` } : {}), tone: "info", hint: "Configured stop-loss / take-profit in ROI %. Sub = distance from current price to the SL level in price % (positive = price is above the SL distance).",},
        { k: "LLM at entry", v: o.llmVerdict ?? "—", sub: o.llmReason ?? undefined, tone: o.llmVerdict === "go" ? "ok" : o.llmVerdict === "skip" ? "warn" : o.llmVerdict ? "bad" : "dim", hint: "Risk-officer LLM verdict at entry: go = approved (green), skip = declined (amber), unreachable = LLM was down (red). Sub = the reason it gave.",},
      ],
    };
  });

  // ─── 7. Auto history ──────────────────────────────────────────────────────
  const hist = await safe("hist", async () => {
    const rows = (await db.autoTrade.findMany({
      // TACH FLASH - hist khong tinh flash; loc trong DB TRUOC take:2000 neu khong
      // row flash moi se day lich su autotrade chinh ra khoi cua so 2000 row
      // (By day chi con 1-2 ngay gan nhat)
      where: { OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
      select: { status: true, exitKind: true, pnlPct: true, exitTime: true, symbol: true, interval: true, side: true, capitalBefore: true, stakePct: true, capitalAfter: true, entryTime: true, leverage: true, entryPrice: true, exitPrice: true, stakeAmt: true, methodId: true },
      orderBy: { createdAt: "desc" },
      take: 2000,
    }));
    const closed = rows.filter((r) => r.status === "closed");
    const kinds = { tp: 0, sl: 0, trail: 0, flip: 0, manual: 0 };
    for (const r of closed) {
      const k = (r.exitKind ?? "") as keyof typeof kinds;
      if (k in kinds) kinds[k] += 1;
    }
    const unlabeled = closed.length - Object.values(kinds).reduce((a, b) => a + b, 0);
    const pnls = closed.map((r) => r.pnlPct ?? 0);
    const best = pnls.length ? Math.max(...pnls) : null;
    const worst = pnls.length ? Math.min(...pnls) : null;
    const avg = pnls.length ? pnls.reduce((a, b) => a + b, 0) / pnls.length : null;
    const last7d = closed.filter((r) => r.exitTime && now - new Date(r.exitTime).getTime() < 7 * 86_400_000).length;
    // Hourly and daily breakdown: PNL USD from margin times ROI, PNL pct from totals
    const pnlUsdOf = (r: typeof closed[number]) => {
      const s = Number((r as any).stakeAmt ?? 0);
      if (s > 0 && r.pnlPct != null) return s * (r.pnlPct / 100);
      return 0;
    };
    const hourFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", hour12: false });
    const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" });
    const hourKey = (d: Date) => hourFmt.format(d);
    const dayKey = (d: Date) => {
      const parts = dayFmt.formatToParts(d);
      const get = (type: string) => parts.find((x) => x.type === type)?.value ?? "";
      return `${get("year")}-${get("month")}-${get("day")}`;
    };
    type HistGroup = { n: number; wins: number; sumPnlPct: number; sumUsd: number; margin: number };
    const groupByHist = (keyFn: (d: Date) => string) => {
      const m = new Map<string, HistGroup>();
      for (const r of closed) {
        if (!r.exitTime) continue;
        const k = keyFn(new Date(r.exitTime));
        const g = m.get(k) ?? { n: 0, wins: 0, sumPnlPct: 0, sumUsd: 0, margin: 0 };
        g.n += 1;
        if ((r.pnlPct ?? 0) > 0) g.wins += 1;
        g.sumPnlPct += r.pnlPct ?? 0;
        g.sumUsd += pnlUsdOf(r);
        if (Number((r as any).stakeAmt ?? 0) > 0) g.margin += Number((r as any).stakeAmt);
        m.set(k, g);
      }
      return m;
    };
    const byHourMap = groupByHist(hourKey);
    const byDayMap = groupByHist(dayKey);
    // Day x Hour breakdown for drill-down (click a day to see its hours). Display-only aggregation.
    const byDayHourMap = new Map<string, Map<string, HistGroup>>();
    for (const r of closed) {
      if (!r.exitTime) continue;
      const d = dayKey(new Date(r.exitTime));
      const h = hourKey(new Date(r.exitTime));
      let inner = byDayHourMap.get(d);
      if (!inner) { inner = new Map(); byDayHourMap.set(d, inner); }
      const g = inner.get(h) ?? { n: 0, wins: 0, sumPnlPct: 0, sumUsd: 0, margin: 0 };
      g.n += 1;
      if ((r.pnlPct ?? 0) > 0) g.wins += 1;
      g.sumPnlPct += r.pnlPct ?? 0;
      g.sumUsd += pnlUsdOf(r);
      if (Number((r as any).stakeAmt ?? 0) > 0) g.margin += Number((r as any).stakeAmt);
      inner.set(h, g);
    }
    const toBarItems = (m: Map<string, HistGroup>) => [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, g]) => {
      const winRate = g.n ? (g.wins / g.n) * 100 : 0;
      const avgG = g.n ? g.sumPnlPct / g.n : 0;
      const totalPct = g.margin > 0 ? (g.sumUsd / g.margin) * 100 : 0;
      return { label, v: Math.round(g.sumUsd * 100) / 100, sub: [`${g.wins}/${g.n} trades, ${winRate.toFixed(1)}% win`, `avg ${avgG >= 0 ? "+" : ""}${avgG.toFixed(2)}%, total ${totalPct >= 0 ? "+" : ""}${totalPct.toFixed(2)}%`] };
    });
    const hourItems = toBarItems(byHourMap);
    const dayItems = toBarItems(byDayMap);
    const totalUsd = closed.reduce((a, r) => a + pnlUsdOf(r), 0);
    const totalMargin = closed.reduce((a, r) => a + (Number((r as any).stakeAmt ?? 0) > 0 ? Number((r as any).stakeAmt) : 0), 0);
    const totalPnlPct = totalMargin > 0 ? (totalUsd / totalMargin) * 100 : null;
    // PnL 20 closed trade gan most (old → new) — client ve cot xanh/do
    // (0.2.91) each cot kem chi tiet hover: phia · kieu close + thoi diem
    const pnlBars = closed
      .slice(0, 20)
      .reverse()
      .map((r) => ({
        label: `${r.symbol.replace("USDT", "")} ${r.interval}`,
        v: r.pnlPct ?? 0,
        sub: [
          `${r.side ?? "?"} · ${r.exitKind ?? "manual"}`,
          r.exitTime ? new Date(r.exitTime).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "",
        ].filter(Boolean),
      }));
    const charts: StatChart[] = [];
    if (pnlBars.length >= 2) {
      charts.push({
        kind: "bars",
        unit: "%",
        items: pnlBars,
        hint: "ROI of the last 20 closed trades (oldest → newest): green = profit, red = loss; height scales to the biggest absolute move. Hover a bar for pair+timeframe and exact ROI.",
      });
    }
    if (closed.length > 0) {
      charts.push({
        kind: "stack",
        items: [
          { label: "TP", n: kinds.tp },
          { label: "SL", n: kinds.sl },
          { label: "trail", n: kinds.trail },
          { label: "flip", n: kinds.flip },
          { label: "manual", n: kinds.manual },
        ],
        hint: "How closed trades ended: TP = take-profit hit (green), SL = stop-loss (red), trail = trailing stop, flip = reversed signal, manual = closed by hand. Healthy mix leans green.",
      });
    }
    // (0.2.91) win rate theo PHIA — LONG vs SHORT lech ben vung is tin hieu
    // model nghieng wrong mot huong or regime bat loi phia that
    const sideBars = (["LONG", "SHORT"] as const).map((side) => {
      const rowsS = closed.filter((r) => r.side === side);
      const winsS = rowsS.filter((r) => (r.pnlPct ?? 0) > 0).length;
      const netS = rowsS.reduce((a, r) => a + (r.pnlPct ?? 0), 0);
      return {
        label: side,
        v: rowsS.length ? (winsS / rowsS.length) * 100 : 0,
        sub: [`${winsS}/${rowsS.length} trades`, `net ${netS >= 0 ? "+" : ""}${netS.toFixed(2)}%`],
      };
    });
    if (closed.length > 0) {
      charts.push({
        kind: "bars",
        unit: "%",
        max: 100,
        items: sideBars,
        hint: "Win rate by side (LONG vs SHORT, win = ROI > 0). A persistent gap means the model leans wrong on one direction or the regime favours the other side. Hover for wins/closed and net ROI.",
      });
    }
    if (hourItems.length > 0) {
      charts.push({ kind: "bars", unit: "$", items: hourItems, hint: "Net PNL USD by closing hour (Asia/Ho_Chi_Minh). Hover a bar for trades, win rate, avg ROI and total ROI on margin." });
    }
    if (dayItems.length > 0) {
      charts.push({ kind: "bars", unit: "$", items: dayItems, hint: "Net PNL USD by closing day (Asia/Ho_Chi_Minh). Hover a bar for trades, win rate, avg ROI and total ROI on margin." });
    }
    const toTableRows = (m: Map<string, HistGroup>) => [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, g]) => {
      const wr = g.n ? (g.wins / g.n) * 100 : 0;
      const avgT = g.n ? g.sumPnlPct / g.n : 0;
      const totT = g.margin > 0 ? (g.sumUsd / g.margin) * 100 : 0;
      return [label, String(g.n), `${wr.toFixed(1)}%`, `${avgT >= 0 ? "+" : ""}${avgT.toFixed(2)}%`, `${totT >= 0 ? "+" : ""}${totT.toFixed(2)}%`, `${g.sumUsd >= 0 ? "+" : ""}$${g.sumUsd.toFixed(2)}`];
    });
    // VOLUME (round-trip notional, Binance-style): notional open + notional close.
    // Chi hien thi them; not change PnL / WR / ROI.
    const volOf = (r: typeof closed[number]) => {
      const stake = Number((r as any).stakeAmt ?? 0);
      const lev = Number(r.leverage ?? 1);
      if (stake <= 0) return 0;
      const open = stake * lev;
      const close = r.entryPrice && r.exitPrice ? open * (r.exitPrice / r.entryPrice) : open;
      return open + close;
    };
    const volMap = (keyFn: (d: Date) => string) => {
      const m = new Map<string, number>();
      for (const r of closed) {
        if (!r.exitTime) continue;
        const k = keyFn(new Date(r.exitTime));
        m.set(k, (m.get(k) ?? 0) + volOf(r));
      }
      return m;
    };
    const volByDayHour = new Map<string, Map<string, number>>();
    for (const r of closed) {
      if (!r.exitTime) continue;
      const d = dayKey(new Date(r.exitTime));
      const h = hourKey(new Date(r.exitTime));
      let inner = volByDayHour.get(d);
      if (!inner) { inner = new Map(); volByDayHour.set(d, inner); }
      inner.set(h, (inner.get(h) ?? 0) + volOf(r));
    }
    // them cot Volume enter cuoi row; khoa is phan tu dau of row
    const withVol = (rows: any[][], m: Map<string, number>) =>
      rows.map((row) => [...row, Math.round(m.get(String(row[0])) ?? 0).toLocaleString("en-US")]);
    // TOTAL row (0.6.152) — recap at the bottom of each table: trades,
    // PNL $ and Volume are summed; win rate / Avg PNL % / Total PNL % are
    // recomputed on the aggregate (not an average of averages). Volume sums the
    // same round-trip notional the per-row Volume column shows.
    const totalRow = (m: Map<string, HistGroup>, vol: Map<string, number>): any[] => {
      let n = 0, wins = 0, sumPnlPct = 0, sumUsd = 0, margin = 0, volSum = 0;
      for (const g of m.values()) {
        n += g.n;
        wins += g.wins;
        sumPnlPct += g.sumPnlPct;
        sumUsd += g.sumUsd;
        margin += g.margin;
      }
      for (const v of vol.values()) volSum += v;
      const wr = n ? (wins / n) * 100 : 0;
      const avgT = n ? sumPnlPct / n : 0;
      const totT = margin > 0 ? (sumUsd / margin) * 100 : 0;
      return [
        "Total",
        String(n),
        `${wr.toFixed(1)}%`,
        `${avgT >= 0 ? "+" : ""}${avgT.toFixed(2)}%`,
        `${totT >= 0 ? "+" : ""}${totT.toFixed(2)}%`,
        `${sumUsd >= 0 ? "+" : ""}$${sumUsd.toFixed(2)}`,
        Math.round(volSum).toLocaleString("en-US"),
      ];
    };
    const volHour = volMap(hourKey);
    const volDay = volMap(dayKey);
    if (byHourMap.size > 0) charts.push({ kind: "table", columns: ["Hour", "Trades", "Win rate", "Avg PNL %", "Total PNL %", "PNL $", "Volume"], rows: [...withVol(toTableRows(byHourMap), volHour), totalRow(byHourMap, volHour)], hint: "Trade history by closing hour (Asia/Ho_Chi_Minh). PNL USD equals stakeAmt times pnlPct. The Total row sums trades, PNL $ and volume across all hours." });
    const byDayDetails: Record<string, Array<Array<string>>> = {};
    for (const entry of byDayHourMap.entries()) { const day = entry.at(0) as string; const inner = entry.at(1) as Map<string, HistGroup>; byDayDetails[day] = withVol(toTableRows(inner), volByDayHour.get(day) ?? new Map()); }
    if (byDayMap.size > 0) charts.push({ kind: "table", columns: ["Day", "Trades", "Win rate", "Avg PNL %", "Total PNL %", "PNL $", "Volume"], rows: [...withVol(toTableRows(byDayMap), volDay), totalRow(byDayMap, volDay)], details: byDayDetails, hint: "Trade history by closing day (Asia/Ho_Chi_Minh). PNL USD equals stakeAmt times pnlPct. The Total row sums trades, PNL $ and volume across all days." });
    return {
      state: (unlabeled > 0 ? "warn" : "ok") as StatState,
      note:
        unlabeled > 0
          ? `${unlabeled} closed trades missing exitKind (pre-0.2.24 or legacy manual close) — label totals under-count; remainder is legacy.`
          : "Label totals match closed count — every close goes through closeTradeDirect (tp/sl/trail/flip/manual).",
      accPct: 100,
      accNote: "exact DB counts — not estimates",
      accent: "orange" as StatAccent,
      ...(charts.length > 0 ? { charts } : {}),
      metrics: [
        { k: "Total trades", v: String(rows.length), sub: `${rows.length - closed.length} open · ${closed.length} closed`, tone: "info", hint: "Every AutoTrade row (newest 2000): sub shows how many are still open vs closed.",},
        // TP many hon SL xanh, nguoc lai do — bang nhau then teal
        { k: "TP / SL", v: `${kinds.tp} / ${kinds.sl}`, sub: `flip ${kinds.flip} · tay ${kinds.manual}`, tone: kinds.tp > kinds.sl ? "ok" : kinds.tp < kinds.sl ? "bad" : "info" },
        { k: "Trail", v: String(kinds.trail), sub: "Price returned to the trailing stop; separate from the original stop loss.", tone: "info", hint: "Trailing-stop closes. Separate from SL.",},
        { k: "Total PNL USD", v: `${totalUsd >= 0 ? "+" : ""}$${totalUsd.toFixed(2)}`, sub: totalPnlPct != null ? `total ${totalPnlPct >= 0 ? "+" : ""}${totalPnlPct.toFixed(2)}% on margin` : undefined, tone: (totalUsd > 0 ? "ok" : totalUsd < 0 ? "bad" : "dim") as StatTone, hint: "Sum of PNL USD across closed trades. PNL USD equals stakeAmt times pnlPct." },
        ...(avg != null ? [{ k: "Avg ROI", v: `${avg >= 0 ? "+" : ""}${avg.toFixed(2)}%`, tone: (avg > 0 ? "ok" : avg < 0 ? "bad" : "dim") as StatTone, hint: "Mean ROI across all closed trades — the expectancy per trade before compounding.",}] : []),
        ...(best != null ? [{ k: "Best / worst", v: `+${best.toFixed(2)}% / ${worst ?? 0}%`, tone: "info" as StatTone, hint: "Best and worst single-trade ROIs ever recorded — the tail risk you survived.",}] : []),
        { k: "Last 7 days", v: `${last7d} closed trades`, tone: "info", hint: "Trades closed in the past 7 days — recent activity level of the engine.",},
      ],
    };
  });

  // ─── 8. Suggestion history (PHE) ──────────────────────────────────────────
  const sg = await safe("sg", async () => {
    const rows = await db.suggestion.findMany({
      select: { bias: true, prob: true, outcome: true, entryPrice: true, exitPrice: true, pnlPct: true },
      take: 5000,
      orderBy: { createdAt: "desc" },
    });
    const res = rows.filter((r) => r.outcome != null);
    const win = res.filter((r) => r.outcome === "win").length;
    const loss = res.filter((r) => r.outcome === "loss").length;
    const flat = res.filter((r) => r.outcome === "flat").length;
    // kiem cheo logic: cham lai outcome tu gia bang outcomeOf() of history.ts
    // (same ham luc resolve) — lech ⇒ du lieu resolve old wrong/cong thuc change
    let mismatch = 0;
    for (const r of res) {
      if (r.bias === "NEUTRAL" || r.exitPrice == null || !r.entryPrice) continue;
      if (outcomeOf(r.bias as XgbBiasRow, r.entryPrice, r.exitPrice) !== r.outcome) mismatch += 1;
    }
    const judged = win + loss;
    const avgPnl =
      res.filter((r) => r.outcome !== "flat" && r.pnlPct != null).length > 0
        ? res.filter((r) => r.outcome !== "flat" && r.pnlPct != null).reduce((a, r) => a + (r.pnlPct ?? 0), 0) /
          res.filter((r) => r.outcome !== "flat" && r.pnlPct != null).length
        : null;
    // (0.2.91) hit-rate theo bias — only compute sides nao CO trade already cham (ex-flat)
    const biasBars = (["LONG", "SHORT"] as const)
      .map((b) => {
        const rowsB = res.filter((r) => r.bias === b && r.outcome !== "flat");
        const wB = rowsB.filter((r) => r.outcome === "win").length;
        return {
          label: b,
          v: rowsB.length ? (wB / rowsB.length) * 100 : 0,
          sub: [`${wB}/${rowsB.length} judged (ex-flat)`],
        };
      })
      .filter((x) => x.sub[0] !== "0/0 judged (ex-flat)");
    return {
      state: (mismatch === 0 ? "ok" : "warn") as StatState,
      note:
        mismatch === 0
          ? "Re-scored all stored outcomes via outcomeOf(entry, exit) — 100% match. win = price moved with bias side at write and read."
          : `${mismatch} suggestions re-score mismatch from price — bad resolve data or formula drift. Clean before trusting hit-rate.`,
      accPct: judged > 0 ? wilsonLB(win, judged) : 0,
      accNote: judged > 0 ? `Wilson 95% lower bound on ${judged} resolved suggestions (ex-flat)` : "no scored suggestions yet",
      accent: "indigo" as StatAccent,
      ...(rows.length > 0
        ? {
            charts: [
              {
                kind: "stack" as const,
                items: [
                  { label: "win", n: win },
                  { label: "loss", n: loss },
                  { label: "flat", n: flat },
                ],
                hint: "Outcome mix of resolved suggestions: win = price moved with the bias side (green), loss = against (red), flat = inside the dead zone (gray, excluded from hit-rate).",
              },
              // (0.2.91) hit-rate theo bias LONG/SHORT — lech hai phia cho biet
              // model tot hon o huong nao
              ...(biasBars.length > 0
                ? [
                    {
                      kind: "bars" as const,
                      unit: "%",
                      max: 100,
                      items: biasBars,
                      hint: "Side-aware hit-rate by bias (win / (win+loss), ex-flat): LONG vs SHORT. A gap shows which direction the model reads better — trade confidence should follow. Hover for the judged counts.",
                    },
                  ]
                : []),
            ],
          }
        : {}),
      metrics: [
        { k: "Total suggestions", v: String(rows.length), sub: `${rows.length - res.length} awaiting horizon`, tone: "info", hint: "All stored suggestions (model proposals written during scans); sub = how many have not yet passed their evaluation horizon.",},
        { k: "Win / Loss", v: `${win} / ${loss}`, sub: `flat ${flat} (excluded from hit-rate)`, tone: judged === 0 ? "dim" : win > loss ? "ok" : win < loss ? "bad" : "info", hint: "Resolved outcomes: win = price moved with the bias side between write and read; flat counts as neither.",},
        { k: "Side-aware hit-rate", v: judged > 0 ? `${((win / judged) * 100).toFixed(2)}%` : "—", sub: "prob aligned to bias side", tone: judged === 0 ? "dim" : (win / judged) * 100 >= 50 ? "ok" : (win / judged) * 100 >= 40 ? "warn" : "bad", hint: "win / (win + loss) — the probability of each suggestion was already aligned to its bias side, so this is the honest directional accuracy. Tint: ≥50% green, 40–49% amber.",},
        ...(avgPnl != null ? [{ k: "Avg PnL", v: `${avgPnl >= 0 ? "+" : ""}${avgPnl.toFixed(2)}%`, tone: (avgPnl >= 0 ? "ok" : "bad") as StatTone, hint: "Mean PnL% over non-flat resolved suggestions.",}] : []),
        { k: "LONG / SHORT", v: `${rows.filter((r) => r.bias === "LONG").length} / ${rows.filter((r) => r.bias === "SHORT").length}`, tone: "info", hint: "Side distribution of all stored suggestions — a healthy model proposes both sides depending on regime.",},
      ],
    };
  });

  // ─── 0.3.4 — khoi FLOW cho so do APM: 1 query book trade + so lieu already has ──
  // DB dead → flow = null, trang still render cac section binh thuong.
  const flow = await (async (): Promise<StatsFlow | null> => {
    try {
      const rows = (await db.autoTrade.findMany({ // lay full: can margin/entry/exit/leverage/p1Pct/p1Share de tinh PARTIAL
        // TACH FLASH - loc trong DB truoc take (khong lam mat row autotrade chinh cu)
        where: { OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] },
        orderBy: { createdAt: "desc" },
        take: 2000,
      }));
      const closedRows = rows.filter((r) => r.status === "closed");
      const wins = closedRows.filter((r) => (r.pnlPct ?? 0) > 0).length;
      const kinds = { tp: 0, sl: 0, trail: 0, flip: 0, manual: 0 };
      for (const r of closedRows) {
        const k = (r.exitKind ?? "") as keyof typeof kinds;
        if (k in kinds) kinds[k] += 1;
      }
      const pnls = closedRows.map((r) => r.pnlPct ?? 0);
      const sumPnl = pnls.reduce((a, b) => a + b, 0);
      const scanRows: ScanRow[] = eng.scan?.rows ?? [];
      const bcast = await db.bcastVerdict.findMany();
      const uRows = eng.universe?.rows ?? [];
      const o = st0?.open ?? null;
      const ageH = o?.entryTime ? (now - new Date(o.entryTime).getTime()) / 3_600_000 : 0;
      const openPositions = allOpens.map((x: any) => {
        const px = priceMap[x.symbol] ?? (x.symbol === o?.symbol ? livePrice : null);
        const ah = x?.entryTime ? (now - new Date(x.entryTime).getTime()) / 3_600_000 : 0;
        const rr = px != null && x.entryPrice ? (x.side === "SHORT" ? (x.entryPrice - px) / x.entryPrice : (px - x.entryPrice) / x.entryPrice) * 100 * Number(x.leverage ?? 1) : null;
      return { symbol: x.symbol, side: x.side, roi: rr, ageH: ah };
      });
      const roi =
        o && livePrice != null
          ? (o.side === "SHORT"
              ? (o.entryPrice - livePrice) / o.entryPrice
              : (livePrice - o.entryPrice) / o.entryPrice) *
            100 *
            o.leverage
          : null;
      const active = sessionOf(now);
      const h = new Date(now).getUTCHours();
      let nextIn = 999;
      let nextKey: SessionKey = "sydney";
      for (const s of SESSIONS) {
        const wait = (s.from - h + 24) % 24;
        if (wait > 0 && wait < nextIn) {
          nextIn = wait;
          nextKey = s.key;
        }
      }
      const cnt = { ok: 0, warn: 0, na: 0 };
      for (const s of [market, combo, universe, auto, dqfSec, dock, openPos, hist, sg]) cnt[s.state] += 1;
      // LEDGER DUY NHAT - moi card (TOTAL EQUITY / TOTAL PNL / NET ROI / WIN RATE / TOTAL TRADES / Flow / Recent Trades) deu xai cai nay
      // NHAN A/B KHOP autostate.ts + reset endpoint (route.ts "B: AutoTrade, A: VulcanBook"):
      // A=VulcanBook (base 1000), B=AutoTrade (base 1000), C=WyckoffBook (base 0), D=LiquidBook (base 0), E=LiveBook (base 0)
      // TOTAL START = wallet start. TOTAL EQUITY = start + realized + open net PnL (single source)
      const ledger = await (async () => {
        const books = [
          { name: "A", model: "vulcanBook", start: 1000 },
          { name: "B", model: "autoTrade", start: 1000 },
          { name: "C", model: "wyckoffBook", start: 0 },
          { name: "D", model: "liquidBook", start: 0 },
          { name: "E", model: "liveBook", start: 0 },
        ] as const;
        let pnlClosed = 0, wins = 0, closed = 0;
        const perBook: Record<string, { start: number; pnlClosed: number; closed: number; wins: number }> = {};
        for (const b of books) {
          let pc = 0, w = 0, c = 0;
          try {
            // TACH FLASH — book B (autoTrade) loai row methodId=flash.
            const br: any[] = await (db as any)[b.model].findMany(b.model === "autoTrade"
              ? { where: { OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] }, take: 5000, orderBy: { createdAt: "asc" } }
              : { take: 5000, orderBy: { createdAt: "asc" } });
            for (const r of br) {
              if (r.status === "closed" || r.exitPrice != null) {
                const pct = Number(r.pnlPct ?? r.roePct ?? NaN);
                if (Number.isFinite(pct)) { c++; if (pct > 0) w++; }
                // PnL$ CHUAN single ledger (khop settlement engine + section 7): S × pnlPct/100.
                // stakeAmt thieu (row co) → fallback chuoi von THAT of era old (different null);
                // deu not has → gop 0 USD, KHONG bia (block bay Number(null)=0).
                const s = Number(r.stakeAmt);
                if (Number.isFinite(s) && s > 0 && Number.isFinite(pct)) { pc += (s * pct) / 100; continue; }
                // stake/unstake only: no capitalBefore/After fallback
              }
            }
          } catch {}
          perBook[b.name] = { start: b.start, pnlClosed: Math.round(pc*100)/100, closed: c, wins: w };
          pnlClosed += pc; wins += w; closed += c;
        }
        // Open net (da tru phi, da gom TP1) - dung allOpens, margin = stakeAmt that luc open
        let pnlOpen = 0;
        const marginOfL = (r: any): number => {
          const s = Number(r.stakeAmt);
          if (Number.isFinite(s) && s > 0) return s; // single ledger: stake already lock luc open — nguon chuan
          const d = Number(r.margin ?? r.entryCapital ?? NaN); // legacy: margin write san
          if (Number.isFinite(d) && d > 0) return d;
          const stakeRaw = Number(r.stakePct ?? r.stake ?? NaN);
          const stake = Number.isFinite(stakeRaw) && stakeRaw > 0 ? stakeRaw : 10; // VulcanBook co not luu stake → 10% (VULCAN_STAKE_PCT)
          return 0; // stake/unstake only: no capitalBefore fallback // not doan — trade not do is margin then not gop open PnL
        };
        const ledgerOpens = (allOpens as any[]).filter((x) => !isFlashMethod(x.methodId));
        for (const x of ledgerOpens) {
          const m = marginOfL(x);
          if (!(m > 0)) continue;
          const px = priceMap[x.symbol] ?? Number((x as any).markPrice ?? (x as any).lastPrice ?? NaN);
          const lev = Number(x.leverage ?? 1);
          const gross = Number.isFinite(px) && x.entryPrice ? (x.side === "SHORT" ? (x.entryPrice - px) / x.entryPrice : (px - x.entryPrice) / x.entryPrice) * 100 * lev : 0;
          const fee = feeRoi(lev) // feeRoi = 0.05*lev*2, khop settlement engine.ts;
          const sr = Number(x.p1Share ?? 0);
          const share = sr > 1 ? Math.min(1, sr/100) : Math.min(1, Math.max(0, sr));
          const hasTp1 = (x as any).p1Pct != null && share > 0;
          const net = hasTp1 ? share * Number((x as any).p1Pct) + (1-share)*(gross - fee) : gross - fee;
          pnlOpen += m * (net/100);
        }
        pnlClosed = Math.round(pnlClosed*100)/100; pnlOpen = Math.round(pnlOpen*100)/100;
        // Wallet start from DryRunState "wallet": one paper wallet across A-D, not a hard-coded 2000.
        const walletRow = await db.dryRunState.findUnique({ where: { id: "wallet" } }).catch(() => null);
        const totalStart = walletRow?.capital ?? 1000;
        return { perBook, totalStart, pnlClosed, pnlOpen, totalPnl: Math.round((pnlClosed+pnlOpen)*100)/100, totalEquity: Math.round((totalStart+pnlClosed+pnlOpen)*100)/100, wins, closed, open: ledgerOpens.length, winRate: closed ? wins/closed*100 : 0, netRoiClosed: totalStart ? pnlClosed/totalStart*100 : 0 };
      })();
      // SO CAI CHUAN: PnL$ = Σ stakeAmt × pnlPct/100 (closed — already tru phi, already gom TP1)
      // + Σ open unrealized NET. Khoi "totalPnlAllBooks" (ban why dead treo above
      // capitalBefore/After, KHONG has reader nao) already xoa — tiet kiem 5 findMany × 5000 rows each tick.
      return {
        universePool: UNIVERSE.length,
        publishedTop: uRows.length,
        uptrend: uRows.filter((r) => r.trend > 0).length,
        universeAgeMin: eng.universe ? min(now - eng.universe.at) : null,
        scanCombos: scanRows.length,
        scanAgeMin: eng.scan ? min(now - eng.scan.at) : null,
        // "GATE PASSED (RECENT)" — dem tu bang BcastVerdict (gate DUY NHAT panel + Telegram
        // dung, engine upsert each tick 5p): combo is cham in 24h gan most and chat luong
        // con reach floor. Not phu thuoc snapshot RAM eng.scan — live qua restart, thi truong
        // yen tinh still giu combo already pass lan cham gan most thay because rot ve 0.
        // Cooldown 3h/symbol (BCAST_REPEAT_MS) is luat anti-spam broadcast, KHONG must error
        // chat luong: gateRow (bcast-gate.ts) cham cooldown CUOI CUNG should reject "cooldown
        // Nm left" already qua du AUC/ACC/score/PL1/vol — compute ca nhom this to so not tut oan
        // correct luc symbol in progress hot. Rieng "outside top-30" is fail tang universe → not compute.
        gatePass: bcast.filter(
          (b) =>
            now - new Date(b.at).getTime() < 24 * 3_600_000 &&
            (b.verdict === "pass" || (b.verdict === "reject" && b.reason.includes("cooldown"))),
        ).length,
        directional: scanRows.filter((r) => r.bias !== "NEUTRAL").length,
        neutral: scanRows.filter((r) => r.bias === "NEUTRAL").length,
        bcastPass: bcast.filter((b) => b.verdict === "pass").length,
        bcastTotal: bcast.length,
        tradesTotal: rows.length,
        openTrades: rows.length - closedRows.length,
        closedTrades: closedRows.length,
        wins,
        winRate: closedRows.length > 0 ? (wins / closedRows.length) * 100 : 0,
        wilson: wilsonLB(wins, closedRows.length),
        netRoi: st0?.stats.netPnlPct ?? sumPnl,
        avgRoi: pnls.length ? sumPnl / pnls.length : 0,
        tp: kinds.tp,
        trail: kinds.trail,
        sl: kinds.sl,
        flip: kinds.flip,
        manual: kinds.manual,
        unlabeled: closedRows.length - kinds.tp - kinds.sl - kinds.trail - kinds.flip - kinds.manual,
        last7d: closedRows.filter((r) => r.exitTime && now - new Date(r.exitTime).getTime() < 7 * 86_400_000).length,
        autoOn: cfg.on,
        equity: st0?.capital ?? null,
        totalStartCapital: ledger.totalStart,
        totalEquity: ledger.totalEquity, // wallet start + realized + open net PnL (single source)
        ledger, // single ledger: perBook A/B/C/D, pnlClosed, pnlOpen, totalPnl, winRate, closed, open
        open: o ? { symbol: o.symbol, side: o.side, roi, ageH } : null,
        openPositions,
        activeSessions: active.map((s) => SESSION_VI[s]),
        nextSession: SESSION_VI[nextKey],
        nextInMin: nextIn === 999 ? 0 : nextIn * 60,
        ok: cnt.ok,
        warn: cnt.warn,
        na: cnt.na,
      };
    } catch {
      return null;
    }
  })();

  return { at: now, dqfOn: readDqfFile().on, flow, sections: [market, combo, universe, auto, dqfSec, dock, openPos, hist, sg] };
}
