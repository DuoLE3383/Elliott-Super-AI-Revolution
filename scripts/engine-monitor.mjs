// scripts/engine-monitor.mjs — real-time READ-ONLY monitor of the Elliott auto run.
//
// Runs under pm2 ("elliott-monitor"). Every 60 s it reads GET /api/engine (with the
// AUTH_SECRET-derived x-elliott-probe header), the paper-trade table (sqlite3 -readonly)
// and pm2's restart counter. It never writes to the engine, the DB or the exchange.
//
// Telegram (same bot/channel as the watchdog), Vietnamese:
//   • immediately, on state change only: API not answering, engine stopped scanning
//     (cycle older than STALL_MS while cfg.on), unexpected pm2 restart, and recovery.
//   • a short summary every hour (minute 0) so a quiet channel is never unexplained:
//     cycles seen, entries (Book B / Flash), last Book B entry age, top block reasons.
//
// CLI: node scripts/engine-monitor.mjs --once            print one check + summary, send nothing
//      node scripts/engine-monitor.mjs --test-telegram   send one test message and exit
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { createHmac } from "crypto";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOME = process.env.HOME || "/home/duong";
const DB = process.env.ELLIOTT_DB || "/opt/elliott/data/custom.db";
const STATE_FILE = path.join(HOME, "elliott-research/monitor/engine-monitor.json");
const API = process.env.ELLIOTT_API || "http://localhost:3001/api/engine";
const TICK_MS = 60_000;
const STALL_MS = Number(process.env.MONITOR_STALL_MS || 120_000); // engine cycles every ~20 s
const API_FAILS_BEFORE_ALERT = 3;
const ONCE = process.argv.includes("--once");
const TEST_TG = process.argv.includes("--test-telegram");

function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0 && !line.startsWith("#")) out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"|"$/g, "");
  }
  return out;
}
const ENV = readEnvFile(path.join(ROOT, ".env"));
const PROBE = ENV.AUTH_SECRET ? createHmac("sha256", ENV.AUTH_SECRET).update("elliott-internal-probe").digest("hex") : "";
const TG_BASE = (ENV.TELEGRAM_API_BASE_URL || ENV.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/+$/, "");

const log = (m) => console.log(`${new Date().toISOString()} ${m}`);
const esc = (s) => String(s ?? "").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);
const ago = (ms) => (ms < 90_000 ? `${Math.round(ms / 1000)}s` : ms < 5_400_000 ? `${Math.round(ms / 60_000)} phút` : `${(ms / 3_600_000).toFixed(1)} giờ`);

async function tg(text) {
  if (ONCE) { console.log("[telegram suppressed --once]\n" + text); return true; }
  if (!ENV.TELEGRAM_BOT_TOKEN || !ENV.TELEGRAM_CHAT_ID) { log("telegram not configured"); return false; }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(`${TG_BASE}/bot${ENV.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: ENV.TELEGRAM_CHAT_ID, text, parse_mode: "HTML", disable_web_page_preview: true }),
        signal: AbortSignal.timeout(15_000),
      });
      if (r.ok) return true;
      log(`telegram HTTP ${r.status} (attempt ${attempt})`);
      if (r.status >= 400 && r.status < 500 && r.status !== 429) return false;
    } catch (e) {
      log(`telegram error ${e?.name || e}${e?.cause?.code ? " " + e.cause.code : ""} (attempt ${attempt})`);
    }
    await new Promise((res) => setTimeout(res, attempt * 10_000));
  }
  return false;
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { return {}; }
}
function saveState(s) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1));
}

async function readEngine() {
  const r = await fetch(API, { headers: PROBE ? { "x-elliott-probe": PROBE } : {}, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function sql(q) {
  try {
    return execFileSync("sqlite3", ["-readonly", "-separator", "|", DB, q], { encoding: "utf8", timeout: 15_000 }).trim();
  } catch (e) {
    return "";
  }
}

function pm2Restarts() {
  try {
    const nvm = `export NVM_DIR="${HOME}/.nvm"; . "$NVM_DIR/nvm.sh" >/dev/null 2>&1; pm2 jlist`;
    const list = JSON.parse(execFileSync("bash", ["-c", nvm], { encoding: "utf8", timeout: 20_000 }));
    const p = list.find((x) => x.name === "elliott");
    return p ? { restarts: p.pm2_env.restart_time, status: p.pm2_env.status } : null;
  } catch {
    return null;
  }
}

/** Book B = non-flash paper trades; Flash = methodId starting with "flash". */
function tradeStats(sinceMs) {
  const flash = "coalesce(methodId,'') LIKE 'flash%'";
  const row = sql(
    `SELECT (SELECT count(*) FROM AutoTrade WHERE NOT ${flash} AND entryTime >= ${sinceMs}),` +
      `(SELECT count(*) FROM AutoTrade WHERE ${flash} AND entryTime >= ${sinceMs}),` +
      `(SELECT max(entryTime) FROM AutoTrade WHERE NOT ${flash} AND status <> 'pending'),` +
      `(SELECT count(*) FROM AutoTrade WHERE status = 'open'),` +
      `(SELECT count(*) FROM LiveBook WHERE status = 'open');`,
  );
  const [b, f, lastB, open, live] = row.split("|").map((x) => (x === "" ? null : Number(x)));
  return { bookB: b ?? 0, flash: f ?? 0, lastBookB: lastB, openPaper: open ?? 0, openLive: live ?? 0 };
}

/** Normalise a cycle status into a block reason bucket ("SL need > param", "price drift wait", …). */
function reasonOf(s) {
  const t = String(s || "");
  if (/SL need > param/i.test(t)) return "SL BLOCK (SL cần > tham số)";
  if (/revisit scan price/i.test(t)) return "chờ giá quay về giá quét";
  if (/inverse C/i.test(t)) return "cổng C (Wyckoff)";
  if (/inverse D/i.test(t)) return "cổng D (Liquid)";
  if (/LLM|risk review/i.test(t)) return "LLM risk officer";
  if (/BTC/i.test(t)) return "veto BTC";
  if (/HARD-LIMITS|hard/i.test(t)) return "giới hạn cứng";
  if (/0 combo tradeable|no tradeable/i.test(t)) return "không combo nào đạt sàn";
  if (/cooldown|Price guard/i.test(t)) return "cooldown / chặn đuổi giá";
  if (/opened|OPEN /.test(t)) return "vào lệnh";
  return t.replace(/[A-Z0-9]{2,}USDT/g, "…").replace(/[\d.]+%/g, "x%").slice(0, 60) || "(trống)";
}

const st = Object.assign(
  { apiFails: 0, apiDown: false, stalled: false, restarts: null, lastCycleAt: 0, cyclesHour: 0, reasons: {}, seenAt: [], lastSummaryHour: null },
  loadState(),
);

async function tick() {
  const now = Date.now();
  let eng = null;
  try {
    eng = await readEngine();
    if (st.apiDown) await tg(`✅ <b>Elliott</b>: API trả lời lại.`);
    st.apiFails = 0;
    st.apiDown = false;
  } catch (e) {
    st.apiFails++;
    log(`api error ${e.message} (${st.apiFails})`);
    if (st.apiFails >= API_FAILS_BEFORE_ALERT && !st.apiDown) {
      st.apiDown = true;
      await tg(`🔴 <b>Elliott</b>: API /api/engine không trả lời ${st.apiFails} lần liên tiếp (${esc(e.message)}). Engine có thể đã dừng.`);
    }
  }

  if (eng) {
    const on = !!eng.cfg?.on;
    const lastAt = Number(eng.cycle?.lastAt || 0);
    if (lastAt && lastAt !== st.lastCycleAt) {
      st.cyclesHour += 1; // ≥1 new cycle since the previous minute (sampled once per minute)
      st.lastCycleAt = lastAt;
    }
    const stalled = on && (!lastAt || now - lastAt > STALL_MS);
    if (stalled && !st.stalled) {
      await tg(`🛑 <b>Elliott ngừng quét</b>: vòng cuối cách đây ${lastAt ? ago(now - lastAt) : "?"} (bình thường ~20s). Trạng thái: ${esc(eng.cycle?.status || "?")}`);
    } else if (!stalled && st.stalled) {
      await tg(`✅ <b>Elliott</b> quét lại bình thường (vòng cuối ${ago(now - lastAt)} trước).`);
    }
    st.stalled = stalled;
    // block reasons: statusLog entries (dedupe by timestamp) + the current cycle status
    const seen = new Set(st.seenAt);
    for (const e of eng.statusLog || []) {
      if (!e?.at || seen.has(e.at) || e.at < now - 3_600_000) continue;
      seen.add(e.at);
      const k = reasonOf(e.status);
      st.reasons[k] = (st.reasons[k] || 0) + 1;
    }
    st.seenAt = [...seen].filter((t) => t > now - 3_700_000).slice(-500);
    st.lastStatus = eng.cycle?.status || "";
    st.agent = eng.cfg?.agent;
    st.slPct = eng.cfg?.slPct;
    st.floors = eng.floors ? `${eng.floors.minScore}/${eng.floors.minAuc}/${eng.floors.minAcc} (${eng.floors.src})` : "?";
    st.on = on;
  }

  const pm = pm2Restarts();
  if (pm) {
    if (st.restarts !== null && pm.restarts > st.restarts) {
      await tg(`⚠️ <b>Elliott</b> vừa bị pm2 restart (tổng ${pm.restarts} lần, trạng thái ${esc(pm.status)}). Nếu không phải do deploy thì cần xem log lỗi.`);
    }
    st.restarts = pm.restarts;
  }

  const d = new Date(now);
  const hourKey = `${d.toISOString().slice(0, 13)}`;
  if ((d.getUTCMinutes() === 0 && st.lastSummaryHour !== hourKey) || ONCE) {
    st.lastSummaryHour = hourKey;
    const ts = tradeStats(now - 3_600_000);
    const top = Object.entries(st.reasons).sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([k, n]) => `${esc(k)} ×${n}`).join(" · ") || "không ghi nhận";
    const lastB = ts.lastBookB ? `${ago(now - ts.lastBookB)} trước` : "chưa có";
    const head = st.apiDown ? "🔴 API không trả lời" : st.stalled ? "🛑 ngừng quét" : st.on === false ? "⏸ engine đang TẮT" : "🟢 đang quét";
    await tg(
      `🕐 <b>Elliott — tóm tắt 1 giờ</b> (dry-run)\n` +
        `${head} · ~${st.cyclesHour} phút có vòng quét mới / 60\n` +
        `Vào lệnh 1h: Book B ${ts.bookB} · Flash ${ts.flash} · đang mở (paper) ${ts.openPaper}\n` +
        `Book B vào lệnh cuối: ${lastB}\n` +
        `Chặn nhiều nhất: ${top}\n` +
        `Preset ${esc(st.agent ?? "?")} · SL ${st.slPct ?? "?"}% · sàn ${esc(st.floors ?? "?")}` +
        (ts.openLive ? `\n⚠️ LiveBook có ${ts.openLive} vị thế thật đang mở` : ""),
    );
    st.cyclesHour = 0;
    st.reasons = {};
  }
  saveState(st);
}

if (TEST_TG) {
  const ok = await tg("🧪 elliott-monitor: kiểm tra kênh báo (test)");
  console.log(ok ? "telegram ok" : "telegram failed");
  process.exit(ok ? 0 : 1);
} else if (ONCE) {
  await tick();
} else {
  log(`engine-monitor started (tick ${TICK_MS / 1000}s, stall ${STALL_MS / 1000}s)`);
  await tick().catch((e) => log(`tick error ${e?.message || e}`));
  setInterval(() => tick().catch((e) => log(`tick error ${e?.message || e}`)), TICK_MS);
}
