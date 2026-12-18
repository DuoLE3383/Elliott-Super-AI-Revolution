// scripts/perp-strategies.mjs - kiem dinh cac huong CO CO CHE tren toan bo perp USDT (chi doc, khong dat lenh)
//
// DANG KY TRUOC (17/12/2026, truoc khi xem ket qua):
//   Tap DEV   : 2023-04-01 .. 2025-06-30  -> chon 1 tham so/ho chien luoc theo Sharpe sau phi.
//   Tap HOLDOUT: 2025-07-01 .. nay         -> cham MOT lan voi --holdout, khong chinh lai sau do.
//   DAT khi (tat ca, sau phi + funding): Sharpe DEV >= 1 | Sharpe HOLDOUT >= 0.8 | t ca giai doan >= 3 |
//     hai nua HOLDOUT deu duong | bo 5 ngay tot nhat van duong | phi x2 van duong | hon 95% danh muc ngau nhien tren HOLDOUT.
// Ho chien luoc:
//   tsmom  : theo xu huong tung coin (long/short theo dau loi nhuan L ngay)
//   xsmom  : long nhom manh nhat, short nhom yeu nhat (L ngay)
//   xsrev  : nguoc lai xsmom, L rat ngan
//   carry  : short coin funding cao nhat, long funding thap nhat (trung binh L ngay)
//   trendlf: BTC/ETH chi long khi tren trung binh L ngay, khong thi dung ngoai
//   combo  : trung binh deu tsmom + xsmom + carry da chon tren DEV
// Mo phong: universe theo THOI DIEM (top N volume 30 ngay truoc, niem yet >= 60 ngay), gom coin da ngung giao dich ma san con liet ke
//   (thieu ~15 coin bi go han nhu MATIC, EOS, RNDR; them lai thi Sharpe tsmom doi < 0.02).
//   Tin hieu dung gia dong 00:00 UTC, khop luc 04:00 UTC. Gia giam dan ti trong qua K ngay. Muc tieu bien dong 20%/nam, gross toi da 3x.
// Chay: node scripts/perp-strategies.mjs            (DEV)
//       node scripts/perp-strategies.mjs --holdout  (cham holdout)
//       node scripts/perp-strategies.mjs --selftest (du lieu gia + kiem tra nhin truoc)
import { writeFileSync } from "fs";
import { COST, DAY, FAM, H4, LIVE0, SPLIT, START, TOP, di, f, has, line, load, mean, pack, prepare, ranked, rng, simulate, stats } from "./lib/perp-core.mjs";

const randomSig = (seed) => { const m = new Map(); return (D, d) => { const b = Math.floor(d / 7); return ranked(D, d, (a, _, i) => { const k = seed * 1e7 + b * 1000 + i; if (!m.has(k)) m.set(k, rng(k)()); return m.get(k); }, 1); }; };
const combo = (picks) => { const ss = ["tsmom", "xsmom", "carry"].map((k) => FAM[k].sig(picks[k])); return (D, d) => { const w = new Map(); for (const s of ss) for (const [i, x] of s(D, d)) w.set(i, (w.get(i) ?? 0) + x / 3); return w; }; };

function dev(D, end, log = console.log) {
  const picks = {}, runs = {};
  for (const [k, F] of Object.entries(FAM)) {
    let best = null;
    for (const L of F.P) { const R = simulate(D, F.sig(L), F.K), s = stats(R, LIVE0, end); log(`${k.padEnd(8)} L=${String(L).padStart(3)}  ${line(s)}`); if (s && (!best || s.sharpe > best.s.sharpe)) best = { L, s, R }; }
    picks[k] = best.L; runs[k] = best.R;
  }
  runs.combo = simulate(D, combo(picks), 6); log(`combo           ${line(stats(runs.combo, LIVE0, end))}`);
  return { picks, runs };
}

if (has("selftest")) {
  const n = 1440, make = (mode, seed) => {
    const r = rng(seed), z = () => r() + r() + r() + r() + r() + r() - 3, A = [];
    for (let s = 0; s < 50; s++) {
      const bars = []; let p = 100, drift = 0;
      for (let i = 0; i < n * 6; i++) { if (i % 360 === 0) drift = mode ? z() * 0.0008 : 0; const o = p; p *= 1 + drift + 0.012 * z(); bars.push([START + i * H4, o, o, o, p, 1e6 * (s + 1)]); }
      A.push(pack(s === 0 ? "BTCUSDT" : s === 1 ? "ETHUSDT" : "S" + s, bars, [], n));
    }
    return prepare({ A, n });
  };
  const end = START + n * DAY, q = () => {}, pl = dev(make(1, 11), end, q), no = Array.from({ length: 24 }, (_, s) => make(0, 100 + s));
  const S = (x, k) => stats(x.runs[k], LIVE0, end).sharpe;
  const found = S(pl, "xsmom") > 1.5 && S(pl, "tsmom") > 1.5, nz = {};
  // tham so CO DINH (khong chon): trung binh Sharpe tren ngau nhien phai ~0 hoac am (phi), va t >= 3 phai gan nhu khong xay ra
  for (const k of ["tsmom", "xsmom", "xsrev", "combo"]) nz[k] = no.map((D) => stats(k === "combo" ? simulate(D, combo({ tsmom: 28, xsmom: 14, carry: 7 }), 6) : simulate(D, FAM[k].sig(FAM[k].P[1]), FAM[k].K), LIVE0, end));
  const clean = Object.values(nz).every((a) => mean(a.map((x) => x.sharpe)) < 2 * 0.55 / Math.sqrt(24) && a.every((x) => x.t < 3));
  // nhin truoc: lam hong moi du lieu SAU ngay X, ti trong toi ngay X phai y nguyen
  const a = make(1, 11), b = make(1, 11), X = 900; let same = true;
  for (const s of b.A) for (let d = X + 1; d <= n; d++) { s.C[d] *= 3; s.P[d] *= 3; s.Q[d] *= 9; s.F[d] = 1; }
  const b2 = prepare({ A: b.A, n });
  for (const [k, F] of Object.entries(FAM)) for (const L of F.P) if (JSON.stringify([...F.sig(L)(a, X)]) !== JSON.stringify([...F.sig(L)(b2, X)])) { same = false; console.log("nhin truoc o " + k); }
  console.log(`mau cai san: xsmom ${f(S(pl, "xsmom"))} tsmom ${f(S(pl, "tsmom"))} | ngau nhien (TB Sharpe / cao nhat / t cao nhat): ${Object.entries(nz).map(([k, a]) => `${k} ${f(mean(a.map((x) => x.sharpe)))}/${f(Math.max(...a.map((x) => x.sharpe)))}/${f(Math.max(...a.map((x) => x.t)), 1)}`).join("  ")} | khong nhin truoc: ${same}`);
  console.log("TU KIEM TRA: " + (found && clean && same ? "DAT" : "KHONG DAT")); process.exit(found && clean && same ? 0 : 1);
}

const D = prepare(load()), END = START + D.n * DAY;
console.log(`${D.A.length} coin | ${new Date(LIVE0).toISOString().slice(0, 10)}..${new Date(END).toISOString().slice(0, 10)} | phi ${f(COST * 100)}%/chieu | top ${TOP}\n== DEV (toi 2025-06-30) ==`);
const { picks, runs } = dev(D, SPLIT);
console.log("tham so chon tren DEV:", JSON.stringify(picks));
if (!has("holdout")) { console.log("\nHOLDOUT dang khoa. Chay --holdout de cham mot lan."); process.exit(0); }
console.log("\n== HOLDOUT (2025-07-01 ..) ==");
const rnd = Array.from({ length: 100 }, (_, i) => stats(simulate(D, randomSig(i + 1), 7), SPLIT, END).sharpe).sort((a, b) => a - b);
const report = {};
for (const k of [...Object.keys(FAM), "combo"]) {
  const sig = k === "combo" ? combo(picks) : FAM[k].sig(picks[k]), K = k === "combo" ? 6 : FAM[k].K;
  const d = stats(runs[k], LIVE0, SPLIT), h = stats(runs[k], SPLIT, END), all = stats(runs[k], LIVE0, END), x2 = stats(simulate(D, sig, K, COST * 2), SPLIT, END);
  const C = { "Sharpe DEV>=1": d.sharpe >= 1, "Sharpe HO>=0.8": h.sharpe >= 0.8, "t ca ky>=3": all.t >= 3, "2 nua HO duong": h.h1 > 0 && h.h2 > 0, "bo 5 ngay": h.exTop > 0, "phi x2": x2.month > 0, "hon 95% ngau nhien": h.sharpe > rnd[95] };
  const fail = Object.entries(C).filter(([, v]) => !v).map(([n]) => n);
  console.log(`\n${k} (L=${picks[k] ?? "-"})\n  HO : ${line(h)}\n  ALL: ${line(all)}\n  ${fail.length ? "✘ TRUOT: " + fail.join(", ") : "★ DAT"}`);
  report[k] = { L: picks[k], dev: d, holdout: h, all, cost2: x2, fail, daily: runs[k].map((r) => [r.t, +r.net.toFixed(6)]) };
}
console.log(`\nngau nhien tren HOLDOUT: trung vi Sharpe ${f(rnd[50])}, muc 95% ${f(rnd[95])}`);
const btc = D.A.find((a) => a.symbol === "BTCUSDT"); console.log(`BTC tren HOLDOUT: ${f((btc.C[D.n] / btc.C[di(SPLIT)] - 1) * 100, 1)}%`);
writeFileSync("download/perp-strategies.json", JSON.stringify({ at: new Date().toISOString(), picks, random95: rnd[95], report }));
