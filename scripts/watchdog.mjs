import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG = path.join(ROOT, "watchdog.log");
const HOME = process.env.HOME;
const STALE_MS = 30 * 60_000;
const ELLIOTT_EVERY_MS = 60_000;
const LLM_EVERY_MS = Number(process.env.LLM_EVERY_MS || 600_000);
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

const state = {
  elliott: 0, pool: 0, llm: 0, llmLastDetail: "",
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
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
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

async function poolProbe() {
  try {
    const r = await fetch("http://127.0.0.1:8888/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + POOL_KEY },
      body: JSON.stringify({ model: "risk-officer", messages: [{ role: "user", content: "OK" }], max_tokens: 5 }),
      signal: AbortSignal.timeout(30_000),
    });
    const j = await r.json().catch(() => ({}));
    return { ok: r.status < 500, code: r.status };
  } catch (e) { return { ok: false, code: e.name || "error" }; }
}

async function checkElliott() {
  let ok = false, reason = "", synced = 0;
  try {
    const r = await fetch("http://localhost:3000/api/engine", { signal: AbortSignal.timeout(8000) });
    if (r.ok) { const j = await r.json(); synced = Number(j.syncedAt || 0); ok = true; }
    else reason = "HTTP " + r.status;
  } catch (e) { reason = "no response (" + (e.name || "error") + ")"; }
  if (ok && synced && Date.now() - synced > STALE_MS) { ok = false; reason = "processing loop stuck (stale syncedAt)"; }
  state.elliott = ok ? 0 : state.elliott + 1;
  if (!ok && state.elliott >= 5) { state.elliott = 0; restart("elliott", reason); }
}

async function checkPool() {
  const p = await poolProbe();
  state.pool = p.ok ? 0 : state.pool + 1;
  if (!p.ok && state.pool >= 2) { state.pool = 0; restart("api-pool", "pool not responding (" + p.code + ")"); }
}

async function checkRiskOfficer() {
  let detail = "", ok = false;
  try {
    const r = await fetch("http://localhost:3000/api/llm/test", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      signal: AbortSignal.timeout(150_000),
    });
    const j = await r.json().catch(() => ({}));
    ok = !!j.ok;
    detail = String(j.detail || j.error || "unknown");
  } catch (e) { detail = "no response (" + (e.name || "error") + ")"; }

  if (ok) {
    if (state.llm > 0) alert("✅ Risk Officer recovered.");
    state.llm = 0; state.llmLastDetail = "";
    return;
  }
  state.llm++;
  if (detail !== state.llmLastDetail) log("Risk Officer error: " + detail);
  state.llmLastDetail = detail;

  // 401 = wrong key on Elliott: resync the key from the pool env and restart immediately.
  if (/401|unauthori/i.test(detail)) {
    restart("elliott", "Risk Officer 401 (key mismatch) - resyncing LLM_API_KEY", {
      LLM_API_KEY: POOL_KEY, OPENROUTER_API_KEY: POOL_ENV.OPENROUTER_API_KEY || "",
    });
    state.llm = 0;
    return;
  }

  // 429 / timeout / other: check pool, restart it only if it is really dead.
  const p = await poolProbe();
  if (false) {
    restart("api-pool", "Risk Officer error (" + detail + ") and pool probe failed (" + p.code + ")");
    state.llm = 0;
    return;
  }
  if (state.llm === 1 || state.llm % 5 === 0) {
    alert(`⚠️ Risk Officer error: ${detail}. Pool is up; providers may be rate-limited. Trading is blocked until LLM recovers.`);
  }
}

async function elliottTick() { try { await checkElliott(); } catch (e) { log("checkElliott error: " + e.message); } }
async function llmTick() { try { await checkRiskOfficer(); } catch (e) { log("checkRiskOfficer error: " + e.message); } }

log("watchdog started");
setInterval(elliottTick, ELLIOTT_EVERY_MS);
setInterval(llmTick, LLM_EVERY_MS);
elliottTick();
llmTick();
