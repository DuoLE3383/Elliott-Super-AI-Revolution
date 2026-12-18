// scripts/paper-tsmom.mjs - hai vi PAPER theo xu huong 28 ngay (tsmom): "1x" (gross <= 1x) va "max" (luon 25x). KHONG dat lenh that, KHONG dung toi DB/engine cua app.
//
// Moi ngay mot lan, tu 04:00 UTC (11:00 gio VN): cap nhat nen/funding, tinh ti trong bang DUNG ma cua backtest
// (lib/perp-core.mjs), khop gia lap o bid/ask that + phi taker 0.05%, tru funding that tu san.
// So: ~/elliott-research/paper-tsmom/{runs,max/runs}/YYYY-MM-DD.json - moi ngay 1 file tron ven, trang thai = file moi nhat. Chay lai trong ngay = khong lam gi.
// Vi "max": cung ti trong nhung phong len tong 25x, khong co luat dung 25%; thanh ly khi von <= 1% tong vi the. Moi gio phat lai
//   gia dong 5 phut (hoac 1h/4h neu may tat lau) tu lan kiem tra truoc, nen may tat cung khong thoat chay; chua tinh rau nen va funding trong ngay. Chay roi la het, khong nap lai. Thu tren lich su: 55% chay trong 7 ngay.
// Luat vi "1x" chot truoc (18/12/2026): tham so L=28, K=5, bien dong muc tieu 20%/nam, gross <= 1x, KHONG chinh trong luc chay.
//   Sut giam >= 25% tu dinh -> dong het va dung. Xem xet lan dau sau >= 90 ngay; ket qua nay mot minh no khong du de dung tien that.
//
// Backtest cua huong nay TRUOT 2/7 tieu chi da dang ky: t ca ky 1.95 < 3, Sharpe holdout 0.95 < muc 95% ngau nhien 1.18.
//
//   node scripts/paper-tsmom.mjs            chay (cron goi moi gio, tu bo qua neu da xong)
//   node scripts/paper-tsmom.mjs --report   xem ket qua
//   node scripts/paper-tsmom.mjs --selftest kiem tra so sach + phat lai 1 nam qua so paper, so voi backtest
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { DAY, FAM, H4, START, arg, di, f, has, load, mean, prepare, sd, simulate } from "./lib/perp-core.mjs";

const L = 28, K = FAM.tsmom.K, GROSS = 1, CAPITAL = 10000, FEE = 0.0005, MAXDD = 0.25, CLOCK = 4 * 3600e3;
const HOME = arg("dir", homedir() + "/elliott-research/paper-tsmom"), BOOKS = [{ name: "1x", dir: HOME + "/runs", stop: true }, { name: "max 25x", dir: HOME + "/max/runs", lev: 25, stop: false }], MAINT = 0.01;
const BASE = "https://fapi.binance.com", sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const model = (D, cost) => simulate(D, FAM.tsmom.sig(L), K, cost, GROSS);

/**
 * Mot ngay so sach, ham thuan. st: {cash, pos:{sym:{qty,px}}, peak}. target: Map sym -> ti trong.
 * quote(sym) -> {bid, ask, step, min} hoac null (khong con giao dich). funding: {sym: tien TRA (+) hay NHAN (-)}.
 */
export function settle(st, target, quote, funding, fee = FEE, stop = true) {
  let cash = st.cash, fundingPaid = 0; const pos = {}, trades = [], forced = [];
  for (const [s, p] of Object.entries(st.pos)) {
    fundingPaid += funding[s] ?? 0;
    const q = quote(s);
    if (q) pos[s] = { qty: p.qty, px: (q.bid + q.ask) / 2 };
    else { cash += p.qty * p.px * (1 - Math.sign(p.qty) * fee); forced.push(s); trades.push({ s, qty: -p.qty, px: p.px, fee: Math.abs(p.qty * p.px) * fee, forced: true }); } // thoat o gia cuoi biet duoc
  }
  cash -= fundingPaid;
  const equity0 = cash + Object.values(pos).reduce((a, p) => a + p.qty * p.px, 0);
  const gross0 = Object.values(pos).reduce((a, p) => a + Math.abs(p.qty * p.px), 0);
  if (st.dead || (gross0 > 0 && equity0 <= MAINT * gross0)) return { cash: 0, pos: {}, peak: st.peak, halt: true, dead: true, equity: 0, equity0: 0, fees: 0, spread: 0, funding: fundingPaid, gross: 0, net: 0, trades: [], forced, skipped: [] }; // thanh ly
  const peak0 = Math.max(st.peak, equity0), halt = st.halt || (stop && equity0 <= peak0 * (1 - MAXDD));
  const want = halt ? new Map() : target;
  let fees = trades.reduce((a, t) => a + t.fee, 0), spread = 0; const skipped = [];
  for (const s of new Set([...Object.keys(pos), ...want.keys()])) {
    const q = quote(s); if (!q) { skipped.push(s); continue; }
    const mid = (q.bid + q.ask) / 2, cur = pos[s]?.qty ?? 0, w = want.get(s) ?? 0;
    const lots = (w * equity0) / mid / q.step, goal = Math.trunc(lots + Math.sign(lots) * 1e-9) * q.step;
    const qty = goal - cur; if (Math.abs(qty) < q.step / 2) continue;
    if (Math.abs(qty) * mid < q.min && goal !== 0) { skipped.push(s); continue; } // duoi lenh toi thieu; dong han thi luon duoc (reduceOnly)
    const px = qty > 0 ? q.ask : q.bid, c = Math.abs(qty) * px * fee;
    cash -= qty * px + c; fees += c; spread += Math.abs(qty) * Math.abs(px - mid);
    trades.push({ s, qty, px, fee: c });
    if (goal === 0) delete pos[s]; else pos[s] = { qty: goal, px: mid };
  }
  const equity = cash + Object.values(pos).reduce((a, p) => a + p.qty * p.px, 0);
  return { cash, pos, peak: Math.max(peak0, equity), halt, dead: false, equity, equity0, fees, spread, funding: fundingPaid, gross: Object.values(pos).reduce((a, p) => a + Math.abs(p.qty * p.px), 0) / equity, net: Object.values(pos).reduce((a, p) => a + p.qty * p.px, 0) / equity, trades, forced, skipped };
}
const fresh = () => ({ cash: CAPITAL, pos: {}, peak: CAPITAL, halt: false });

async function get(path) {
  let err;
  for (let n = 0; n < 5; n++) {
    try {
      const r = await fetch(BASE + path, { signal: AbortSignal.timeout(20000) });
      if (r.status === 429 || r.status === 418) { await sleep(1000 * (Number(r.headers.get("retry-after")) || 60)); continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status} ${path.split("?")[0]}`);
      return await r.json();
    } catch (e) { err = e; await sleep(2000 * (n + 1)); }
  }
  throw err ?? new Error("bi gioi han toc do " + path.split("?")[0]);
}
const runsList = (b) => (existsSync(b.dir) ? readdirSync(b.dir).filter((x) => /^\d{4}-\d\d-\d\d\.json$/.test(x)).sort() : []);
const readRun = (b, x) => JSON.parse(readFileSync(join(b.dir, x), "utf8"));
const lastRun = (b) => { const x = runsList(b).at(-1); return x ? readRun(b, x) : null; };
const save = (file, v) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file + ".tmp", JSON.stringify(v, null, 1)); renameSync(file + ".tmp", file); };
const books = async () => new Map((await get("/fapi/v1/ticker/bookTicker")).map((b) => [b.symbol, { bid: +b.bidPrice, ask: +b.askPrice }]));
/** Phong ti trong len tong gross co dinh. */
const scale = (t, lev) => { const g = [...t.values()].reduce((a, x) => a + Math.abs(x), 0); return g > 0 ? new Map([...t].map(([s, x]) => [s, (x * lev) / g])) : t; };

/** Gia dong cua tung nen tu luc `since` toi nay: Map thoi diem dong -> gia. Nen co volume thoi (coin da ngung: gia cuoi that). */
async function closes(sym, since) {
  const gap = Date.now() - since, [itv, ms] = gap < 8 * 3600e3 ? ["5m", 300e3] : gap < 96 * 3600e3 ? ["1h", 3600e3] : ["4h", H4];
  const rows = await get(`/fapi/v1/klines?symbol=${sym}&interval=${itv}&startTime=${Math.ceil(since / ms) * ms}&limit=${gap < 396 * 3600e3 ? 99 : 1500}`);
  await sleep(60);
  return new Map(rows.filter((r) => +r[7] > 0).map((r) => [Math.min(r[6] + 1, Date.now()), +r[4]]));
}
/** Ham thuan: di doc cac moc gia, tra ve moc dau tien von <= MAINT * tong vi the (hoac null), cung von cuoi va gia cuoi. */
export function replay(state, paths) {
  const px = Object.fromEntries(Object.entries(state.pos).map(([s, p]) => [s, p.px])); let eq = state.cash, at = null;
  const val = () => { let g = 0; eq = state.cash; for (const [s, p] of Object.entries(state.pos)) { eq += p.qty * px[s]; g += Math.abs(p.qty * px[s]); } return g; };
  val();
  for (const t of [...new Set(Object.values(paths).flatMap((m) => [...m.keys()]))].sort((a, b) => a - b)) {
    for (const [s, m] of Object.entries(paths)) if (m.has(t)) px[s] = m.get(t);
    const g = val(); if (g > 0 && eq <= MAINT * g) { at = t; break; }
  }
  return { at, equity: eq, px };
}
/** Moi gio: vi don bay con song khong? Phat lai gia tu lan kiem tra truoc, ke ca khi may da tat. */
async function checkLiquidation() {
  for (const b of BOOKS.filter((x) => x.lev)) {
    const z = lastRun(b); if (!z || z.state.dead || !Object.keys(z.state.pos).length) continue;
    const since = z.marks?.at(-1)?.t ?? z.filledAt, now = Date.now(), paths = {};
    for (const s of Object.keys(z.state.pos)) paths[s] = await closes(s, since);
    const pos = Object.fromEntries(Object.entries(z.state.pos).map(([s, p]) => [s, { ...p, px: z.markPx?.[s] ?? p.px }])), r = replay({ cash: z.state.cash, pos }, paths);
    const marks = [...(z.marks ?? []), { t: now, equity: +r.equity.toFixed(2) }], file = join(b.dir, z.day + ".json");
    if (!r.at) { save(file, { ...z, marks, markPx: r.px }); continue; }
    save(file, { ...z, marks, liquidatedAt: r.at, equity: 0, gross: 0, net: 0, state: { cash: 0, pos: {}, peak: z.state.peak, halt: true, dead: true } });
    console.log(`[${new Date().toISOString()}] vi ${b.name}: THANH LY luc ${new Date(r.at).toISOString()}, von con 0`);
  }
}
/** Khoa tien trinh: hai lan chay chong nhau se ghi de so cua nhau. */
function lock() {
  const f0 = HOME + "/.lock"; mkdirSync(HOME, { recursive: true });
  for (let n = 0; n < 2; n++) {
    try { writeFileSync(f0, String(process.pid), { flag: "wx" }); process.on("exit", () => rmSync(f0, { force: true })); return true; } catch { /* dang co khoa */ }
    let alive = false; try { process.kill(Number(readFileSync(f0, "utf8")), 0); alive = true; } catch { /* tien trinh da chet */ }
    if (alive) return false; rmSync(f0, { force: true });
  }
  return false;
}

async function run() {
  if (!lock()) return console.log("dang co lan chay khac, bo qua");
  const start = Date.now(), d = di(start), day = iso(start), todo = BOOKS.filter((b) => !existsSync(join(b.dir, day + ".json")));
  await checkLiquidation();
  if (!todo.length) return;
  if (start % DAY < CLOCK - 25 * 60e3) return; // chua toi gio
  console.log(`[${new Date().toISOString()}] ${day}: cap nhat du lieu`);
  const u = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "fetch-perp-history.mjs"), "--update"], { encoding: "utf8", timeout: 40 * 60e3 });
  if (u.status !== 0) throw new Error("cap nhat du lieu that bai: " + (u.stderr || u.stdout || u.error).toString().slice(-300));
  const wait = START + d * DAY + CLOCK + 60e3 - Date.now(); if (wait > 0) await sleep(wait);
  if (di(Date.now()) !== d) throw new Error("qua ngay moi trong luc cap nhat, de lan sau");

  const info = await get("/fapi/v1/exchangeInfo"), rules = new Map();
  for (const s of info.symbols) if (s.status === "TRADING" && s.contractType === "PERPETUAL") {
    const F = Object.fromEntries(s.filters.map((x) => [x.filterType, x]));
    rules.set(s.symbol, { step: Math.max(+F.MARKET_LOT_SIZE?.stepSize || 0, +F.LOT_SIZE.stepSize), min: +F.MIN_NOTIONAL?.notional || 5 });
  }
  const rates = new Map(), prevs = new Map(todo.map((b) => [b, lastRun(b)])), froms = [...prevs.values()].filter(Boolean).map((z) => z.filledAt);
  const book = await books();
  const filledAt = Date.now();
  const quote = (s) => { const b = book.get(s), r = rules.get(s); return b && r && b.bid > 0 && b.ask >= b.bid ? { ...b, ...r } : null; };

  const held = new Set([...prevs.values()].flatMap((z) => (z ? Object.keys(z.state.pos) : [])));
  for (const s of held) { rates.set(s, await get(`/fapi/v1/fundingRate?symbol=${s}&startTime=${Math.min(...froms) + 1}&limit=1000`)); await sleep(250); }
  // coin dang giu ma het niem yet: thoat o gia giao dich cuoi that, khong phai gia khop hom truoc
  for (const s of held) if (!quote(s)) { const px = [...(await closes(s, Math.min(...froms)).catch(() => new Map())).values()].at(-1); if (px > 0) for (const z of prevs.values()) if (z?.state.pos[s]) z.state.pos[s].px = px; }
  const raw = load(); let have = 0, live = 0;
  for (const a of raw.A) { if (!rules.has(a.symbol)) continue; live++; if (a.C[d] > 0) have++; const q = quote(a.symbol); if (q && !(a.P[d] > 0)) a.P[d] = (q.bid + q.ask) / 2; }
  if (raw.n !== d || have < live * 0.95) throw new Error(`du lieu thieu (${have}/${live} coin co gia 00:00), khong giao dich`);
  const D = prepare(raw), M = model(D), target = new Map([...M.target].map(([i, w]) => [D.A[i].symbol, w]));
  if (target.size < 10) throw new Error(`chi co ${target.size} coin trong ti trong, nghi loi du lieu`);

  for (const b of todo) {
    const prev = prevs.get(b), st = prev ? prev.state : fresh(), fund = {};
    for (const [s, p] of Object.entries(st.pos)) fund[s] = rates.get(s).filter((x) => x.fundingTime > prev.filledAt && x.fundingTime <= filledAt).reduce((a, x) => a + p.qty * (+x.markPrice || p.px) * +x.fundingRate, 0);
    const want = b.lev ? scale(target, b.lev) : target, r = settle(st, want, quote, fund, FEE, b.stop), { cash, pos, peak, halt, dead, ...rest } = r;
    save(join(b.dir, day + ".json"), { day, filledAt, lateMin: Math.round((filledAt - START - d * DAY - CLOCK) / 60e3), missed: prev ? Math.max(0, d - di(Date.parse(prev.day)) - 1) : 0, ...rest, annVol: M.annVol, target: Object.fromEntries(want), state: { cash, pos, peak, halt, dead } });
    console.log(`[${new Date().toISOString()}] ${day} vi ${b.name}: von ${f(r.equity)} | gross ${f(r.gross)}x net ${f(r.net)}x | ${Object.keys(pos).length} vi the, ${r.trades.length} lenh, phi ${f(r.fees)}, spread ${f(r.spread)}, funding ${f(-r.funding)}${dead ? " | DA CHAY" : halt ? " | DA DUNG: sut giam >= 25%" : ""}${r.skipped.length ? " | bo qua " + r.skipped.length : ""}`);
  }
}

const vn = (t) => { const s = new Date(t + 7 * 3600e3).toISOString(); return `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}`; }; // gio Viet Nam
const sg = (x, d = 2) => (x > 0 ? "+" : "") + f(x, d);

/** live: Map sym -> {bid, ask} luc xem (null neu mat mang: dung gia da luu). */
function report(b, live) {
  const R = runsList(b).map((x) => readRun(b, x));
  if (!R.length) return console.log(`\nVí ${b.name}: chưa có lần chạy nào.`);
  const z = R.at(-1), dead = z.state.dead, rows = [];
  let eqNow = dead ? 0 : z.state.cash, gross = 0, net = 0, at = Date.now(), stale = false;
  for (const [s, p] of Object.entries(z.state.pos)) {
    const q = live?.get(s); let px = q ? (q.bid + q.ask) / 2 : z.markPx?.[s] ?? p.px; if (!q) stale = true;
    eqNow += p.qty * px; gross += Math.abs(p.qty * px); net += p.qty * px;
    rows.push({ s, long: p.qty > 0, val: Math.abs(p.qty * px), pnl: p.qty * (px - p.px), ch: px / p.px - 1 });
  }
  if (stale && !live) at = z.marks?.at(-1)?.t ?? z.filledAt;
  const eq = [CAPITAL, ...R.map((r) => r.equity), eqNow]; let pk = CAPITAL, dd = 0;
  for (const x of eq) { pk = Math.max(pk, x); dd = Math.max(dd, 1 - x / pk); }
  const sum = (k) => R.reduce((a, r) => a + r[k], 0), nL = rows.filter((r) => r.long).length;
  const side = (l) => rows.filter((r) => r.long === l).reduce((a, r) => a + r.pnl, 0);
  const tag = dead ? `  ✖ ĐÃ CHÁY${z.liquidatedAt ? " lúc " + vn(z.liquidatedAt) : ""}` : z.state.halt ? "  ■ ĐÃ DỪNG (sụt ≥ 25%)" : "";

  console.log(`\n━━━ Ví ${b.name} ━━━ xu hướng 28 ngày · từ ${vn(Date.parse(R[0].day)).slice(0, 5)} · ${R.length} lần cân${sum("missed") ? ` · lỡ ${sum("missed")} ngày` : ""}${tag}`);
  console.log(`Vốn bây giờ   ${f(eqNow).padStart(10)}   ${sg((eqNow / CAPITAL - 1) * 100)}% so với ${CAPITAL}   (${vn(at)} giờ VN${live ? "" : ", giá đã lưu"})`);
  if (!dead) console.log(`Từ lần cân ${vn(z.filledAt)}: ${sg(eqNow - z.equity)} USDT (${sg((eqNow / z.equity - 1) * 100)}%)   ·   sụt sâu nhất ${f(dd * 100)}%`);
  console.log(`Chi phí: phí ${f(sum("fees"))} · chênh mua/bán ${f(sum("spread"))} · funding ${sum("funding") > 0 ? "trả " + f(sum("funding")) : "nhận " + f(-sum("funding"))}`);
  if (!rows.length) return;
  console.log(`Đang giữ ${rows.length} vị thế: ${nL} long / ${rows.length - nL} short · tổng ${f(gross / eqNow)}x vốn · ròng ${f(net / eqNow)}x${net < 0 ? " (nghiêng short)" : " (nghiêng long)"}`);
  console.log(`Lãi/lỗ từ lần cân: long ${sg(side(true))} · short ${sg(side(false))}`);
  const line = (r) => `   ${r.s.replace("USDT", "").padEnd(10)}${r.long ? "LONG " : "SHORT"}  giá ${sg(r.ch * 100).padStart(7)}%   ${sg(r.pnl).padStart(9)} USDT`;
  const byP = [...rows].sort((a, c) => c.pnl - a.pnl);
  console.log("  Lãi nhiều nhất:"); byP.slice(0, 5).filter((r) => r.pnl > 0).forEach((r) => console.log(line(r)));
  console.log("  Lỗ nhiều nhất:"); byP.slice(-5).reverse().filter((r) => r.pnl < 0).forEach((r) => console.log(line(r)));
  // ca thi truong cung chay m%: von + net*m = MAINT * gross*(1+m)
  const m = (MAINT * gross - eqNow) / (net - MAINT * gross);
  if (b.lev) {
    console.log(`Ngưỡng cháy: cả thị trường ${m > 0 ? "tăng" : "giảm"} đều khoảng ${f(Math.abs(m) * 100, 1)}% so với giá bây giờ là mất hết.`);
    return console.log("Lưu ý: ví này để xem đòn bẩy cao trông thế nào; lãi lớn vài ngày đầu không chứng minh được gì.");
  }
  // loi nhuan cua khoang (lan chay i-1 -> i) so voi backtest cho cung nhung ngay do
  // chi so khoang ma ca hai dau deu khop dung gio va da co gia 04:00 that tren dia; dung lai khi vi da dung
  const D = prepare(load()), M = new Map(model(D).map((x) => [x.t, x.net])), pr = [], mo = [], btc = D.A.find((a) => a.symbol === "BTCUSDT"); let boqua = 0;
  for (let i = 1; i < R.length; i++) {
    if (R[i - 1].state.halt) break;
    if (R[i - 1].lateMin > 30 || R[i].lateMin > 30 || !(btc.P[di(Date.parse(R[i].day))] > 0)) { boqua++; continue; }
    let m = 1, ok = true; for (let t = Date.parse(R[i - 1].day); t < Date.parse(R[i].day); t += DAY) { if (!M.has(t)) ok = false; m *= 1 + (M.get(t) ?? 0); }
    if (ok) { pr.push(R[i].equity / R[i - 1].equity - 1); mo.push(m - 1); }
  }
  if (pr.length >= 2) console.log(`So với backtest cùng kỳ (${pr.length} khoảng): paper ${sg(pr.reduce((a, x) => a * (1 + x), 1) * 100 - 100)}% · backtest ${sg(mo.reduce((a, x) => a * (1 + x), 1) * 100 - 100)}% · lệch TB ${sg(mean(pr.map((x, i) => x - mo[i])) * 1e4, 1)} bps/khoảng`);
  if (boqua) console.log(`(${boqua} khoảng không đem so với backtest: khớp trễ hoặc chưa đủ giá 04:00 UTC)`);
  if (pr.length >= 30) console.log(`Sharpe ${f((mean(pr) / sd(pr)) * Math.sqrt(365))} · t ${f(mean(pr) / (sd(pr) / Math.sqrt(pr.length)), 1)}`);
  console.log(`Kỳ vọng từ backtest: khoảng +1,5%/tháng, có lúc sụt ~14%. Backtest trượt 2/7 tiêu chí (t 1,95 < 3; Sharpe 0,95 < mức ngẫu nhiên 1,18).`);
  const left = 90 - Math.round((Date.parse(z.day) - Date.parse(R[0].day)) / DAY);
  console.log(left > 0 ? `Chưa kết luận được: còn ${left} ngày tới mốc xem xét đầu tiên.` : "Đã qua 90 ngày: xem xét được, nhưng chưa đủ để dùng tiền thật nếu t < 3.");
}

function selftest() {
  let bad = 0; const ok = (n, c) => { console.log(`${c ? "PASS" : "FAIL"} ${n}`); if (!c) bad++; }, near = (a, b, e = 1e-6) => Math.abs(a - b) < e;
  const Q = (p, sp = 0, o = {}) => ({ bid: p * (1 - sp), ask: p * (1 + sp), step: 0.001, min: 5, ...o });
  let r = settle(fresh(), new Map([["A", 0.5], ["B", -0.5]]), () => Q(100), {}, 0);
  ok("vao lenh khong phi giu nguyen von", near(r.equity, CAPITAL) && near(r.gross, 1) && near(r.net, 0));
  const same = new Map([["A", 0.5], ["B", -0.5]]);
  ok("A +10%, B -10% -> lai 1000", near(settle(r, same, (s) => Q(s === "A" ? 110 : 90), {}, 0).equity0, 11000));
  ok("A -10%, B +10% -> lo 1000", near(settle(r, same, (s) => Q(s === "A" ? 90 : 110), {}, 0).equity0, 9000));
  ok("funding tra lam giam von", near(settle(r, same, () => Q(100), { A: 7, B: -3 }, 0).equity0, CAPITAL - 4));
  const c = settle(fresh(), new Map([["A", 1]]), () => Q(100, 0.001), {}, 0.0005);
  ok("phi + spread tru dung", near(c.equity, CAPITAL - c.fees - c.spread, 1e-6) && near(c.spread, 10, 0.1) && near(c.fees, 5, 0.1));
  ok("duoi lenh toi thieu thi bo", settle(fresh(), new Map([["A", 0.0003]]), () => Q(100), {}).trades.length === 0);
  ok("van dong duoc vi the nho", Object.keys(settle({ ...fresh(), pos: { A: { qty: 0.02, px: 100 } } }, new Map(), () => Q(100), {}).pos).length === 0);
  ok("coin ngung giao dich -> thoat gia cuoi", (() => { const x = settle(r, new Map([["B", -0.5]]), (s) => (s === "A" ? null : Q(100)), {}, 0); return x.forced[0] === "A" && near(x.equity, CAPITAL); })());
  const h = settle({ ...r, peak: 14000 }, same, () => Q(100), {}, 0);
  ok("sut giam 25% -> dong het va dung, lan sau van dung", h.halt && !Object.keys(h.pos).length && !settle(h, same, () => Q(100), {}).trades.length);

  const lv = settle(fresh(), scale(new Map([["A", 0.2], ["B", -0.2]]), 25), () => Q(100), {}, 0, false);
  ok("vi max: gross dung 25x", near(lv.gross, 25, 1e-3) && near(lv.net, 0, 1e-3));
  ok("vi max: lo 30% chua chay thi khong dung", !settle(lv, new Map(), (s) => Q(s === "A" ? 97.6 : 100), {}, 0, false).halt);
  const de = settle(lv, scale(new Map([["A", 1]]), 25), (s) => Q(s === "A" ? 92 : 100), {}, 0, false);
  ok("vi max: A -8% -> thanh ly, von 0, khong song lai", de.dead && de.equity === 0 && settle(de, new Map([["A", 1]]), () => Q(100), {}, 0, false).trades.length === 0);

  const sh = { cash: 20000, pos: { A: { qty: -100, px: 100 } } }, P = (...x) => new Map(x.map((p, i) => [i + 1, p]));
  ok("phat lai: gia vot len roi ve cu van bi bat chay", replay(sh, { A: P(110, 199, 100) }).at === 2);
  ok("phat lai: khong cham nguong thi song, gia cuoi dung", (() => { const x = replay(sh, { A: P(110, 120) }); return x.at === null && near(x.equity, 8000) && x.px.A === 120; })());

  // phat lai 1 nam: ti trong cua backtest qua so paper, gia khop = P, khong spread, cung phi -> phai trung backtest
  const D = prepare(load()), M = model(D, FEE).slice(-365), ix = new Map(D.A.map((a, i) => [a.symbol, i]));
  let s = fresh(), worst = 0, eqM = 1, e0 = null;
  M.forEach((m, k) => {
    const d = di(m.t), fund = {}; for (const [y, p] of Object.entries(s.pos)) fund[y] = p.qty * p.px * D.A[ix.get(y)].F[d - 1];
    const x = settle({ ...s, peak: 0, halt: false }, new Map([...m.w].map(([i, w]) => [D.A[i].symbol, w])), (y) => { const p = D.A[ix.get(y)].P[d]; return p > 0 ? { bid: p, ask: p, step: 1e-9, min: 0 } : null; }, fund, FEE);
    if (k) { const paper = x.equity0 / e0 - 1, mod = M[k - 1].net + M[k - 1].cost; worst = Math.max(worst, Math.abs(paper - mod)); eqM *= 1 + mod; }
    e0 = x.equity; s = x;
  });
  console.log(`phat lai ${M.length} ngay: lech lon nhat ${f(worst * 1e4, 2)} bps/ngay`);
  ok("so paper trung backtest (< 1 bps/ngay)", worst < 1e-4);
  console.log("TU KIEM TRA: " + (bad ? "KHONG DAT" : "DAT")); process.exit(bad ? 1 : 0);
}

if (has("selftest")) selftest();
else if (has("report")) { const live = await books().catch(() => null); for (const b of BOOKS) report(b, live); }
else await run().catch((e) => { console.error(`[${new Date().toISOString()}] LOI: ${e.message}`); process.exit(1); });
