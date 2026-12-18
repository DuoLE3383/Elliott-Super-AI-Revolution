// scripts/research/gate-holdout.mts — READ-ONLY research: re-measure the entry gate on HOLDOUT data.
//
// Question: on closed Book B paper trades (AutoTrade, methodId NOT flash*, NOT force), what do
//   (a) the BTC TREND veto (engine.ts 2.4a2: block LONG alt when BTC regime on the SAME interval
//       is trend_down, computeRegime over the last 30 klines), and
//   (b) score floors 50 / 55 / 60
// do to win rate / ROI when applied as filters? Split by time: earliest 70% in-sample, latest 30%
// holdout (or the last 7 days if that gives n >= 30 and is smaller).
//
// SELECTION BIAS: every row already passed ALL live gates at the time (incl. the DQF-raised floor and
// the BTC veto itself, live since 2026-11-28). The data can only show what TIGHTENING would do; it says
// nothing about loosening (blocked signals never became trades).
//
// Safety: SQLite opened read-only; network = public GET /fapi/v1/klines only (no keys, no signed calls).
// Changes no parameter. Output: markdown on stdout (+ --out file).
//
// Run: npx -y tsx scripts/research/gate-holdout.mts [--db /opt/elliott/data/custom.db] [--out report.md]
//      [--cache ~/elliott-research/data/gate-holdout-cache] [--log ~/.pm2/logs/elliott-out.log] [--seed 7]
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

// Verbatim copy of computeRegime (src/lib/autopsy.ts) — copied, not imported, because autopsy.ts pulls in
// db / telegram / llm-pool modules with side effects. Keep in sync if the live function changes.
function computeRegime(klines: Array<{ h: number; l: number; c: number }>): string {
  if (klines.length < 10) return "unknown";
  const closes = klines.map((k) => k.c).filter((c) => c > 0);
  if (closes.length < 10) return "unknown";
  const avg = (a: Array<number>): number => a.reduce((s, v) => s + v, 0) / a.length;
  const last10 = closes.slice(-10);
  const prev10 = closes.slice(-20, -10);
  const sma10 = avg(last10);
  const sma20 = closes.length >= 20 ? avg(closes.slice(-20)) : avg(closes);
  const prevSma = prev10.length >= 10 ? avg(prev10) : sma10;
  const slope = prevSma > 0 ? ((sma10 - prevSma) / prevSma) * 100 : 0;
  const last = closes.at(-1) ?? 0;
  let hi = 0;
  let lo = Number.POSITIVE_INFINITY;
  for (const k of klines.slice(-20)) {
    if (k.h > hi) hi = k.h;
    if (k.l < lo) lo = k.l;
  }
  const rangePct = last > 0 ? ((hi - lo) / last) * 100 : 0;
  if (sma10 > sma20 * 1.001 && slope > 0.15) return "trend_up";
  if (sma10 < sma20 * 0.999 && slope < -0.15) return "trend_down";
  if (rangePct < 1.0) return "chop";
  return "range";
}

const argv = process.argv.slice(2);
const arg = (k: string, d = ""): string => {
  const i = argv.indexOf("--" + k);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : d;
};
const DB = arg("db", "/opt/elliott/data/custom.db");
const OUT = arg("out");
const CACHE = arg("cache", path.join(os.homedir(), "elliott-research", "data", "gate-holdout-cache"));
const LOG = arg("log", path.join(os.homedir(), ".pm2", "logs", "elliott-out.log"));
const SEED = Number(arg("seed", "7"));
const BOOT = Number(arg("boot", "5000"));

interface Trade { id: string; symbol: string; interval: string; side: string; entryTime: number; exitTime: number; pnlPct: number; score: number; auc: number; acc: number; methodId: string; btc?: string }
interface K { t: number; o: number; h: number; l: number; c: number }

const db = new DatabaseSync(DB, { readOnly: true });
const trades: Trade[] = (db.prepare(
  "select id,symbol,interval,side,entryTime,exitTime,pnlPct,score,auc,acc,methodId from AutoTrade where status!='open' and pnlPct is not null and exitTime is not null and (methodId is null or (methodId not like 'flash%' and methodId!='force')) order by entryTime",
).all() as Record<string, unknown>[]).map((r) => ({
  id: String(r.id), symbol: String(r.symbol), interval: String(r.interval), side: String(r.side),
  entryTime: Number(r.entryTime), exitTime: Number(r.exitTime), pnlPct: Number(r.pnlPct),
  score: Number(r.score ?? 0), auc: Number(r.auc ?? 0), acc: Number(r.acc ?? 0), methodId: String(r.methodId ?? ""),
}));
const forceN = Number((db.prepare("select count(*) n from AutoTrade where status!='open' and methodId='force'").get() as { n: number }).n);
if (trades.length < 10) { console.log("too few trades"); process.exit(0); }

// ─── BTC klines (public, cached) ────────────────────────────────────────────
const IV_MS: Record<string, number> = { "1m": 60e3, "3m": 180e3, "5m": 300e3, "15m": 900e3, "30m": 1800e3, "1h": 3600e3, "2h": 7200e3, "4h": 14400e3, "1d": 86400e3 };
mkdirSync(CACHE, { recursive: true });
async function btcKlines(iv: string, from: number, to: number): Promise<K[]> {
  const f = path.join(CACHE, `BTCUSDT-${iv}-${from}-${to}.json`);
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8")) as K[];
  const out: K[] = [];
  let s = from;
  while (s < to) {
    const url = `https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=${iv}&startTime=${s}&endTime=${to}&limit=1500`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`klines ${iv} HTTP ${r.status}`);
    const rows = (await r.json()) as unknown[][];
    if (!rows.length) break;
    for (const x of rows) out.push({ t: Number(x[0]), o: Number(x[1]), h: Number(x[2]), l: Number(x[3]), c: Number(x[4]) });
    s = Number(rows[rows.length - 1][0]) + IV_MS[iv];
    if (rows.length < 1500) break;
  }
  writeFileSync(f, JSON.stringify(out));
  return out;
}
const t0 = trades[0].entryTime, t1 = trades[trades.length - 1].entryTime;
const ivs = [...new Set(trades.map((t) => t.interval))];
const kl = new Map<string, K[]>();
const pad = (iv: string) => 40 * IV_MS[iv];
const m1 = await btcKlines("1m", t0 - 3600e3, t1 + 3600e3);
for (const iv of ivs) kl.set(iv, iv === "1m" ? m1 : await btcKlines(iv, t0 - pad(iv), t1 + IV_MS[iv]));
const lastLE = (a: K[], t: number): number => { let lo = 0, hi = a.length - 1, ans = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m].t <= t) { ans = m; lo = m + 1; } else hi = m - 1; } return ans; };
// Live engine: fetchKlinesDirect(BTCUSDT, interval, 30) -> last 30 klines INCLUDING the forming one.
// Reconstruct: closed klines + forming kline whose close/high/low are taken from 1m data up to the entry minute.
function regimeAt(iv: string, t: number): string {
  const a = kl.get(iv); if (!a) return "unknown";
  const i = lastLE(a, t); if (i < 0) return "unknown";
  const win = a.slice(Math.max(0, i - 29), i).map((k) => ({ ...k }));
  const cur = a[i];
  const j = lastLE(m1, t);
  const mins = m1.filter((k) => k.t >= cur.t && k.t <= (j >= 0 ? m1[j].t : cur.t));
  const forming: K = mins.length ? { t: cur.t, o: cur.o, h: Math.max(...mins.map((k) => k.h)), l: Math.min(...mins.map((k) => k.l)), c: mins[mins.length - 1].c } : cur;
  win.push(forming);
  return computeRegime(win);
}
for (const tr of trades) tr.btc = regimeAt(tr.interval, tr.entryTime);

// ─── stats ──────────────────────────────────────────────────────────────────
let rs = SEED >>> 0 || 1;
const rnd = () => { rs ^= rs << 13; rs >>>= 0; rs ^= rs >>> 17; rs ^= rs << 5; rs >>>= 0; return rs / 4294967296; };
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const median = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const wilson = (k: number, n: number): [number, number] => { if (!n) return [NaN, NaN]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [(c - w) / d, (c + w) / d]; };
const boot = (a: number[]): [number, number] => {
  if (a.length < 2) return [NaN, NaN];
  rs = SEED >>> 0 || 1; // reseed per call: identical trade sets give identical CIs
  const ms: number[] = [];
  for (let b = 0; b < BOOT; b++) { let s = 0; for (let i = 0; i < a.length; i++) s += a[Math.floor(rnd() * a.length)]; ms.push(s / a.length); }
  ms.sort((x, y) => x - y);
  return [ms[Math.floor(0.025 * BOOT)], ms[Math.floor(0.975 * BOOT)]];
};
const maxDD = (a: number[]) => { let cum = 0, pk = 0, dd = 0; for (const x of a) { cum += x; pk = Math.max(pk, cum); dd = Math.max(dd, pk - cum); } return dd; };
const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "n/a");

interface Variant { name: string; keep: (t: Trade) => boolean }
const vetoLong = (t: Trade) => !(t.side === "LONG" && t.symbol !== "BTCUSDT" && t.btc === "trend_down");
const vetoSym = (t: Trade) => vetoLong(t) && !(t.side === "SHORT" && t.symbol !== "BTCUSDT" && t.btc === "trend_up");
const variants: Variant[] = [];
for (const v of [false, true]) for (const fl of [50, 55, 60]) variants.push({ name: `veto ${v ? "ON " : "OFF"} · floor ${fl}`, keep: (t) => t.score >= fl && (!v || vetoLong(t)) });
// exploratory only (NOT the live gate, NOT a recommendation): symmetric veto + floors above the observed score range
const explore: Variant[] = [
  { name: "[expl] symmetric veto (also SHORT in BTC trend_up) · floor 60", keep: (t) => t.score >= 60 && vetoSym(t) },
  { name: "[expl] veto ON · floor 100", keep: (t) => t.score >= 100 && vetoLong(t) },
  { name: "[expl] veto ON · floor 105", keep: (t) => t.score >= 105 && vetoLong(t) },
  { name: "[expl] veto ON · floor 110", keep: (t) => t.score >= 110 && vetoLong(t) },
];

const N = trades.length;
const cut70 = Math.floor(N * 0.7);
const last7 = trades.filter((t) => t.entryTime >= t1 - 7 * 86400e3);
const useLast7 = last7.length >= 30 && last7.length < N - cut70;
const hold = useLast7 ? last7 : trades.slice(cut70);
const ins = trades.filter((t) => !hold.includes(t));
const dt = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

function table(set: Trade[], vs: Variant[]): string {
  const head = "| variant | n | blocked | WR % [Wilson 95%] | mean ROI % | median ROI % | sum ROI % | PF | maxDD (ROI pts) | mean ROI boot 95% CI |\n|---|---|---|---|---|---|---|---|---|---|";
  const lines = vs.map((v) => {
    const k = set.filter(v.keep), r = k.map((t) => t.pnlPct), w = r.filter((x) => x > 0).length;
    const [lo, hi] = wilson(w, r.length), gw = r.filter((x) => x > 0).reduce((a, b) => a + b, 0), gl = -r.filter((x) => x <= 0).reduce((a, b) => a + b, 0);
    const [bl, bh] = boot(r);
    return `| ${v.name} | ${r.length} | ${set.length - r.length} | ${f(100 * w / Math.max(1, r.length), 1)} [${f(100 * lo, 1)}–${f(100 * hi, 1)}] | ${f(mean(r))} | ${f(median(r))} | ${f(r.reduce((a, b) => a + b, 0), 1)} | ${gl > 0 ? f(gw / gl) : "inf"} | ${f(maxDD(r), 1)} | [${f(bl)}, ${f(bh)}] |`;
  });
  return [head, ...lines].join("\n");
}
const cnt = (a: Trade[], p: (t: Trade) => boolean) => a.filter(p).length;
const regimeTab = (set: Trade[]) => {
  const g = new Map<string, number[]>();
  for (const t of set) { const k = `${t.side} · BTC ${t.btc}`; (g.get(k) ?? g.set(k, []).get(k)!).push(t.pnlPct); }
  return ["| side · BTC regime (same TF) | n | WR % | mean ROI % |", "|---|---|---|---|", ...[...g.entries()].sort().map(([k, r]) => `| ${k} | ${r.length} | ${f(100 * r.filter((x) => x > 0).length / r.length, 1)} | ${f(mean(r))} |`)].join("\n");
};

// ─── log counts (only what pm2 still holds) ─────────────────────────────────
let logInfo = "log not found";
if (existsSync(LOG)) {
  const txt = readFileSync(LOG, "utf8"), ls = txt.split("\n");
  const ts = ls.map((l) => /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]/.exec(l)?.[1]).filter(Boolean) as string[];
  const btcBlocks = ls.filter((l) => l.includes("BTC TREND BLOCK LONG")).length;
  const btcErr = ls.filter((l) => l.includes("BTC trend filter error")).length;
  const zero = ls.filter((l) => l.includes("0 combo tradeable")).length;
  const floorLines = ls.map((l) => /effective DQF floors: Score (\d+)→(\d+)/.exec(l)).filter(Boolean) as RegExpExecArray[];
  const effFloors = [...new Set(floorLines.map((m) => `${m[1]}→${m[2]}`))].join(", ");
  logInfo = `pm2 log window ${ts[0] ?? "?"} → ${ts[ts.length - 1] ?? "?"} (older logs rotated away): BTC TREND BLOCK lines ${btcBlocks}, BTC filter fail-open errors ${btcErr}, "0 combo tradeable" cycles ${zero}, effective DQF score floor seen: ${effFloors || "n/a"}`;
}

const allS = trades.map((t) => t.score);
const md = `# Entry-gate holdout re-measure (BTC veto × score floor 50/55/60)

Generated ${new Date().toISOString()} by scripts/research/gate-holdout.mts (read-only; DB ${DB}).

**Data**: ${N} closed Book B paper trades (AutoTrade, methodId not flash*, ${forceN} 'force' trades excluded as they bypass gates), entries ${dt(t0)} → ${dt(t1)} UTC.
LONG ${cnt(trades, (t) => t.side === "LONG")} / SHORT ${cnt(trades, (t) => t.side === "SHORT")}. Score range ${f(Math.min(...allS), 1)}–${f(Math.max(...allS), 1)} (median ${f(median(allS), 1)}); trades with score < 50/55/60: ${cnt(trades, (t) => t.score < 50)}/${cnt(trades, (t) => t.score < 55)}/${cnt(trades, (t) => t.score < 60)}.
**Split**: ${useLast7 ? "last 7 days" : "time-ordered 70/30"} — in-sample n=${ins.length} (${dt(ins[0]?.entryTime ?? 0)} → ${dt(ins[ins.length - 1]?.entryTime ?? 0)}), HOLDOUT n=${hold.length} (${dt(hold[0].entryTime)} → ${dt(hold[hold.length - 1].entryTime)}).
**BTC veto recompute**: computeRegime (src/lib/autopsy.ts) on the last 30 BTCUSDT klines of the trade's interval at entry (forming candle rebuilt from 1m data). Veto fires on ${cnt(trades, (t) => !vetoLong(t))} of ${N} trades (holdout ${cnt(hold, (t) => !vetoLong(t))}).
ROI = pnlPct (ROE % on margin, net of modelled fees). maxDD = largest peak-to-trough drop of the cumulative per-trade ROI sum. Bootstrap ${BOOT}× (seed ${SEED}).

## HOLDOUT
${table(hold, variants)}

## In-sample (contrast)
${table(ins, variants)}

## Exploratory tightening (NOT the live gate, NOT a recommendation)
HOLDOUT:
${table(hold, explore)}

In-sample:
${table(ins, explore)}

## Outcome by side × BTC regime (all ${N})
${regimeTab(trades)}

## Blocked-signal counts from logs
${logInfo}
`;
console.log(md);
if (OUT) { writeFileSync(OUT, md); console.error(`written ${OUT}`); }
