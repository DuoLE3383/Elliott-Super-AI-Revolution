// scripts/live-tsmom.mjs - chay THAT chien luoc xu huong 28 ngay (tsmom) tren Binance USDT-M.
//
// MAC DINH KHONG DAT LENH. Cong tac: ~/elliott-research/live-tsmom/config.json -> "enabled": true va "capitalUsdt" > 0.
// Chi nguoi dung bat cong tac; script khong tu bat.
//
// Moi ngay, sau khi paper-tsmom.mjs da can xong vi paper (04:01 UTC):
//   1. lay ti trong muc tieu hom nay cua vi paper 1x (cung ma backtest). leverage > 1: phong len TONG vi the = leverage lan von
//      (giong vi paper "max 25x"); leverage = 1: giu nguyen (<= 1x).
//   2. doi soat vi the that voi so cua script. Vi the bi san thu nho/ve 0 (thanh ly, ADL) -> chap nhan, bao dong, chay tiep.
//      Vi the la xuat hien hoac lon hon so (lenh tay, bot khac) -> KHONG dat lenh, dung han.
//      Mac dinh (requireCleanAccount) tu choi chay neu tai khoan co vi the/lenh cho cua thu khac: hay dung TAI KHOAN CON rieng.
//   3. giam/dong truoc (reduceOnly), doc lai so du, roi moi mo. Coin moi: ky quy ISOLATED + don bay theo bac cua san
//      (bac cao nhat cho phep dung khoan vi the do, toi da = leverage). Tong ky quy <= von dung, nen lo toi da ~ von giao.
//   4. lenh khong ro ket qua (mat mang, NEW) -> tra lai theo clientOrderId. Doc lai vi the; lech -> dung han.
// Dung/dong het: vi paper 1x da dung -> dong het + dung han. Von chien luoc < 10% von giao -> dong het + dung han.
// 25x khong co cat lo trong ngay: tung coin co the bi san thanh ly rieng khi gia di nguoc ~3-4%. Thu tren lich su: 55% chay trong 7 ngay.
//
//   node scripts/live-tsmom.mjs                 chay (cron goi sau paper-tsmom); cong tac TAT -> chi in ke hoach, khong goi API co khoa
//   node scripts/live-tsmom.mjs --check         doc tai khoan (chi GET) va in ke hoach. KHONG BAO GIO dat lenh, khong ghi so
//   node scripts/live-tsmom.mjs --close-all     dong het vi the cua chien luoc (bo qua cong tac va trang thai dung), roi dung han
//   node scripts/live-tsmom.mjs --selftest      kiem tra cac ham thuan
import { spawnSync } from "child_process";
import { createHmac } from "crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const has = (k) => process.argv.includes("--" + k);
const HOME = homedir() + "/elliott-research/live-tsmom", PAPER = homedir() + "/elliott-research/paper-tsmom/runs";
const CFG = HOME + "/config.json", STATE = HOME + "/state.json";
const DEFAULT = { enabled: false, capitalUsdt: 0, leverage: 25, marginType: "ISOLATED", requireCleanAccount: true, note: "enabled=true va capitalUsdt>0 moi dat lenh that. leverage 25 = tong vi the 25 lan von giao; 1 = <= 1x." };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const log = (...a) => console.log(`[${now()}]`, ...a);
const save = (file, v) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file + ".tmp", JSON.stringify(v, null, 1)); renameSync(file + ".tmp", file); };
const read = (file, dflt) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : dflt);
const dec = (step) => Math.max(0, Math.round(-Math.log10(step)));
const fmt = (q, step) => Math.abs(q).toFixed(dec(step));
const rnd = (q, step) => +q.toFixed(dec(step));

/** Ham thuan: so vi the san voi so script. Thu nho cung chieu / ve 0 = san thanh ly/ADL (chap nhan); con lai = lech. */
export function reconcile(expected, actual, rules) {
  const exp = { ...expected }, shrunk = [], conflicts = [];
  for (const s of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    const e = expected[s] ?? 0, a = actual[s] ?? 0, step = rules.get(s)?.step ?? 1e-8;
    if (Math.abs(a - e) < step / 2) continue;
    if (e !== 0 && (a === 0 || (Math.sign(a) === Math.sign(e) && Math.abs(a) < Math.abs(e)))) { shrunk.push({ s, expected: e, actual: a }); if (a) exp[s] = a; else delete exp[s]; }
    else conflicts.push({ s, expected: e, actual: a });
  }
  return { expected: exp, shrunk, conflicts };
}
/** Don bay cao nhat san cho phep voi khoan vi the `n` USDT (bac dau tien co tran >= n), toi da `lev`. null = vuot moi bac. */
export function levFor(r, n, lev) { const b = (r?.brackets ?? [{ cap: Infinity, lev }]).find((x) => x.cap >= n); return b ? Math.max(1, Math.min(lev, b.lev)) : null; }

/**
 * Ham thuan: ke hoach lenh. weights Map sym->ti trong theo von, base: von dung, marks Map sym->gia,
 * rules Map sym->{step,min,maxQty,brackets:[{cap,lev}] tang dan}, expected {sym:qty} (da doi soat), lev: don bay mong muon.
 */
export function plan({ weights, base, marks, rules, expected, lev }) {
  const skipped = [], red = [], opn = [], W = new Map(), L = new Map();
  for (const [s, w] of weights) {
    const r = rules.get(s); if (!r || !(marks.get(s) > 0)) { skipped.push({ s, why: "khong giao dich duoc" }); continue; }
    let n = Math.abs(w) * base, l = levFor(r, n, lev);
    if (l === null) { const last = r.brackets.at(-1); n = last.cap * 0.95; l = Math.min(lev, last.lev); skipped.push({ s, why: "cat theo tran vi the cua san" }); }
    W.set(s, Math.sign(w) * n); L.set(s, l);
  }
  const need = [...W].reduce((a, [s, n]) => a + Math.abs(n) / L.get(s), 0), k = need > base && need > 0 ? base / need : 1;
  let margin = 0, openMargin = 0;
  for (const s of new Set([...W.keys(), ...Object.keys(expected)])) {
    const r = rules.get(s), px = marks.get(s), cur = expected[s] ?? 0;
    if (!r || !(px > 0)) { if (cur && !skipped.some((x) => x.s === s)) skipped.push({ s, why: "khong con giao dich / khong co gia" }); continue; }
    const l = L.get(s) ?? lev, lots = ((W.get(s) ?? 0) * k) / px / r.step, goal = rnd(Math.trunc(lots + Math.sign(lots) * 1e-9) * r.step, r.step);
    margin += (Math.abs(goal) * px) / l;
    const diff = goal - cur; if (Math.abs(diff) < r.step / 2) continue;
    const side = diff > 0 ? "BUY" : "SELL", open = (q) => { if (q * px < r.min) return skipped.push({ s, why: "duoi lenh toi thieu" }); opn.push({ s, side, qty: rnd(q, r.step), reduceOnly: false, lev: l }); openMargin += (q * px) / l; };
    if (cur !== 0 && (goal === 0 || Math.sign(goal) !== Math.sign(cur))) { red.push({ s, side, qty: Math.abs(cur), reduceOnly: true, lev: l }); if (goal !== 0) open(Math.abs(goal)); }
    else if (Math.abs(goal) < Math.abs(cur)) red.push({ s, side, qty: rnd(Math.abs(diff), r.step), reduceOnly: true, lev: l });
    else if (goal !== 0 && Math.abs(diff) * px < r.min) skipped.push({ s, why: "duoi lenh toi thieu" });
    else open(Math.abs(diff));
  }
  return { orders: [...red, ...opn], skipped, margin, openMargin, k };
}
/** Ham thuan: chia lenh thanh cac phan bang nhau <= maxQty, deu la boi cua step. */
export function chunks(qty, r) {
  const lots = Math.round(qty / r.step), maxLots = Math.max(1, Math.floor((r.maxQty || Infinity) / r.step + 1e-9)), n = Math.max(1, Math.ceil(lots / maxLots));
  const base = Math.floor(lots / n), extra = lots - base * n;
  return Array.from({ length: n }, (_, i) => rnd((base + (i < extra ? 1 : 0)) * r.step, r.step));
}
/** Ham thuan: --close-all chi dong phan cua chien luoc: min(|san|, |so|) cung chieu. */
export function closeBook(expected, actual) {
  const out = {};
  for (const [s, e] of Object.entries(expected)) { const a = actual[s] ?? 0; if (a && Math.sign(a) === Math.sign(e)) out[s] = Math.sign(e) * Math.min(Math.abs(a), Math.abs(e)); }
  return out;
}

// ---------- ket noi san ----------
function env() {
  const e = {}; const p = join(ROOT, ".env");
  if (existsSync(p)) for (const l of readFileSync(p, "utf8").split("\n")) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\r\n]*)"?/); if (m) e[m[1]] = m[2].trim(); }
  return { ...e, ...process.env };
}
const E = env(), HOST = /^https?:\/\//.test(E.BINANCE_TRADE_HOST ?? "") ? E.BINANCE_TRADE_HOST.replace(/\/+$/, "") : "https://fapi.binance.com";
function keys() { // giong app: file luu tu panel truoc, roi .env. KHONG BAO GIO in ra.
  const ok = (x) => /^[A-Za-z0-9]{32,80}$/.test(x ?? "");
  try { const st = JSON.parse(readFileSync(join(E.DATA_DIR || join(ROOT, "db"), "binance-keys.json"), "utf8")); if (ok(st.apiKey) && ok(st.apiSecret)) return { key: st.apiKey, secret: st.apiSecret }; } catch { /* khong co file */ }
  return ok(E.BINANCE_API_KEY) && ok(E.BINANCE_API_SECRET) ? { key: E.BINANCE_API_KEY.trim(), secret: E.BINANCE_API_SECRET.trim() } : null;
}
async function pub(path) {
  for (let n = 0; ; n++) {
    try { const r = await fetch(HOST + path, { signal: AbortSignal.timeout(20000) }); if (r.ok) return await r.json(); if (n >= 4) throw new Error(`HTTP ${r.status} ${path.split("?")[0]}`); }
    catch (e) { if (n >= 4) throw e; }
    await sleep(2000 * (n + 1));
  }
}
const FINAL = new Set(["FILLED", "CANCELED", "EXPIRED", "EXPIRED_IN_MATCH", "REJECTED"]);
let offset = null, ORDERS_OK = false; // ORDERS_OK: chi bat trong luc thuc thi lenh that; moi POST/DELETE co khoa deu kiem tra
async function signed(method, path, params = {}) {
  if (method !== "GET" && (!ORDERS_OK || has("check"))) throw new Error(`chan ${method} ${path}: khong o che do dat lenh`);
  // Khoa chung voi app (src/lib/live-orders-guard.ts): moi POST/DELETE bi chan neu env LIVE_ORDERS khac "1",
  // ke ca --close-all. Cron khong nap .env, nen muon dat lenh that phai them LIVE_ORDERS=1 vao dong cron.
  if (method !== "GET" && process.env.LIVE_ORDERS !== "1") throw new Error(`chan ${method} ${path}: khoa LIVE_ORDERS dang tat (dat LIVE_ORDERS=1 de cho phep lenh that)`);
  const k = keys(); if (!k) throw new Error("chua cau hinh khoa API Binance");
  if (offset === null) { const t0 = Date.now(), t = (await pub("/fapi/v1/time")).serverTime; offset = t - Math.round((t0 + Date.now()) / 2); }
  const usp = new URLSearchParams({ ...params, timestamp: String(Date.now() + offset), recvWindow: "10000" });
  usp.set("signature", createHmac("sha256", k.secret).update(usp.toString()).digest("hex"));
  const r = await fetch(`${HOST}${path}?${usp}`, { method, headers: { "X-MBX-APIKEY": k.key }, signal: AbortSignal.timeout(15000) });
  const body = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, body };
}
async function must(method, path, params) { const r = await signed(method, path, params); if (!r.ok) throw new Error(`${method} ${path}: ${r.body?.msg ?? "HTTP " + r.status}`); return r.body; }

async function market() {
  const info = await pub("/fapi/v1/exchangeInfo"), rules = new Map();
  for (const s of info.symbols) if (s.status === "TRADING" && s.contractType === "PERPETUAL" && s.quoteAsset === "USDT") {
    const F = Object.fromEntries(s.filters.map((x) => [x.filterType, x]));
    rules.set(s.symbol, { step: Math.max(+F.MARKET_LOT_SIZE?.stepSize || 0, +F.LOT_SIZE.stepSize), min: +F.MIN_NOTIONAL?.notional || 5, maxQty: +F.MARKET_LOT_SIZE?.maxQty || Infinity });
  }
  const marks = new Map((await pub("/fapi/v1/premiumIndex")).map((x) => [x.symbol, +x.markPrice]));
  return { rules, marks };
}
async function account() {
  const dual = await must("GET", "/fapi/v1/positionSide/dual"), acc = await must("GET", "/fapi/v2/account");
  const pos = {}, upnl = {}, mtype = {}, lev = {};
  for (const p of await must("GET", "/fapi/v2/positionRisk")) { mtype[p.symbol] = p.marginType; lev[p.symbol] = +p.leverage; const q = +p.positionAmt; if (q) { pos[p.symbol] = q; upnl[p.symbol] = +p.unRealizedProfit; } }
  const open = (await must("GET", "/fapi/v1/openOrders")).map((o) => o.symbol);
  return { hedge: !!dual.dualSidePosition, wallet: +acc.totalWalletBalance, available: +acc.availableBalance, pos, upnl, mtype, lev, open };
}
async function loadBrackets(rules) {
  for (const b of await must("GET", "/fapi/v1/leverageBracket")) { const r = rules.get(b.symbol); if (r) r.brackets = b.brackets.map((x) => ({ cap: +x.notionalCap, lev: +x.initialLeverage })).sort((a, c) => a.cap - c.cap); }
}
/** Thu nhap moi (lai/lo da chot, phi, funding, thanh ly) tu con tro truoc; trung mili-giay khu bang tranId. */
async function incomeSince(cursor, startMs, syms) {
  let sum = 0, other = 0; const next = {};
  for (const type of ["REALIZED_PNL", "COMMISSION", "FUNDING_FEE", "INSURANCE_CLEAR"]) {
    const c = cursor[type] ?? { t: startMs, ids: [] }; let from = c.t, maxT = c.t, idsAt = new Set(c.ids); const seen = new Set(c.ids);
    for (let page = 0; page < 200; page++) {
      const rows = await must("GET", "/fapi/v1/income", { incomeType: type, startTime: String(from), limit: "1000" });
      for (const r of rows) {
        const id = `${r.tranId}:${r.incomeType}`; if (seen.has(id)) continue; seen.add(id);
        if (syms.has(r.symbol)) { if (r.asset === "USDT") sum += +r.income; else other++; }
        if (r.time > maxT) { maxT = r.time; idsAt = new Set(); } if (r.time === maxT) idsAt.add(id);
      }
      if (rows.length < 1000) break;
      if (rows[0].time === rows.at(-1).time) { log(`CANH BAO: >1000 dong income cung mili-giay (${type}), co the thieu`); break; }
      from = rows.at(-1).time;
    }
    next[type] = { t: maxT, ids: [...idsAt] };
  }
  return { sum, cursor: next, other };
}

/** Khoa he dieu hanh: chay lai chinh minh duoi `flock -n` (giu khoa toi khi tien trinh thoat). */
function underLock() {
  if (process.env.TSMOM_LOCKED === "1") return true;
  mkdirSync(HOME, { recursive: true });
  const r = spawnSync("flock", ["-n", "-E", "75", HOME + "/.flock", process.execPath, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, TSMOM_LOCKED: "1" } });
  if (r.status === 75) log("dang co lan chay khac, bo qua");
  else if (r.error) { console.error(`[${now()}] LOI: khong chay duoc flock: ${r.error.message}`); process.exit(1); }
  process.exit(r.status === 75 ? 0 : r.status ?? 1);
}

async function run() {
  if (!existsSync(CFG)) save(CFG, DEFAULT);
  const cfg = { ...DEFAULT, ...read(CFG, {}) }, check = has("check"), closeAll = has("close-all");
  const live = !check && !closeAll && cfg.enabled === true && cfg.capitalUsdt > 0, act = !check && (live || closeAll);
  if (check && closeAll) throw new Error("--check va --close-all khong dung chung"); // act: duoc dat lenh
  const st = { startedAt: null, expected: {}, symbols: [], days: [], realized: 0, cursor: {}, seq: 0, ...read(STATE, {}) };
  const halt = (why) => { if (!act) return log("(se dung han neu chay that):", why); st.halt = { at: now(), why }; save(STATE, st); log("DUNG HAN:", why, "| xem xong thi xoa muc 'halt' trong", STATE); };
  if (st.halt && !closeAll) { if (!check) return log(`dang dung han tu ${st.halt.at}: ${st.halt.why}`); log(`(dang dung han: ${st.halt.why})`); }
  const day = now().slice(0, 10), lev = Math.max(1, Math.min(125, Math.round(cfg.leverage)));

  let weights = new Map(), endWhy = null;
  if (closeAll) endWhy = "da dong het bang --close-all";
  else {
    if (!check && (st.days.includes(day) || (!live && st.planned === day))) return; // hom nay xong roi
    let paperFile = join(PAPER, day + ".json");
    if (check && !existsSync(paperFile) && existsSync(PAPER)) { const xs = readdirSync(PAPER).filter((x) => /^\d{4}-\d\d-\d\d\.json$/.test(x)).sort(); if (xs.length) paperFile = join(PAPER, xs.at(-1)); }
    if (!existsSync(paperFile)) return; // vi paper chua can hom nay
    const paper = read(paperFile);
    if (paper.state.halt || paper.state.dead) endWhy = "vi paper 1x da dung (sut 25%): dong het";
    else if (paper.lateMin > 600) { if (live) st.days.push(day); else if (!check) st.planned = day; if (!check) save(STATE, st); return log(`bo qua hom nay: tin hieu tre ${paper.lateMin} phut, giu nguyen vi the`); }
    else { const raw = new Map(Object.entries(paper.target)), g = [...raw.values()].reduce((a, x) => a + Math.abs(x), 0); weights = lev > 1 && g > 0 ? new Map([...raw].map(([s, w]) => [s, (w * lev) / g])) : raw; }
  }
  const { rules, marks } = await market();

  if (!act && !check) { // cong tac TAT: chi ke hoach tu so, khong goi API co khoa
    const P = plan({ weights, base: cfg.capitalUsdt, marks, rules, expected: st.expected, lev });
    log(`${day} | CHI KE HOACH (cong tac TAT) | von giao ${cfg.capitalUsdt} | ${lev}x | ${P.orders.length} lenh | ky quy can ${P.margin.toFixed(2)}`);
    st.planned = day; save(STATE, st); return;
  }
  if (!keys()) throw new Error("chua cau hinh khoa API Binance");
  const acc = await account();
  if (acc.hedge) return halt("tai khoan dang o che do hedge (2 chieu); script can one-way");
  await loadBrackets(rules);
  // lenh lan truoc chua ro ket qua: tra theo clientOrderId, ap phan da khop vao so truoc khi doi soat
  for (const pd of [...(st.pending ?? [])]) {
    const g = await signed("GET", "/fapi/v1/order", { symbol: pd.s, origClientOrderId: pd.cid }).catch(() => null);
    const fin = g?.ok && FINAL.has(g.body.status), gone = g?.body?.code === -2013 && Date.now() - Date.parse(pd.at) > 60e3;
    if (!fin && !gone) { if (act) return halt(`lenh ${pd.cid} (${pd.s}) van chua ro ket qua`); log(`  lenh ${pd.cid} chua ro ket qua`); continue; }
    const q = fin ? (+g.body.executedQty || 0) - (pd.known ?? 0) : 0;
    if (q) { st.expected[pd.s] = rnd((st.expected[pd.s] ?? 0) + (pd.side === "BUY" ? q : -q), rules.get(pd.s)?.step ?? 1e-8); if (!st.expected[pd.s]) delete st.expected[pd.s]; if (!st.symbols.includes(pd.s)) st.symbols.push(pd.s); }
    log(`  lenh cu ${pd.cid} ${pd.s}: ${fin ? "khop them " + q : "khong ton tai"}`);
    if (act) { st.pending = st.pending.filter((x) => x.cid !== pd.cid); save(STATE, st); }
  }
  const mine = new Set([...weights.keys(), ...Object.keys(st.expected), ...st.symbols]);
  const actual = Object.fromEntries([...mine].filter((s) => acc.pos[s]).map((s) => [s, acc.pos[s]]));
  const R = reconcile(st.expected, actual, rules);
  const foreign = [...Object.keys(acc.pos).filter((s) => !(s in R.expected) && !R.conflicts.some((c) => c.s === s)), ...acc.open];
  log(`${day} | ${closeAll ? "DONG HET" : live ? "THAT" : "KIEM TRA (khong dat lenh)"} | von giao ${cfg.capitalUsdt} | ${lev}x | vi ${acc.wallet.toFixed(2)} kha dung ${acc.available.toFixed(2)} | vi the dang mo ${Object.keys(acc.pos).length}, lenh cho ${acc.open.length}`);
  for (const x of R.shrunk) log(`  BAO DONG ${x.s}: san thu nho ${x.expected} -> ${x.actual} (thanh ly/ADL?); chap nhan so cua san`);
  for (const c of R.conflicts) log(`  LECH ${c.s}: script ghi nhan ${c.expected}, san co ${c.actual}`);

  let expected = R.expected;
  if (closeAll || endWhy) expected = closeBook(R.expected, actual); // dong khan cap: chi phan cua chien luoc, khong can tai khoan sach
  else {
    if (R.conflicts.length) return halt(`${R.conflicts.length} coin lech giua san va so (vd ${R.conflicts[0].s}): lenh tay hoac bot khac dung chung tai khoan`);
    if (cfg.requireCleanAccount && foreign.length) return (Object.keys(R.expected).length ? halt : log)(`tu choi chay: tai khoan co vi the/lenh cho khong thuoc chien luoc (${[...new Set(foreign)].slice(0, 8).join(", ")}). Dung tai khoan con rieng, hoac dat requireCleanAccount=false.`);
  }
  // von chien luoc = von giao + lai/lo da chot + lai/lo dang mo
  let inc = { sum: 0, cursor: st.cursor };
  if (st.startedAt) inc = await incomeSince(st.cursor, Date.parse(st.startedAt), new Set(st.symbols));
  const equity = cfg.capitalUsdt + st.realized + inc.sum + Object.keys(expected).reduce((a, s) => a + (acc.upnl[s] ?? 0), 0);
  const base = Math.max(0, Math.min(cfg.capitalUsdt, equity, acc.wallet * 0.95));
  if (!closeAll && !endWhy && cfg.capitalUsdt > 0 && equity < cfg.capitalUsdt * 0.1) { endWhy = `von chien luoc ${equity.toFixed(2)} < 10% von giao: dong het`; weights = new Map(); expected = closeBook(R.expected, actual); }
  if (inc.other) { if (act && !closeAll && !endWhy) return halt(`${inc.other} dong income khong phai USDT (phi tra bang BNB?): von uoc tinh sai; tat tra phi bang BNB roi xoa halt`); log(`CANH BAO: ${inc.other} dong income khong phai USDT khong duoc tinh`); }
  if (endWhy) weights = new Map();
  const P = plan({ weights, base, marks, rules, expected, lev });
  log(`  von uoc tinh ${equity.toFixed(2)} | dung ${base.toFixed(2)} | ky quy sau can ${P.margin.toFixed(2)}${P.k < 1 ? ` (thu nho x${P.k.toFixed(2)})` : ""} | ky quy mo moi ${P.openMargin.toFixed(2)}${endWhy ? " | " + endWhy : ""}`);
  for (const o of P.orders) log(`  ${o.side.padEnd(4)} ${o.s.padEnd(14)} ${fmt(o.qty, rules.get(o.s).step).padStart(14)} (~${(o.qty * marks.get(o.s)).toFixed(2)} USDT)${o.reduceOnly ? " reduceOnly" : ` ${o.lev}x`}`);
  if (P.skipped.length) log(`  bo qua ${P.skipped.length}: ${P.skipped.map((x) => `${x.s} (${x.why})`).join(", ")}`);
  if (!act) return;

  // ---------- dat lenh that ----------
  st.expected = { ...R.expected }; st.realized += inc.sum; st.cursor = inc.cursor; // chap nhan phan san da thu nho
  st.seq++; save(STATE, st);
  const ymd = day.replace(/-/g, ""), done = [];
  async function exec(o, i) {
    const r = rules.get(o.s);
    for (const [c, q] of chunks(o.qty, r).entries()) {
      const cid = `ts${ymd}r${st.seq}o${i}c${c}`, params = { symbol: o.s, side: o.side, type: "MARKET", quantity: fmt(q, r.step), newOrderRespType: "RESULT", newClientOrderId: cid };
      if (o.reduceOnly) params.reduceOnly = "true";
      let res = null, err = null;
      try { res = await signed("POST", "/fapi/v1/order", params); } catch (e) { err = e.message; }
      let b = res?.ok ? res.body : null;
      const unknownSend = !res || res.status === 408 || res.status >= 500 || [-1001, -1006, -1007].includes(res.body?.code);
      if (res && !res.ok && !unknownSend) return `lenh ${o.side} ${o.s} bi tu choi: ${res.body?.msg ?? res.status}`;
      if (!b || !FINAL.has(b.status)) { // ket qua chua ro: tra lai theo clientOrderId
        let miss = 0, last = b;
        for (let n = 0; n < 12; n++) {
          await sleep(1000);
          const g = await signed("GET", "/fapi/v1/order", { symbol: o.s, origClientOrderId: cid }).catch(() => null);
          if (g?.body?.code === -2013) { if (!last && ++miss >= 5) { b = { executedQty: "0", status: "NOT_FOUND" }; break; } continue; }
          if (g?.ok) { last = g.body; if (FINAL.has(g.body.status)) { b = g.body; break; } }
        }
        if (!b || !(FINAL.has(b.status) || b.status === "NOT_FOUND")) {
          const known = +(last?.executedQty ?? 0) || 0;
          if (known) { st.expected[o.s] = rnd((st.expected[o.s] ?? 0) + (o.side === "BUY" ? known : -known), r.step); if (!st.expected[o.s]) delete st.expected[o.s]; if (!st.symbols.includes(o.s)) st.symbols.push(o.s); }
          (st.pending ??= []).push({ cid, s: o.s, side: o.side, known, at: now() }); save(STATE, st);
          return `lenh ${o.s} (${cid}) khong ro ket qua${err ? ": " + err : ""}; lan chay sau se tra lai`;
        }
      }
      const filled = +b.executedQty || 0;
      if (filled) {
        st.expected[o.s] = rnd((st.expected[o.s] ?? 0) + (o.side === "BUY" ? filled : -filled), r.step);
        if (!st.expected[o.s]) delete st.expected[o.s];
        if (!st.symbols.includes(o.s)) st.symbols.push(o.s);
        save(STATE, st);
        done.push({ s: o.s, side: o.side, qty: filled, px: +b.avgPrice, reduceOnly: o.reduceOnly, cid });
      }
      if (filled < q - r.step / 2) return `lenh ${o.s} chi khop ${filled}/${q} (${b.status})${err ? ": " + err : ""}`;
      await sleep(150);
    }
    return null;
  }
  ORDERS_OK = true;
  let fail = null; const reds = P.orders.filter((o) => o.reduceOnly), opns = P.orders.filter((o) => !o.reduceOnly), fails = [];
  for (const [i, o] of reds.entries()) { const e = await exec(o, i); if (e) fails.push(e); } // giam/dong: lam het, gom loi
  if (fails.length) fail = fails.join(" | ");
  if (!fail && opns.length) {
    const a2 = await account(), needM = P.openMargin * 1.03 + opns.reduce((a, o) => a + o.qty * marks.get(o.s) * 0.0006, 0);
    if (base <= 0) fail = "von dung bang 0, khong mo vi the";
    else if (a2.available < needM) fail = `kha dung ${a2.available.toFixed(2)} < ky quy can cho lenh mo ${needM.toFixed(2)}; chi moi giam vi the`;
    else {
      st.startedAt ??= now(); save(STATE, st);
      for (const [j, o] of opns.entries()) {
        const held = !!a2.pos[o.s];
        if (cfg.marginType === "ISOLATED") {
          if (!held && a2.mtype[o.s] !== "isolated") { const m = await signed("POST", "/fapi/v1/marginType", { symbol: o.s, marginType: "ISOLATED" }); if (!m.ok && m.body?.code !== -4046) { log(`  bo qua ${o.s}: khong doi duoc sang ISOLATED (${m.body?.msg})`); continue; } }
          if (held && a2.mtype[o.s] !== "isolated") { log(`  bo qua ${o.s}: vi the dang o CROSS, khong them vao`); continue; }
        }
        if (a2.lev[o.s] !== o.lev) {
          const l = await signed("POST", "/fapi/v1/leverage", { symbol: o.s, leverage: String(o.lev) });
          if (!l.ok) { log(`  bo qua ${o.s}: khong dat duoc don bay ${o.lev}x (dang ${a2.lev[o.s]}x): ${l.body?.msg}`); continue; }
        }
        if ((fail = await exec(o, reds.length + j))) break;
      }
    }
  }
  ORDERS_OK = false;
  // ---------- doi soat sau khi dat ----------
  await sleep(1500);
  const after = await account();
  const tol = (s) => (rules.get(s)?.step ?? 1e-8) / 2;
  const bad = closeAll
    ? Object.entries(expected).filter(([s, c]) => { const a = after.pos[s] ?? 0; return a && Math.sign(a) === Math.sign(c) && Math.abs(a) > Math.abs(actual[s] ?? 0) - Math.abs(c) + tol(s); }).map(([s]) => s) // phan cua chien luoc chua dong het
    : [...new Set([...Object.keys(st.expected), ...P.orders.map((o) => o.s)])].filter((s) => Math.abs((after.pos[s] ?? 0) - (st.expected[s] ?? 0)) >= tol(s));
  save(join(HOME, "runs", `${day}${closeAll ? "-close" : ""}-r${st.seq}.json`), { day, at: now(), lev, capital: cfg.capitalUsdt, equity, base, margin: P.margin, orders: done, skipped: P.skipped, shrunk: R.shrunk, wallet: after.wallet, fail, endWhy });
  if (!closeAll && !fail) st.days.push(day);
  save(STATE, st);
  if (fail) return halt(fail);
  if (bad.length) return halt(`sau khi dat lenh, ${bad.length} coin lech voi san: ${bad.join(", ")}`);
  if (endWhy) return halt(endWhy);
  log(`xong: ${done.length} lenh, ${Object.keys(st.expected).length} vi the, vi ${after.wallet.toFixed(2)}`);
}

function selftest() {
  let bad = 0; const ok = (n, c) => { console.log(`${c ? "PASS" : "FAIL"} ${n}`); if (!c) bad++; };
  const br = (l) => [{ cap: 5000, lev: 50 }, { cap: 50000, lev: l }, { cap: 200000, lev: 5 }];
  const rules = new Map([["A", { step: 0.001, min: 5, maxQty: 1000, brackets: br(25) }], ["B", { step: 1, min: 5, maxQty: 1e6, brackets: br(25) }], ["C", { step: 0.1, min: 5, maxQty: 1e6, brackets: br(10) }]]);
  const marks = new Map([["A", 100], ["B", 2], ["C", 10]]);
  let P = plan({ weights: new Map([["A", 0.5], ["B", -0.5]]), base: 1000, marks, rules, expected: {}, lev: 1 });
  ok("mo moi: A mua 5, B ban 250", P.orders.length === 2 && P.orders.find((o) => o.s === "A").qty === 5 && P.orders.find((o) => o.s === "B").side === "SELL" && P.orders.find((o) => o.s === "B").qty === 250);
  P = plan({ weights: new Map([["A", -0.5]]), base: 1000, marks, rules, expected: { A: 5 }, lev: 1 });
  ok("dao chieu: dong reduceOnly truoc roi mo", P.orders.length === 2 && P.orders[0].reduceOnly && P.orders[0].qty === 5 && !P.orders[1].reduceOnly && P.orders[1].side === "SELL");
  P = plan({ weights: new Map(), base: 0, marks, rules, expected: { A: 5, B: -100 }, lev: 25 });
  ok("dong het (ke ca von 0): toan reduceOnly", P.orders.length === 2 && P.orders.every((o) => o.reduceOnly));
  P = plan({ weights: new Map([["A", 0.501]]), base: 1000, marks, rules, expected: { A: 5 }, lev: 1 });
  ok("chenh nho duoi lenh toi thieu -> bo qua", P.orders.length === 0 && P.skipped.length === 1);
  P = plan({ weights: new Map([["A", 12.5], ["B", -12.5]]), base: 1000, marks, rules, expected: {}, lev: 25 });
  ok("25x: tong vi the ~25 lan von, ky quy ~ von", Math.abs(P.orders.reduce((a, o) => a + o.qty * marks.get(o.s), 0) - 25000) < 5 && Math.abs(P.margin - 1000) < 1);
  P = plan({ weights: new Map([["A", 12.5], ["C", -12.5]]), base: 1000, marks, rules, expected: {}, lev: 25 });
  ok("bac cua C chi 10x -> thu nho, ky quy <= von", P.margin <= 1000 + 1e-6 && P.k < 1 && P.orders.find((o) => o.s === "C").lev === 10);
  P = plan({ weights: new Map([["A", 100]]), base: 1000, marks, rules, expected: {}, lev: 25 });
  ok("100k vuot bac 50k@25x -> chi 5x, ky quy <= von", P.orders[0].lev === 5 && P.margin <= 1000 + 1e-6);
  P = plan({ weights: new Map([["A", 0.5]]), base: 1000, marks, rules, expected: { D: 3 }, lev: 1 });
  ok("coin het giao dich -> bao bo qua", P.skipped.some((x) => x.s === "D") && P.orders.length === 1);
  let R = reconcile({ A: 5, B: -100 }, { A: 5 }, rules);
  ok("B ve 0 tren san = thanh ly: chap nhan, khong lech", R.conflicts.length === 0 && R.shrunk.length === 1 && !("B" in R.expected));
  R = reconcile({ A: 5 }, { A: 7, C: 1 }, rules);
  ok("lon hon so / coin la -> lech", R.conflicts.length === 2);
  R = reconcile({ A: 5 }, { A: -5 }, rules);
  ok("doi chieu -> lech", R.conflicts.length === 1);
  const ch = chunks(2500.5, { step: 0.1, maxQty: 1000 });
  ok("chia lenh: 3 phan bang nhau, tong dung", ch.length === 3 && Math.abs(ch.reduce((a, x) => a + x, 0) - 2500.5) < 1e-9 && ch.every((x) => x <= 1000));
  const ch2 = chunks(2000.9, { step: 0.1, maxQty: 1000 });
  ok("chia lenh: khong phan nao vuot maxQty", ch2.every((x) => x <= 1000) && Math.abs(ch2.reduce((a, x) => a + x, 0) - 2000.9) < 1e-9);
  ok("chia lenh: step 0.001 khong sai so", chunks(0.3, { step: 0.001, maxQty: 0.1 }).join() === "0.1,0.1,0.1");
  ok("dong het chi phan cua chien luoc", JSON.stringify(closeBook({ A: 5, B: -100, C: 2 }, { A: 8, B: -40, C: -1 })) === JSON.stringify({ A: 5, B: -40 }));
  console.log("TU KIEM TRA: " + (bad ? "KHONG DAT" : "DAT")); process.exit(bad ? 1 : 0);
}

if (has("selftest")) selftest();
else if (underLock()) await run().catch((e) => { console.error(`[${now()}] LOI: ${e.message}`); process.exit(1); });
