// scripts/lib/perp-core.mjs - loi tin hieu + mo phong, dung CHUNG cho perp-strategies (kiem dinh) va paper-tsmom (chay that tren giay).
// Sua file nay = doi ca hai: chay lai perp-strategies --selftest va paper-tsmom --selftest.
import { readdirSync, readFileSync } from "fs";
import { homedir } from "os";

const has = (k) => process.argv.includes("--" + k);
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const DIR = arg("data", homedir() + "/elliott-research/data");
const DAY = 864e5, H4 = DAY / 6, COST = Number(arg("cost", "0.07")) / 100; // moi chieu, tren notional
const TOP = Number(arg("top", "40")), VOL = 0.2, MAXGROSS = 3;
const START = Date.UTC(2023, 0, 1), LIVE0 = Date.UTC(2023, 3, 1), SPLIT = Date.UTC(2025, 6, 1);
const SKIP = new Set(["USDCUSDT", "BUSDUSDT", "TUSDUSDT", "FDUSDUSDT", "USTCUSDT", "BTCDOMUSDT", "DEFIUSDT", "BTCSTUSDT"]);
const di = (t) => Math.floor((t - START) / DAY);
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const sd = (a) => { const m = mean(a); return a.length > 1 ? Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)) : 0; };
const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "n/a");

// ---------- du lieu: C[d] = gia dong luc 00:00 cua ngay d (nen ket thuc dung luc do), P[d] = gia khop 04:00 ngay d ----------
function pack(symbol, bars, funding, n) {
  const C = new Float64Array(n + 1).fill(NaN), P = new Float64Array(n + 1).fill(NaN), Q = new Float64Array(n + 1), F = new Float64Array(n + 1);
  for (const [t, o, , , c, q] of bars) {
    const end = t + H4;
    if (end % DAY === 0 && di(end) <= n && di(end) >= 0) C[di(end)] = c;
    const d = di(t);
    if (d >= 0 && d <= n) { if (t % DAY === H4) P[d] = o; if (d + 1 <= n) Q[d + 1] += q; } // Q[d] = volume cua ngay truoc d
  }
  for (const [t, r] of funding) { const d = di(Math.round(t / 6e4) * 6e4 - H4 - 1); /* san dong dau tre vai ms */ if (d >= 0 && d <= n) F[d] += r; } // funding tra trong (04:00 d, 04:00 d+1]
  return { symbol, C, P, Q, F };
}
function load() {
  const types = new Map(JSON.parse(readFileSync(`${DIR}/symbols.json`, "utf8")).map((s) => [s.symbol, s]));
  const n = di(Date.now()), out = [];
  for (const file of readdirSync(`${DIR}/4h`)) {
    const s = file.slice(0, -5);
    if (!file.endsWith(".json") || SKIP.has(s) || types.get(s)?.type !== "COIN") continue;
    const bars = JSON.parse(readFileSync(`${DIR}/4h/${file}`, "utf8"));
    if (bars.length < 360) continue;
    let fund; try { fund = JSON.parse(readFileSync(`${DIR}/funding/${file}`, "utf8")); } catch { continue; }
    out.push(pack(s, bars, fund, n));
  }
  return { A: out, n };
}

// ---------- dac trung tai ngay d chi dung C[<=d], Q[<=d], F[<d] ----------
const ret = (a, d, L) => a.C[d] / a.C[d - L] - 1;
function vol30(a, d) { const r = []; for (let i = d - 29; i <= d; i++) { const x = a.C[i] / a.C[i - 1] - 1; if (Number.isFinite(x)) r.push(x); } return r.length >= 20 ? Math.max(sd(r), 0.005) : NaN; }
function prepare({ A, n }) {
  const U = new Array(n + 1).fill(null).map(() => []);
  for (let d = 61; d <= n; d++) {
    const c = [];
    for (let i = 0; i < A.length; i++) {
      const a = A[i];
      if (!(a.C[d] > 0) || !(a.C[d - 60] > 0) || !(a.Q[d] > 0)) continue; // volume 0 = da ngung giao dich
      let q = 0; for (let k = d - 29; k <= d; k++) q += a.Q[k];
      c.push([i, q / 30]);
    }
    c.sort((x, y) => y[1] - x[1]);
    U[d] = c.slice(0, TOP).map(([i]) => ({ i, v: vol30(A[i], d) })).filter((x) => Number.isFinite(x.v));
  }
  return { A, n, U };
}
const norm = (w) => { let g = 0; for (const x of w.values()) g += Math.abs(x); if (g > 0) for (const [k, x] of w) w.set(k, x / g); return w; };
function ranked(D, d, key, sign) { // long 20% cao nhat, short 20% thap nhat (nhan sign), chia theo 1/vol, moi ben gross 0.5
  const s = D.U[d].map((u) => ({ ...u, k: key(D.A[u.i], d, u.i) })).filter((u) => Number.isFinite(u.k)).sort((x, y) => y.k - x.k);
  const m = Math.floor(s.length / 5), w = new Map(); if (m < 3) return w;
  for (const [side, g] of [[1, s.slice(0, m)], [-1, s.slice(-m)]]) { const t = g.reduce((x, u) => x + 1 / u.v, 0); for (const u of g) w.set(u.i, (sign * side * 0.5) / u.v / t); }
  return w;
}
const FAM = {
  tsmom: { P: [14, 28, 56], K: 5, sig: (L) => (D, d) => norm(new Map(D.U[d].filter((u) => Number.isFinite(ret(D.A[u.i], d, L))).map((u) => [u.i, Math.max(-1, Math.min(1, ret(D.A[u.i], d, L) / (u.v * Math.sqrt(L)))) / u.v]))) },
  xsmom: { P: [7, 14, 28], K: 7, sig: (L) => (D, d) => ranked(D, d, (a) => ret(a, d, L), 1) },
  xsrev: { P: [1, 2, 3], K: 2, sig: (L) => (D, d) => ranked(D, d, (a) => ret(a, d, L), -1) },
  carry: { P: [3, 7, 14], K: 7, sig: (L) => (D, d) => ranked(D, d, (a) => { let s = 0; for (let k = d - L; k < d; k++) s += a.F[k]; return s; }, -1) },
  trendlf: { P: [20, 50, 100], K: 3, sig: (L) => (D, d) => { const w = new Map(); D.A.forEach((a, i) => { if (a.symbol !== "BTCUSDT" && a.symbol !== "ETHUSDT") return; let s = 0; for (let k = d - L + 1; k <= d; k++) s += a.C[k]; if (a.C[d] > s / L) w.set(i, 0.5); }); return w; } },
};
// F[d-1] gom funding toi 04:00 ngay d, tuc 4 gio SAU moc tin hieu nhung TRUOC/ DUNG luc khop -> van biet duoc khi dat lenh.

/** Chay danh muc. sig: ham tra ti trong moi ngay (gross ~1). Tra loi nhuan rong moi ngay; .target = ti trong can nam giu tu ngay cuoi (D.n). */
function simulate(D, sig, K, cost = COST, maxGross = MAXGROSS) {
  const raw = [], hist = [], out = [];
  let w = new Map(), shadow = new Map(); // w: danh muc that; shadow: danh muc gross 1 de uoc luong bien dong
  for (let d = 101; d <= D.n; d++) {
    raw.push(sig(D, d)); if (raw.length > K) raw.shift();
    const tgt = new Map(); for (const r of raw) for (const [i, x] of r) tgt.set(i, (tgt.get(i) ?? 0) + x / K);
    for (const i of [...tgt.keys()]) if (!(D.A[i].P[d] > 0)) tgt.delete(i); // khong con gia -> khong vao
    const h = hist.slice(-60), v = h.length >= 30 ? sd(h) * Math.sqrt(365) : NaN;
    let g = 0; for (const x of tgt.values()) g += Math.abs(x);
    const lev = Number.isFinite(v) && v > 0 && g > 0 ? Math.min(VOL / v, maxGross / g) : 0;
    const step = (book) => {
      let p = 0, fu = 0; const nx = new Map();
      for (const [i, x] of book) {
        const a = D.A[i], p0 = a.P[d]; let p1 = a.P[d + 1];
        if (!(p1 > 0)) p1 = a.C[d + 1] > 0 ? a.C[d + 1] : p0; // ngung giao dich: thoat o gia cuoi co duoc
        const r = p0 > 0 ? p1 / p0 - 1 : 0; p += x * r; fu -= x * a.F[d]; nx.set(i, x * (1 + r));
      }
      for (const [i, x] of nx) nx.set(i, x / (1 + p + fu));
      return { p, fu, nx };
    };
    const next = new Map([...tgt].map(([i, x]) => [i, x * lev]));
    if (d === D.n) { out.target = next; out.annVol = v; break; } // chua co gia ngay mai
    let to = 0; for (const i of new Set([...w.keys(), ...next.keys()])) to += Math.abs((next.get(i) ?? 0) - (w.get(i) ?? 0));
    const s = step(next), sh = step(tgt);
    hist.push(sh.p + sh.fu);
    out.push({ t: START + d * DAY, net: s.p + s.fu - to * cost, price: s.p, fund: s.fu, cost: to * cost, to, gross: g * lev, w: next });
    w = s.nx;
  }
  return out;
}
function stats(R, from, to) {
  const r = R.filter((x) => x.t >= from && x.t < to), x = r.map((y) => y.net), n = x.length;
  if (n < 30) return null;
  let eq = 1, pk = 1, dd = 0; const mo = new Map();
  for (const y of r) { eq *= 1 + y.net; pk = Math.max(pk, eq); dd = Math.max(dd, 1 - eq / pk); const m = new Date(y.t).toISOString().slice(0, 7); mo.set(m, (mo.get(m) ?? 1) * (1 + y.net)); }
  const ms = [...mo.values()].map((z) => (z - 1) * 100), s = sd(x), top = [...x].sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0), sum = x.reduce((a, b) => a + b, 0), yr = 365 / n;
  return { n, sharpe: s ? (mean(x) / s) * Math.sqrt(365) : 0, t: s ? mean(x) / (s / Math.sqrt(n)) : 0, month: (eq ** (30 / n) - 1) * 100, dd: dd * 100, posM: (100 * ms.filter((z) => z > 0).length) / ms.length, m5: (100 * ms.filter((z) => z >= 5).length) / ms.length, worstM: Math.min(...ms), exTop: (sum - top) * 100, h1: mean(x.slice(0, n >> 1)) * 36500, h2: mean(x.slice(n >> 1)) * 36500, price: r.reduce((a, y) => a + y.price, 0) * yr * 100, fund: r.reduce((a, y) => a + y.fund, 0) * yr * 100, cost: r.reduce((a, y) => a + y.cost, 0) * yr * 100, to: mean(r.map((y) => y.to)), gross: mean(r.map((y) => y.gross)) };
}
const line = (s) => s ? `Sharpe ${f(s.sharpe)} t ${f(s.t, 1)} | ${f(s.month)}%/thang, MaxDD ${f(s.dd, 1)}%, thang te nhat ${f(s.worstM, 1)}%, thang duong ${f(s.posM, 0)}%, thang>=5% ${f(s.m5, 0)}% | nam: gia ${f(s.price, 1)} funding ${f(s.fund, 1)} phi -${f(s.cost, 1)} | nua1 ${f(s.h1, 0)} nua2 ${f(s.h2, 0)} bo5ngay ${f(s.exTop, 1)} | gross ${f(s.gross, 1)}x vong quay ${f(s.to)}/ngay` : "thieu du lieu";
const rng = (a) => () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

export { has, arg, DIR, DAY, H4, COST, TOP, START, LIVE0, SPLIT, di, mean, sd, f, pack, load, prepare, FAM, ranked, simulate, stats, line, rng };
