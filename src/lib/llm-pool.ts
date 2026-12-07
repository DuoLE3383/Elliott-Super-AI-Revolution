// ─── LLM provider pool — fallback mien phi when provider chinh 429 ────────────
//
// Van de (0.3.55): OpenRouter free cap 20 RPM / 50 RPD (1000 RPD when tai khoan
// already tung nap ≥$10) — and failed attempts VAN DEM enter quota ngay, Groq free
// ~30 RPM / ~1000 RPD. Engine dot quota fast because each luot review/stats-dive has
// the phat many call (chunked prompt). All calls share the provider health state,
// so rate-limited/dead members are skipped until their cooldown expires.
//
// Giai phap: MOT router duy most di qua POOL provider mien phi theo thu tu uu
// tien. Member nao 429 (het quota phut/ngay) / 5xx / timeout / error auth then is
// dat cooldown (429 ngay of OpenRouter → cooldown toi 00:00 UTC) roi call
// chuyen sang member ke. Het pool → explicit failure; entry reviews fail closed.
//
// Bang pool mien phi already kiem chung 12/2026 (source: docs chinh thuc tung nha
// mang — xem .env.example and commit message):
//   openrouter  nemotron-3-ultra-550b:free  20 RPM / 50 RPD (1000 RPD if already nap $10)
//   groq        qwen3.8-27b (GROQ_MODEL)    ~30 RPM / ~1k RPD
//   zai         glm-4.5-flash  MIEN PHI     RPM vua must, reset theo ngay
//   gemini      gemini-2.5-flash-lite       free tier small (~20-100 RPD) — member cuoi
//   cloudflare  llama-3.1-8b-fp8-fast       10k neurons/ngay ≈ vai tram call small
//   modelscope Qwen3-14B                   2000 call/ngay (500/model/ngay)
// Pool exhaustion is returned as an explicit failure; entry review must fail closed.

export type PoolFlavor = "llama" | "openrouter" | "plain";

/** 1 endpoint in pool. `chatBase` is phan dung TRUOC "/chat/completions"
 *  (not choi tro strip /v1 nhu baseOf — each nha mang has duoi rieng: /v1,
 *  /v4, /openai, /ai/v1). */
export interface PoolMember {
  id: string;
  chatBase: string;
  model: () => string;
  apiKey: () => string;
  /** llama → chat_template_kwargs; openrouter → reasoning{exclude}; plain → sach */
  flavor: PoolFlavor;
  extraHeaders?: () => Record<string, string>;
  /** member has an response_format json_schema not (groq/zai/cf/ms: false) */
  schemaSupport?: boolean;
  /** mo ta ngan cho status/log */
  label?: string;
}

export function poolFlavorForUrl(url: string, litellmProxy = false): PoolFlavor {
  if (litellmProxy) return "plain";
  let hostname = "";
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return "plain";
  }
  if (hostname === "openrouter.ai" || hostname.endsWith(".openrouter.ai")) return "openrouter";
  if (hostname === "localhost" || hostname === "::1" || /^127\./.test(hostname)) return "llama";
  return "plain";
}

export function poolProviderPriority(id: string): number {
  return id === "zai" ? 0 : id === "groq" ? 1 : id === "primary" ? 2 : 3;
}

export interface ChatTask {
  system: string;
  user: string;
  temperature: number;
  maxTokens: number;
  /** json_schema cho retry 400 (only member has schemaSupport) */
  schema?: unknown;
  /** ten json_schema gui kem — mac dinh verdict, autopsy need autopsy */
  schemaName?: string;
}

// ─── Cooldown state (module-level — engine serialize call qua withLlmLock) ───

interface MemberState {
  cooldownUntil: number;
  failStreak: number;
  lastError: string;
  served: number;
  lastServedAt: number;
}

const poolState = new Map<string, MemberState>();

const st = (id: string): MemberState => {
  let s = poolState.get(id);
  if (!s) {
    s = { cooldownUntil: 0, failStreak: 0, lastError: "", served: 0, lastServedAt: 0 };
    poolState.set(id, s);
  }
  return s;
};

export const inCooldown = (id: string, now = Date.now()): boolean => st(id).cooldownUntil > now;
export const cooldownLeftMs = (id: string, now = Date.now()): number =>
  Math.max(0, st(id).cooldownUntil - now);

function markFail(id: string, ms: number, err: string, now = Date.now()): void {
  const s = st(id);
  s.cooldownUntil = now + ms;
  s.failStreak += 1;
  s.lastError = err.slice(0, 120);
}

function markOk(id: string, now = Date.now()): void {
  const s = st(id);
  s.cooldownUntil = 0;
  s.failStreak = 0;
  s.lastError = "";
  s.served += 1;
  s.lastServedAt = now;
}

/** reset cho test — not dung in production code */
export function resetLlmPoolForTest(): void {
  poolState.clear();
}

// ─── Cooldown policy cho 429 ─────────────────────────────────────────────────
// OpenRouter dem ca FAILED requests enter cap ngay → not is probe lieu:
//   body has "free-models-per-day" → cooldown toi 00:00 UTC ke tiep (reset daily).
//   body has "free-models-per-minute" → 30s (du troi qua cua so 1 phut).
// Cac nha different: Retry-After header if has, else backoff 60s→2→4×, cap 6h.

const COOLDOWN_MIN_MS = 60_000;
const HEALTH_COOLDOWN_MS = 30_000;
const COOLDOWN_MAX_MS = 6 * 3600_000;

function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
}

const LLM_429_CAP_MS = Number(process.env.LLM_429_COOLDOWN_MAX_MS || 300_000);
export function cooldownFor429(
  status: number,
  retryAfterHeader: string | null,
  bodySnippet: string,
  failStreak: number,
  now = Date.now(),
): number {
  return Math.min(cooldownFor429Base(status, retryAfterHeader, bodySnippet, failStreak, now), LLM_429_CAP_MS);
}

function cooldownFor429Base(
  status: number,
  retryAfterHeader: string | null,
  bodySnippet: string,
  failStreak: number,
  now = Date.now(),
): number {
  const body = bodySnippet.toLowerCase();
  if (body.includes("free-models-per-day") || body.includes("requests per day")) {
    return Math.max(COOLDOWN_MIN_MS, nextUtcMidnight(now) - now);
  }
  if (retryAfterHeader) {
    const sec = Number(retryAfterHeader.trim());
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(Math.max(sec * 1000, COOLDOWN_MIN_MS), COOLDOWN_MAX_MS);
    }
    const date = Date.parse(retryAfterHeader);
    if (Number.isFinite(date)) {
      return Math.min(Math.max(date - now, COOLDOWN_MIN_MS), COOLDOWN_MAX_MS);
    }
  }
  if (body.includes("per-minute") || body.includes("rate limit")) {
    return 30_000;
  }
  // backoff mu theo lan dead lien tiep: 60s, 120s, 240s … cap 6h
  return Math.min(COOLDOWN_MIN_MS * 2 ** Math.max(0, failStreak - 1), 5 * 60_000);  // poolprimary: 429 thoang — cap 5p, khong leo thang gio
}

// ─── Body builder theo flavor ────────────────────────────────────────────────

export function buildChatBody(m: PoolMember, task: ChatTask, withSchema: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: m.model(),
    messages: [
      { role: "system", content: task.system },
      { role: "user", content: task.user },
    ],
    temperature: task.temperature,
    max_tokens: task.maxTokens,
  };
  if (m.flavor === "llama") body.chat_template_kwargs = { enable_thinking: false };
  if (m.flavor === "openrouter") body.reasoning = { effort: "minimal", exclude: true };
  if (withSchema && m.schemaSupport && task.schema) {
    body.response_format = { type: "json_schema", json_schema: { name: task.schemaName || "verdict", strict: true, schema: task.schema } };
  }
  return body;
}

function memberHeaders(m: PoolMember): Record<string, string> {
  const key = m.apiKey();
  return {
    "Content-Type": "application/json",
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...(m.extraHeaders ? m.extraHeaders() : {}),
  };
}

// ─── Danh sach member mien phi, theo env ─────────────────────────────────────
// Key nao has in .env then member that new enter pool — not key, not call.

const env = (...names: string[]): string => {
  for (const n of names) {
    const v = process.env[n]?.trim();
    if (v) return v;
  }
  return "";
};

export const ZAI_URL = "https://api.z.ai/api/paas/v4";
export const GEMINI_OPENAI_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export const GEMINI_DECIDE_MODEL = "gemini-decision-1";
export const geminiDecideUrl = (): string =>
  env("GEMINI_DECIDE_URL") || `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_DECIDE_MODEL}:decide`;
export const CF_AI_URL = (account: string): string =>
  `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1`;
export const MODELSCOPE_URL = "https://api-inference.modelscope.cn/v1";

export const geminiApiKey = (): string => env("GEMINI_API", "GEMINI_API_KEY", "GOOGLE_API_KEY");
export const geminiChatModel = (): string => env("GEMINI_CHAT_MODEL") || "";
export const zaiApiKey = (): string => env("ZAI_API", "ZAI_API_KEY", "Z_AI_API_KEY");
export const zaiModel = (): string => env("ZAI_MODEL", "ZAI_GLIM_MODEL") || "glm-4.5-flash";
export const cfAccountId = (): string => env("CF_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID");
export const cfApiToken = (): string => env("CF_API_TOKEN", "CLOUDFLARE_API_TOKEN");
export const cfModel = (): string => env("CF_MODEL", "CLOUDFLARE_MODEL") || "@cf/meta/llama-3.1-8b-instruct-fp8-fast";
export const modelscopeApiKey = (): string => env("MODELSCOPE_API_KEY", "MODELSCOPE_TOKEN");
export const modelscopeModel = (): string => env("MODELSCOPE_MODEL") || "Qwen/Qwen3-14B";

const openRouterMember = (): PoolMember | null => {
  const key = env("OPENROUTER_API_KEY", "LLM_API_KEY");
  if (!key) return null;
  return {
    id: "openrouter",
    chatBase: "https://openrouter.ai/api/v1",
    model: () => env("OPENROUTER_MODEL") || "nvidia/nemotron-3-ultra-550b-a55b:free",
    apiKey: () => key,
    flavor: "openrouter",
    schemaSupport: true,
    extraHeaders: () => ({ "HTTP-Referer": "https://elliot.local", "X-Title": "Elliot" }),
    label: "OpenRouter free (20 RPM / 50 RPD)",
  };
};

const groqMember = (): PoolMember | null => {
  const key = env("GROQ_API", "GROQ_API_KEY");
  if (!key) return null;
  return {
    id: "groq",
    chatBase: "https://api.groq.com/openai/v1",
    model: () => env("GROQ_MODEL") || "qwen/qwen3.8-27b",
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "Groq free (~30 RPM / ~1k RPD)",
  };
};

const zaiMember = (): PoolMember | null => {
  const key = zaiApiKey();
  if (!key) return null;
  return {
    id: "zai",
    chatBase: ZAI_URL,
    model: () => zaiModel(),
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "Z.ai GLM-4.5-Flash (free)",
  };
};

const geminiChatMember = (): PoolMember | null => {
  const key = geminiApiKey();
  const model = geminiChatModel();
  if (!key || !model) return null;
  return {
    id: "gemini-chat",
    chatBase: GEMINI_OPENAI_URL,
    model: () => model,
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "Gemini OpenAI-compat free tier",
  };
};

const cfMember = (): PoolMember | null => {
  const account = cfAccountId();
  const key = cfApiToken();
  if (!account || !key) return null;
  return {
    id: "cloudflare",
    chatBase: CF_AI_URL(account),
    model: () => cfModel(),
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "Cloudflare Workers AI (10k neurons/day)",
  };
};

const modelscopeMember = (): PoolMember | null => {
  const key = modelscopeApiKey();
  if (!key) return null;
  return {
    id: "modelscope",
    chatBase: MODELSCOPE_URL,
    model: () => modelscopeModel(),
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "ModelScope free (2000 calls/day)",
  };
};

/** Member dau tien = endpoint PRIMARY of caller (env LLM_URL / panel / default
 *  OpenRouter) — giu nguyen uu tien cau hinh nguoi dung; cac member after only
 *  kich hoat when has key. Tra ve mang kem co isPrimary cho member dau. */
export interface PoolCandidate extends PoolMember {
  isPrimary?: boolean;
}

/** Alternate loopback base for the same service (127.0.0.1:8888 ↔ localhost:8888).
 *  Returns null for non-loopback hosts. Port + path are preserved. */
export function loopbackTwinBase(chatBase: string): string | null {
  try {
    const u = new URL(chatBase);
    const h = u.hostname.toLowerCase();
    if (h === "127.0.0.8") u.hostname = "localhost";
    else if (h === "localhost" || h === "127.0.0.1") u.hostname = h; // no dead 127.0.0.8 twin
    else return null;
    // hostname assignment keeps port/path; strip trailing slash consistency
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

export function poolChatMembers(primary: { chatBase: string; model: string; apiKey: string; flavor: PoolFlavor } | null): PoolCandidate[] {
  // PRIMARY-ONLY khi LLM_URL la LiteLLM :8888 — pool tu loai hoac fallback
  // (zai/gemini trong config.yaml). Khong nem member direct (groq/openrouter/...)
  // vao duong review — chung canh tranh quota va gay 402/429 ao.
  if (primary && primary.chatBase && primary.chatBase.includes("8888")) {
    return [{ id: "primary", chatBase: primary.chatBase, model: () => primary.model, apiKey: () => primary.apiKey, flavor: primary.flavor, schemaSupport: false, label: "api-pool 8888", isPrimary: true }];
  }
  // LITELLM POOL ONLY — no built-in pool, no other direct LLM provider.
  // Enabled via LLM_POOL_MODE=litellm; remove the line to fall back to the
  // built-in multi-provider pool.
  if (process.env.LLM_POOL_MODE === "litellm" && primary?.chatBase) {
    // The LiteLLM proxy runs as an INDEPENDENT service (owner confirmed 05/12:
    // pool = LiteLLM, model alias "pool-chat"). This is the only mode in use —
    // still keep the loopback twin: if LiteLLM binds 127.0.0.1 while the
    // default/cfg says 127.0.0.8 (or vice versa) the twin saves the gate
    // instead of dying silently like the 04/12 incident.
    const litellmMembers: PoolCandidate[] = [{ id: "primary", chatBase: primary.chatBase, model: () => primary.model, apiKey: () => primary.apiKey, flavor: primary.flavor, schemaSupport: false, label: "primary LiteLLM pool", isPrimary: true }];
    const litellmTwin = loopbackTwinBase(primary.chatBase);
    if (litellmTwin) {
      litellmMembers.push({ id: "primary-twin", chatBase: litellmTwin, model: () => primary.model, apiKey: () => primary.apiKey, flavor: primary.flavor, schemaSupport: false, label: "LiteLLM loopback twin (127.0.0.8 ↔ localhost)" });
    }
    return litellmMembers;
  }
  const list: PoolCandidate[] = [];
  if (primary && primary.chatBase) {
    list.push({
      id: "primary",
      chatBase: primary.chatBase,
      model: () => primary.model,
      apiKey: () => primary.apiKey,
      flavor: primary.flavor,
      schemaSupport: primary.flavor === "plain" ? false : true,
      label: "primary endpoint (LLM_URL/panel)",
      isPrimary: true,
      // primary openrouter duplicates the "openrouter" member below → deduped by the caller
      ...(primary.flavor === "openrouter" ? { extraHeaders: () => ({ "HTTP-Referer": "https://elliot.local", "X-Title": "Elliot" }) } : {}),
    });
    // Loopback twin — 0.3.56: real 04/12 incident — flipping the default
    // 127.0.0.1:8888 ↔ localhost:8888 killed the pool because the llama/pool
    // service bound EXACTLY ONE loopback address. Add a twin member for the
    // other loopback address (same port/path/model): whichever bind works, the
    // gate stays alive.
    const twin = loopbackTwinBase(primary.chatBase);
    if (twin && primary.flavor !== "openrouter") {
      list.push({
        id: "primary-twin",
        chatBase: twin,
        model: () => primary.model,
        apiKey: () => primary.apiKey,
        flavor: primary.flavor,
        schemaSupport: primary.flavor === "plain" ? false : true,
        label: "primary loopback twin (127.0.0.8 ↔ localhost)",
      });
    }
    if (primary.flavor === "openrouter" && !primary.apiKey) {
      // primary chinh is OpenRouter default but KHONG has key → skip, khoi mat
      // thoi gian cho 401; pool member openrouter also not enter (not key).
      list.pop();
    }
  }
  const or = openRouterMember();
  // dedupe: primary is openrouter (same base) then member openrouter is chinh no
  if (or && !list.some((m) => m.chatBase.includes("openrouter.ai"))) list.push(or);
  const gm = [groqMember(), zaiMember(), geminiChatMember(), cfMember(), modelscopeMember()];
  for (const m of gm) if (m) list.push(m);
  return list;
}

// ─── Router chinh ────────────────────────────────────────────────────────────

export interface PoolResult {
  /** true = has Response 200 (member already write nhan served) */
  ok: boolean;
  /** Response 200 of member win cuoc */
  res?: Response;
  /** member already phuc vu call this */
  member?: string;
  /** model served the request */
  model?: string;
  /** id cac member already thu (theo thu tu) — cho log/debug */
  tried: string[];
  /** compact provider failures before a successful fallback */
  fallbacks?: string[];
  /** when ok=false: HTTP status of member cuoi same (undefined = dead mang/timeout) */
  status?: number;
  /** when ok=false: body snippet ≤240 ky tu of member cuoi (nhan dien 429 ngay) */
  bodySnippet?: string;
  /** when ok=false: error cuoi same thuoc loai nao — caller dung to map detail
   *  giu semantics old (timeout → "timeout", network → "error", http → "http-N") */
  lastKind?: "timeout" | "network" | "http";
  /** when ok=false: ly do tong hop */
  detail?: string;
}

const SNIPPET_MAX = 240;

export async function chatWithPool(
  task: ChatTask,
  opts: {
    primary?: { chatBase: string; model: string; apiKey: string; flavor: PoolFlavor } | null;
    timeoutMs?: number;
    /** Bound the entire provider/fallback sequence (entry reviews use 10s). */
    totalTimeoutMs?: number;
    /** Prefer the configured fast chat providers for time-sensitive verdicts. */
    preferFast?: boolean;
    /** retry schema above member current when nhan 400 (only member ho tro) */
    schemaRetry?: boolean;
    /** autopsy: thu has schema before, 400 then thu lai not schema */
    schemaFirst?: boolean;
  } = {},
): Promise<PoolResult> {
  const members = poolChatMembers(opts.primary ?? null);
  if (opts.preferFast) {
    members.sort((a, b) => poolProviderPriority(a.id) - poolProviderPriority(b.id));
  }
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const deadline = opts.totalTimeoutMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + Math.max(1, opts.totalTimeoutMs);
  const tried: string[] = [];
  const fallbacks: string[] = [];
  let lastStatus: number | undefined;
  let lastBody = "";
  let lastMember = "";
  let lastKind: "timeout" | "network" | "http" | undefined;

  for (const m of members) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      lastKind = "timeout";
      break;
    }
    if (inCooldown(m.id)) {
      tried.push(`${m.id}:cooldown`);
      fallbacks.push(`${m.id}-cooldown`);
      continue;
    }
    tried.push(m.id);
    const attempt = async (withSchema: boolean): Promise<Response> => {
      const requestTimeoutMs = Math.max(1, Math.min(timeoutMs, deadline - Date.now()));
      return fetch(`${m.chatBase}/chat/completions`, {
        method: "POST",
        headers: memberHeaders(m),
        signal: AbortSignal.timeout(requestTimeoutMs),
        body: JSON.stringify(buildChatBody(m, task, withSchema)),
      });
    };
    try {
      const firstWithSchema = !!opts.schemaFirst && !!task.schema && !!m.schemaSupport;
      let res = await attempt(firstWithSchema);
      // 400 → thu correct mot lan voi json_schema (cuu model tra JSON chat), nhu
      // nhanh llama old; member not ho tro schema then skip luon.
      if (res.status === 400 && opts.schemaRetry && m.schemaSupport && task.schema) {
        res = await attempt(!firstWithSchema);
      }
      if (res.ok) {
        markOk(m.id);
        if (m.id !== "primary") console.log(`[llm-pool] served by ${m.id} (${m.model()})`);
        return { ok: true, res, member: m.id, model: m.model(), tried, fallbacks };
      }
      lastStatus = res.status;
      lastMember = m.id;
      lastBody = (await res.text().catch(() => "")).slice(0, SNIPPET_MAX);
      lastKind = "http";
      fallbacks.push(`${m.id}-${res.status}`);
      if (res.status === 429) {
        const s = st(m.id);
        const ms = cooldownFor429(res.status, res.headers.get("retry-after"), lastBody, s.failStreak + 1);
        markFail(m.id, ms, `429 (${Math.round(ms / 1000)}s cooldown)`);
        console.log(`[llm-pool] ${m.id} 429 -> cooldown ${Math.round(ms / 1000)}s`);
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        markFail(m.id, COOLDOWN_MAX_MS, `http-${res.status} auth`);
        console.log(`[llm-pool] ${m.id} ${res.status} auth -> cooldown 6h`);
        continue;
      }
      if (res.status === 404) {
        markFail(m.id, 3600_000, "http-404 model");
        console.log(`[llm-pool] ${m.id} 404 model -> cooldown 1h`);
        continue;
      }
      if (res.status >= 500 || res.status === 408) {
        markFail(m.id, HEALTH_COOLDOWN_MS, `http-${res.status} server`);
        console.log(`[llm-pool] ${m.id} ${res.status} health cooldown 30s`);
        continue;
      }
      // 400/422/…: member this not an payload — cooldown dai, chuyen member
      markFail(m.id, 1800_000, `http-${res.status}`);
      console.log(`[llm-pool] ${m.id} ${res.status} -> cooldown 30m`);
      continue;
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      lastStatus = undefined;
      lastBody = "";
      lastMember = m.id;
      lastKind = timedOut ? "timeout" : "network";
      fallbacks.push(`${m.id}-${lastKind}`);
      markFail(m.id, HEALTH_COOLDOWN_MS, timedOut ? "timeout" : "network");
      console.log(`[llm-pool] ${m.id} ${timedOut ? "timeout" : "network"} health cooldown 30s`);
      continue;
    }
  }
  if (!lastKind) {
    // Toan pool in progress cooldown — luot this not member nao is thu: suy kind
    // tu lastError already write of member dau tien to caller map detail correct
    // semantics old (dead llama → "error", llama slow → "timeout", 429 → "http").
    for (const t of tried) {
      const s = poolState.get(t.replace(":cooldown", ""));
      if (!s?.lastError) continue;
      if (s.lastError.startsWith("timeout")) { lastKind = "timeout"; break; }
      if (s.lastError.startsWith("network")) { lastKind = "network"; break; }
      lastKind = "http";
      break;
    }
  }
  return {
    ok: false,
    tried,
    fallbacks,
    ...(lastStatus !== undefined ? { status: lastStatus } : {}),
    ...(lastBody ? { bodySnippet: lastBody } : {}),
    ...(lastKind ? { lastKind } : {}),
    detail: `pool exhausted${lastMember ? ` (last: ${lastMember})` : ""}${lastStatus !== undefined ? ` http-${lastStatus}` : ""}`,
  };
}

// ─── Status cho route debug / log ────────────────────────────────────────────

export function llmPoolStatus(now = Date.now()): { id: string; cooldownMsLeft: number; failStreak: number; lastError: string; served: number }[] {
  return [...poolState.entries()].map(([id, s]) => ({
    id,
    cooldownMsLeft: Math.max(0, s.cooldownUntil - now),
    failStreak: s.failStreak,
    lastError: s.lastError,
    served: s.served,
  }));
}
