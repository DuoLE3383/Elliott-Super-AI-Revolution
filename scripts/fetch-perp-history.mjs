// scripts/fetch-perp-history.mjs - tai nen 4h + funding cua MOI perp USDT (ca coin khong con giao dich neu san con tra) ve dia.
// Chi goi endpoint cong khai. Tu giam toc theo x-mbx-used-weight-1m vi app dang chay dung chung han muc IP. Chay lai = tai tiep.
// Chay: node scripts/fetch-perp-history.mjs [--out ~/elliott-research/data] [--from 2023-01-01] [--update]
//   --update: chi tai phan moi cho coin dang giao dich (chay hang ngay, ~10 phut)
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { homedir } from "os";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const OUT = arg("out", homedir() + "/elliott-research/data"), FROM = Date.parse(arg("from", "2023-01-01") + "T00:00:00Z");
const BASE = "https://fapi.binance.com", SOFT_WEIGHT = 1100; // tran san la 2400/phut
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const d of ["4h", "funding"]) mkdirSync(`${OUT}/${d}`, { recursive: true });

async function get(path) {
  for (let n = 0; n < 6; n++) {
    try {
      const r = await fetch(BASE + path, { signal: AbortSignal.timeout(20000) });
      if (r.status === 418 || r.status === 429) {
        const s = Number(r.headers.get("retry-after")) || 120;
        console.log(`HTTP ${r.status}: nghi ${s}s`); await sleep(s * 1000); continue;
      }
      if (Number(r.headers.get("x-mbx-used-weight-1m")) > SOFT_WEIGHT) await sleep(20000);
      if (r.status === 400) return null; // symbol khong con du lieu
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) { if (n === 5) throw e; await sleep(2000 * (n + 1)); }
  }
  throw new Error("het luot thu " + path);
}
const save = (f, v) => { writeFileSync(f + ".tmp", JSON.stringify(v)); renameSync(f + ".tmp", f); };

const info = await get("/fapi/v1/exchangeInfo");
const syms = info.symbols.filter((s) => s.quoteAsset === "USDT" && s.contractType === "PERPETUAL" || (s.quoteAsset === "USDT" && s.status !== "TRADING" && !s.symbol.includes("_")))
  .map((s) => ({ symbol: s.symbol, status: s.status, onboard: s.onboardDate, type: s.underlyingType }));
const UPD = process.argv.includes("--update"), old = (f) => JSON.parse(readFileSync(f, "utf8"));
// giu lai coin da bi san xoa khoi danh sach, neu khong backtest se mat chung (thien lech song sot)
const prevSyms = existsSync(`${OUT}/symbols.json`) ? old(`${OUT}/symbols.json`) : [], now = new Set(syms.map((s) => s.symbol));
const all = [...syms, ...prevSyms.filter((s) => !now.has(s.symbol)).map((s) => ({ ...s, status: "GONE" }))];
save(`${OUT}/symbols.json`, all);
console.log(`${syms.length} symbol, khong con TRADING: ${syms.filter((s) => s.status !== "TRADING").length}`);
let done = 0; const bad = [];
for (const { symbol, status } of UPD ? all : syms) {
  try {
    const kf = `${OUT}/4h/${symbol}.json`, ff = `${OUT}/funding/${symbol}.json`;
    // coin vua bi huy niem yet: tai tiep toi khi gap nen volume 0, neu khong mat cu bien dong cuoi
    const upd = UPD && (status === "TRADING" || (existsSync(kf) && old(kf).at(-1)?.[5] > 0));
    if (!existsSync(kf) || upd) {
      const rows = existsSync(kf) ? old(kf) : [], lim = rows.length && Date.now() - rows.at(-1)[0] < 90 * 4 * 3600e3 ? 99 : 1500; // <100 nen: trong so 1
      for (let t = rows.length ? rows.at(-1)[0] + 1 : FROM; ;) {
        const j = await get(`/fapi/v1/klines?symbol=${symbol}&interval=4h&limit=${lim}&startTime=${t}`);
        if (!j?.length) break;
        for (const r of j) if (r[6] < Date.now()) rows.push([r[0], +r[1], +r[2], +r[3], +r[4], +r[7]]); // t,o,h,l,c,quoteVolume
        if (j.length < lim) break;
        t = j[j.length - 1][0] + 1; await sleep(350);
      }
      save(kf, rows); await sleep(upd ? 60 : 350);
    }
    if (!existsSync(ff) || upd) {
      const rows = existsSync(ff) ? old(ff) : [];
      for (let t = rows.length ? rows.at(-1)[0] + 1 : FROM; ;) {
        const j = await get(`/fapi/v1/fundingRate?symbol=${symbol}&limit=1000&startTime=${t}`);
        if (!j?.length) break;
        for (const r of j) rows.push([r.fundingTime, +r.fundingRate]);
        if (j.length < 1000) break;
        t = j[j.length - 1].fundingTime + 1; await sleep(700); // han muc rieng 500 lan / 5 phut
      }
      save(ff, rows); await sleep(700);
    }
  } catch (e) { bad.push(symbol); console.log(`! ${symbol}: ${e.message}`); }
  if (++done % 50 === 0) console.log(`${done}/${syms.length}`);
}
console.log(`XONG ${done - bad.length}/${syms.length}; loi: ${bad.join(",") || "khong"}`);
if (UPD && bad.length > syms.length * 0.05) process.exit(1);
