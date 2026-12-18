import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { createHmac } from "crypto";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG = path.join(ROOT, "watchdog.log");
const HOME = process.env.HOME;
const STALE_MS = 30 * 60_000;
const ELLIOTT_EVERY_MS = 60_000;
// Cheap liveness probe of the pool (GET /health/liveliness, no provider quota) every LLM_EVERY_MS;
// a real chat completion (burns free-tier quota) at most every LLM_COMPLETION_EVERY_MS (>= 60 min).
const LLM_EVERY_MS = Number(process.env.LLM_EVERY_MS || 600_000);
const LLM_COMPLETION_EVERY_MS = Math.max(3600_000, Number(process.env.LLM_COMPLETION_EVERY_MS || 3600_000));
const MAX_RESTARTS_PER_HOUR = 3;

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
const POOL_ENV = readEnvFile(path.join(HOME, "api-pool/.env"));
const POOL_KEY = POOL_ENV.LITELLM_MASTER_KEY || "";
// Probe header for read-only engine endpoints (see src/proxy.ts WATCHDOG-PROBE).
const PROBE_TOKEN = ENV.AUTH_SECRET ? createHmac("sha256", ENV.AUTH_SECRET).update("elliott-internal-probe").digest("hex") : "";

const state = {
  elliott: 0, pool: 0, llm: 0, llmLastDetail: "",
  poolUp: true, lastCompletion: 0,
  restarts: { elliott: [], "api-pool": [] },
  alerted: {},
};

function log(msg) {
  const line = new Date().toISOString() + " " + msg;
  console.log(line);
  fs.appendFileSync(LOG, line + "\n");
}

async function alert(text) {
  const token = ENV.TELEGRAM_BOT_TOKEN, chat = ENV.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  try {
    const base = (ENV.TELEGRAM_API_BASE_URL || "https://api.telegram.org").replace(/\/+$/, "");
    await fetch(`${base}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) { log("telegram error: " + e.message); }
}

function canRestart(name) {
  const now = Date.now();
  state.restarts[name] = state.restarts[name].filter((t) => now - t < 3600_000);
  if (state.restarts[name].length >= MAX_RESTARTS_PER_HOUR) {
    if (!state.alerted[name] || now - state.alerted[name] > 3600_000) {
      state.alerted[name] = now;
      alert(`⚠️ Watchdog: ${name} keeps failing and was restarted ${MAX_RESTARTS_PER_HOUR} times in 1 hour. Manual check required.`);
    }
    log(`${name}: restart limit reached, NOT restarting`);
    return false;
  }
  return true;
}

function restart(name, reason, extraEnv = {}) {
  if (!canRestart(name)) return;
  state.restarts[name].push(Date.now());
  log(`${name}: RESTART (${reason})`);
  try {
    execSync(`pm2 restart ${name} --update-env`, {
      stdio: "ignore", timeout: 120_000,
      env: { ...process.env, ...extraEnv },
    });
  } catch (e) { log(`${name}: pm2 restart error: ${e.message}`); }
  alert(`🔁 Watchdog restarted ${name}: ${reason}`);
}

async function poolAuthProbe() {
  try {
    const r = await fetch("http://127.0.0.1:8888/v1/models", { headers: { Authorization: "Bearer " + POOL_KEY }, signal: AbortSignal.timeout(8000) });
    return { code: r.status };
  } catch (e) { return { code: e.name || "error" }; }
}

async function poolProbe() {
  try {
    const r = await fetch("http://127.0.0.1:8888/health/liveliness", { signal: AbortSignal.timeout(8000) });
    return { ok: r.ok, code: r.status }; // 429/4xx/5xx = not healthy
  } catch (e) { return { ok: false, code: e.name || "error" }; }
}

async function checkElliott() {
  let ok = false, reason = "", synced = 0;
  try {
    const r = await fetch("http://localhost:3001/api/engine", {
      headers: PROBE_TOKEN ? { "x-elliott-probe": PROBE_TOKEN } : {},
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) { const j = await r.json(); synced = Number(j.syncedAt || 0); ok = true; }
    else reason = "HTTP " + r.status;
  } catch (e) { reason = "no response (" + (e.name || "error") + ")"; }
  if (ok && synced && Date.now() - synced > STALE_MS) { ok = false; reason = "processing loop stuck (stale syncedAt)"; }
  state.elliott = ok ? 0 : state.elliott + 1;
  const apiDown = !ok && reason.startsWith("no response");
  const stale = ok === false && reason.includes("stuck");
  if (apiDown && state.elliott >= 5) { state.elliott = 0; restart("elliott", reason); }
  else if (stale && state.elliott >= 10) { state.elliott = 0; restart("elliott", reason); }
}

async function checkPool() {
  const p = await poolProbe();
  state.pool = p.ok ? 0 : state.pool + 1;
  if (!p.ok && state.pool >= 2) { state.pool = 0; restart("api-pool", "pool not responding (" + p.code + ")"); }
}

async function checkLlm() {
  // 1) Cheap liveness probe every tick; alert only when the up/down state changes.
  const p = await poolProbe();
  if (p.ok !== state.poolUp) {
    state.poolUp = p.ok;
    log(`pool liveliness: ${p.ok ? "UP" : "DOWN"} (${p.code})`);
    alert(p.ok ? "✅ LLM pool (:8888) phản hồi lại." : `🔴 LLM pool (:8888) không phản hồi /health/liveliness (${p.code}). Risk Officer sẽ chặn giao dịch.`);
  } else if (p.ok) {
    log(`pool liveliness ok (${p.code})`);
  }
  if (!p.ok) return;
  // 2) Real completion at most once per LLM_COMPLETION_EVERY_MS (free tiers are metered).
  if (Date.now() - state.lastCompletion < LLM_COMPLETION_EVERY_MS) return;
  state.lastCompletion = Date.now();
  await checkRiskOfficer();
}

async function checkRiskOfficer() {
  let detail = "", ok = false;
  try {
    // Probe TRUC TIEP pool LLM (khong qua app :3001). Truoc day goi /api/llm/test cua app: khi proxy auth tra
    // {"error":"unauthorized"} (401 cua APP, khong phai cua pool) watchdog hieu nham la key lech va restart vo han.
    const r = await fetch("http://127.0.0.1:8888/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + POOL_KEY },
      body: JSON.stringify({ model: ENV.LLM_MODEL || "risk-officer", messages: [{ role: "user", content: "ping" }], max_tokens: 5 }),
      signal: AbortSignal.timeout(90_000),
    });
    // Only a 2xx with choices counts as healthy; 429 (rate-limited / no quota) and timeouts are failures.
    if (r.ok) {
      const j = await r.json().catch(() => ({}));
      ok = Array.isArray(j.choices) && j.choices.length > 0;
      if (!ok) detail = "pool HTTP 200 without choices";
    } else {
      const t = await r.text().catch(() => "");
      detail = `pool HTTP ${r.status}${r.status === 429 ? " (rate-limited/no quota)" : ""}: ` + t.slice(0, 200).replace(/\s+/g, " ");
    }
  } catch (e) { detail = e.name === "TimeoutError" ? "timeout (no completion in 90s)" : "no response (" + (e.name || "error") + ")"; }

  if (ok) {
    log("Risk Officer completion ok");
    if (state.llm > 0) alert("✅ Risk Officer recovered.");
    state.llm = 0; state.llmLastDetail = "";
    return;
  }
  state.llm++;
  if (detail !== state.llmLastDetail) log("Risk Officer error: " + detail);
  state.llmLastDetail = detail;

  // 401 = wrong key on Elliott: resync the key from the pool env and restart immediately.
  if (/^pool HTTP 401\b/.test(detail)) {
    // Chi restart khi THAT SU lech key app<->pool (pool chap nhan POOL_KEY, app dang giu key khac), va chi 1 lan.
    // Truoc day restart lap vo han moi 10-20 phut du nguyen nhan la key nha cung cap upstream het han.
    const auth = await poolAuthProbe();
    const appKey = ENV.LLM_API_KEY || ENV.LLM_MASTER_KEY || "";
    if (auth.code === 200 && POOL_KEY && appKey !== POOL_KEY && !state.keyResynced) {
      state.keyResynced = true;
      restart("elliott", "Risk Officer 401 (key mismatch) - resyncing LLM_API_KEY", {
        LLM_API_KEY: POOL_KEY, OPENROUTER_API_KEY: POOL_ENV.OPENROUTER_API_KEY || "",
      });
      state.llm = 0;
      return;
    }
    if (state.llm === 1) { // state change only (healthy -> failing)
      alert(`⚠️ Risk Officer 401 nhung restart KHONG sua duoc (pool auth ${auth.code}, key app ${appKey && appKey === POOL_KEY ? "khop" : "lech/khong doc duoc"}). Nhieu kha nang key nha cung cap upstream het han/sai. Can kiem tra thu cong; KHONG tu restart nua.`);
    }
    return;
  }

  // 429 / timeout / other: pool liveness is checked separately (checkLlm); alert on state change only.
  if (state.llm === 1) {
    alert(`⚠️ Risk Officer error: ${detail}. Pool is up; providers may be rate-limited. Trading is blocked until LLM recovers.`);
  }
}

async function elliottTick() { try { await checkElliott(); } catch (e) { log("checkElliott error: " + e.message); } }
async function llmTick() { try { await checkLlm(); } catch (e) { log("checkLlm error: " + e.message); } }

log("watchdog started");
setInterval(elliottTick, ELLIOTT_EVERY_MS);
setInterval(llmTick, LLM_EVERY_MS);
elliottTick();
llmTick();
