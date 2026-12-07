// ─── LLM risk officer — optional local the LLM pool veto layer ───────────────
//
// Browser-side client for an OpenAI-compatible endpoint (the LLM pool). After
// the XGBoost scan picks the best tradeable combo, the local LLM reviews the
// setup against a strict risk rubric and returns a JSON verdict. Design rules:
//   • fail-closed — any failure (pool exhausted, timeout, bad JSON) resolves null
//     and the engine blocks the entry
//   • temperature 0 + JSON-schema-constrained output → deterministic verdicts
//   • one short call per cycle, only for the candidate about to be entered

// Hang LLM live o ./params — MOT nguon config; re-export cho autotrade/cho old.
// feeRoi (0.2.78) also tu ./params: prompt fee_check must dung CHINH cong thuc
// settlement to LLM thay correct so trade will ganh — import autotrade o here will tao
// vong (autotrade already import llm).
import { FEE_PCT, LLM_MODEL_DEFAULT, LLM_TIMEOUT_MS, LLM_URL_DEFAULT, feeRoi, pval } from "./params";
export { LLM_MODEL_DEFAULT, LLM_TIMEOUT_MS, LLM_URL_DEFAULT } from "./params";
import {
  chatWithPool,
  llmPoolStatus,
  poolChatMembers,
  poolFlavorForUrl,
  poolProviderPriority,
  type PoolFlavor,
  type PoolResult,
} from "./llm-pool";

export const LLM_VERDICT_TIMEOUT_MS = 60_000;

// OFFICERGATE — score floor for the pre-LLM officer gate, synced from the
// engine each cycleTick via setOfficerMinScore(). Fallback order: env
// OFFICER_GATE_MIN, then 55 (legacy) until the engine pushes a value.
let officerMinScore = pval("OFFICER_GATE_MIN", 55);
export function setOfficerMinScore(v: number): void {
  if (Number.isFinite(v) && v > 0) officerMinScore = Math.round(v);
}
const VERDICT_CACHE_TTL_MS = 15 * 60_000;
const verdictCache = new Map<string, { verdict: LlmVerdict; expiresAt: number }>();
export function resetLlmVerdictCacheForTest(): void {
  verdictCache.clear();
}

export interface LlmSetup {
  sessionOpen?: string;
  sessionOverlap?: number;
  sessionBullPct?: number;
  sessionDriftPct?: number;
  sessionAgeMin?: number;
  sessionDetail?: string;
  universeBreadth?: number;
  universeContext?: string;
  btcRegime?: string;
  universeScore?: number;
  quoteVolume7d?: number;
  volScore?: number;
  symbol: string;
  interval: string;
  side: "LONG" | "SHORT";
  entryPrice?: number;
  /** P(close H bars ahead > close now) from the trained model */
  prob: number;
  /** |2p−1| — how decisively the model leans */
  confidence: number;
  /** validation AUC of the run that produced the signal */
  auc: number;
  /** validation accuracy % of the run */
  acc: number;
  slPct: number;
  tpPct: number;
  atrPct?: number;
  noisePct?: number;
  regime?: string;
  slNeededPct?: number;
  slParamPct?: number;
  cGate?: "PASS" | "failOpen" | "no_signal" | "not_applicable";
  dcaOpen?: boolean;
  klinesStatus?: "fresh" | "stale" | "unavailable_503";
  poolProvider?: string;
  leverage: number;
  /** equity share staked on the trade, % */
  stakePct: number;
  /** forward horizon in bars */
  horizon: number;
  /** training rows used by the run */
  samples: number;
  /** score of combo in scan — cho LLM thay combo nam o where voi nguong engine */
  score?: number;
  /** setup already qua gate engine (minAuc/minAcc/minScore) not yet — false = engine
   *  will KHONG tu trade combo this (only nut "Duyet thu" gui to user so sanh) */
  gatePassed?: boolean;
  /** track record of bot (optional, EN, 1 dong) — "31W/19L · win rate 62% · net
   *  +12.4% ROI (50 paper trades)". Cho LLM thay bot in progress van hanh RA SAO, not
   *  only metrics of mot run don le — decrease kieu skip may moc "too few samples"
   *  when track record that in progress tot. Engine tu dien tu st.stats. */
  track?: string;
  /** Bai hoc giai phau (autopsy) cac trade DA DONG of chinh cap this — engine
   *  tu nap toi da 5 bai gan most (each bai ≤ 440 ky tu, kem ket qua that).
   *  Day is vong "hieu tai why loss/tai why win → phan doan tot hon": prompt
   *  duyet trade new not only nhin metrics train that con nhin hau qua that. */
  lessons?: string[];
  /** Bai hoc giai phau RIENG cho cac trade DA DONG BANG FLIP (exitKind="flip")
   *  of chinh cap this — only has when in progress duyet lat chieu (tryFlip). Tach khoi
   *  `lessons` to LLM thay ro hau qua of FLIP cu the (vd "4/5 flip gan here loss
   *  because whipsaw 1h") thay because is pha loang boi entry wins/losses. Vang mat = here
   *  is review entry thuong, not must review flip. */
  flipLessons?: string[];
  /** champion–challenger: best-ever val AUC of cap symbol×interval this qua
   *  toan bo lich su train (DB). Cho LLM thay model HIEN TAI in progress dung gan hay
   *  xa dinh tot most tung reach — model thoai hoa du not yet cham nguong regressed
   *  still need ra soat. 0/not gui = not yet has lich su train cho cap this. */
  champAuc?: number;
  /** best-ever val ACC % di kem champion above */
  champAcc?: number;
}

export interface LlmVerdict {
  verdict: "go" | "skip";
  confidence: number;
  reasons: string[];
  ms: number;
}

/** strip a trailing slash and a pasted "/v1" so both URL forms work */
const baseOf = (url: string): string =>
  url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "");

/** optional bearer auth — dat LLM_API_KEY in .env when the LLM pool chay
 *  voi --api-key (bat buoc if llama nam after tunnel/internet, not kip thoi
 *  then ai biet URL also goi is model of ban) */
export const llmApiKey = (): string => process.env.LLM_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim() || "";
// Groq backup when OpenRouter 429
export const GROQ_URL = "https://api.groq.com/openai/v1";
export const groqApiKey = (): string => process.env.GROQ_API?.trim() || process.env.GROQ_API_KEY?.trim() || "";
export const groqModel = (): string => process.env.GROQ_MODEL?.trim() || "qwen/qwen3.8-27b";
export const groqHeaders = (): Record<string,string> => groqApiKey() ? { Authorization: `Bearer ${groqApiKey()}` } : {};
export const llmApiKeyFor = (url: string): string => url.includes("openrouter.ai") ? (process.env.OPENROUTER_API_KEY?.trim() || process.env.LLM_API_KEY?.trim() || "") : (process.env.LLM_API_KEY?.trim() || "");

/** Spec member PRIMARY cho pool — endpoint nguoi dung cau hinh (env LLM_URL /
 *  panel / default OpenRouter). chatBase is phan dung before "/chat/completions"
 *  (tai dung correct nhu caller old: baseOf(url) + "/v1"), flavor quyet dinh field
 *  no-think kem theo (llama → chat_template_kwargs, openrouter → reasoning). */
export const poolPrimary = (url: string, modelId: string): { chatBase: string; model: string; apiKey: string; flavor: PoolFlavor } => ({
  chatBase: `${baseOf(url)}/v1`,
  model: modelId,
  apiKey: llmApiKeyFor(url),
  flavor: poolFlavorForUrl(url, process.env.LLM_POOL_MODE === "litellm"),
});
export const openRouterEndpoint = (): { url: string; model: string } | null => {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) return null;
  return { url: "https://openrouter.ai/api/v1", model: process.env.OPENROUTER_MODEL?.trim() || "nvidia/nemotron-3-ultra-550b-a55b:free" };
};
const jsonHeaders = (url?: string): Record<string, string> => {
  const key = url ? llmApiKeyFor(url) : llmApiKey();
  return {
    "Content-Type": "application/json",
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...(url?.includes("openrouter.ai") ? { "HTTP-Referer": "https://elliot.local", "X-Title": "Elliot" } : {}),
  };
};
// export cho autopsy.ts dung same mot bo header (Bearer + Content-Type) —
// moi duong goi llama must di qua mot cho to not quen api-key.
export const llmJsonHeaders = jsonHeaders;
// export bien change URL chuan (skip duoi / and /v1) cho caller outside.
export const llmBaseOf = baseOf;

/** endpoint tu ENV — LLM_URL/LLM_MODEL is ten chuan; LLAMA_SERVER_URL/
 *  LLAMA_SERVER_MODEL is BI DANH is chap nhan (ten tu nhien when cau hinh
 *  the LLM pool, already has nguoi dung dat in .env). Moi duong goi llama
 *  (route review/test, badge /ai) DEU di qua helper this to thu tu uu tien
 *  env → cfg → default thong most mot cho.
 *  Tra ve "" when not set — caller tu roi ve cfg engine / default. */

// Serialize chat completions — a single the LLM pool queues badly when
// review + autopsy + stats-dive fire together; stacked 90s timeouts look like
// "unreachable" even when /health is fine.
let llmChain: Promise<unknown> = Promise.resolve();
function withLlmLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = llmChain.then(fn, fn);
  llmChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function llmEnvEndpoint(): { url: string; model: string } {
  return {
    url: process.env.LLM_URL?.trim() || process.env.LLAMA_SERVER_URL?.trim() || "",
    model: process.env.LLM_MODEL?.trim() || process.env.LLAMA_SERVER_MODEL?.trim() || "",
  };
}

/** Unified endpoint for every LLM call (ping, review, autopsy, test).
 *  Priority: ENV → explicit override → default. Keeps /ai badge and engine
 *  on the same URL so "Connected" cannot lie about the review path. */
export function resolveLlmEndpoint(override?: { url?: string; model?: string }): {
  url: string;
  model: string;
  source: "env" | "cfg" | "default";
} {
  const env = llmEnvEndpoint();
  if (env.url) {
    return {
      url: env.url,
      model: env.model || override?.model || LLM_MODEL_DEFAULT,
      source: "env",
    };
  }
  if (override?.url && /^https?:\/\/\S{3,120}$/.test(override.url)) {
    return {
      url: override.url,
      model: override.model || LLM_MODEL_DEFAULT,
      source: "cfg",
    };
  }
  return { url: LLM_URL_DEFAULT, model: override?.model || LLM_MODEL_DEFAULT, source: "default" };
}

/** Pick a real model id from /v1/models when the user left "local". */
export async function resolveLlmModel(url: string, preferred: string): Promise<string> {
  const want = (preferred || "").trim();
  if (want && want.toLowerCase() !== "local") return want.slice(0, 80);
  try {
    const base = baseOf(url);
    const res = await fetch(`${base}/v1/models`, {
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
      headers: llmApiKey() ? { Authorization: `Bearer ${llmApiKey()}` } : {},
    });
    if (!res.ok) return want || LLM_MODEL_DEFAULT;
    const j = (await res.json()) as { data?: { id?: string }[] };
    const id = j.data?.[0]?.id;
    return (typeof id === "string" && id ? id : want || LLM_MODEL_DEFAULT).slice(0, 80);
  } catch {
    return want || LLM_MODEL_DEFAULT;
  }
}



/** Chi tiet error ping LLM cho badge /ai thay because only "NOT reachable · 2ms" —
 *  map error fetch of Node sang ma ngan to nhan dien nguyen nhan tu xa:
 *  ENOTFOUND = DNS not yet tro (tunnel not yet `route dns`), ECONNREFUSED = not
 *  gi nghe o cong that, ECONNRESET/CERT_* = TLS/tunnel dead, timeout = server
 *  not tra loi in ngan sach. Error HTTP (401/404) not qua ham this —
 *  pingLlm tu gan "health http-<code>" / "models http-<code>". */
export function pingFailureDetail(e: unknown): string {
  if (e instanceof Error) {
    if (e.name === "TimeoutError" || e.name === "AbortError") return "timeout";
    const cause = (e as Error & { cause?: { code?: string } }).cause;
    if (cause?.code) return cause.code;
  }
  return "error";
}

const SYSTEM_PROMPT = [
  "You are the risk-control officer of a crypto futures paper-trading bot.",
  "A gradient-boosted tree model picked a setup. Review it against the rubric and reply with ONLY one JSON object:",
  '{"verdict":"go"|"skip","confidence":0..1,"reasons":["..."]}',
  "Hard safety rules: SL needed above its configured parameter => skip; C gate failOpen => ALLOW with warning (no data, fail-open true - do not skip). C no_signal is PASS; stale/unavailable klines => skip and wait; DCA already open for this coin => skip; do not approve when the provider pool has no healthy provider.",
  "Market context (session + universe) is ground truth like checks: if session is dead hours (Asia 02:00-06:00 VN, low volume) + breadth <40% + BTC chop/range + score below the engine gate threshold, prefer skip (advisory, not hard). If BTC trend_down, MUST skip LONG alt. If breadth >65% + BTC trend_up, LONG gets +confidence. If scan shows >30 candidates passing gate at once, it is FOMO crowded - MUST demand prob>=0.62 and a score clearly above the gate threshold, else skip.",
  "Skip only when: liquidation would be hit before the SL, round-trip fees invert the payoff, or the stake is oversized. Do NOT skip just for modest AUC/ACC or session affinity: the engine gate already checked them.",
  "OFFICER GATE PASS: if the checks block shows gate_check NOT passed (score below the engine gate threshold) => MUST skip, even if all other checks pass. gate_check is the single source of truth for the score threshold — never invent or recompute a number for it.",
  "Approve otherwise. Max 3 reasons, each under 90 characters, English, no markdown.",
  // Anti-hallucination rule: the checks block in the user prompt is ground truth; the model must not contradict it.
  "The user prompt ends with a checks block computed by code (rr_check / fee_check / coinflip_check / liq_check / gate_check / sample_base) — treat it as ground truth: never contradict it, never recompute it.",
  "If none of the skip conditions applies against the checks block, verdict MUST be 'go' — do not invent extra skip conditions.",
  "Hard rules: never describe a strong val_acc/val_auc as near or barely above coin flip (coinflip_check has already judged it); never call R:R 'inconsistent' (rr_check already proved tp/sl match); never claim fees are unaccounted (fee_check already nets them into the ROI figures); never cite numbers absent from the prompt.",
  "Every reason MUST quote the exact field=value it relies on; vague reasons are invalid. A reason contradicting the checks block is invalid.",
  // recent_lessons are the bot's REAL outcomes (autopsies of closed trades) — operational evidence
  // van hanh chu not must only dan; not is nhai lai nguyen van lam reason.
  "recent_lessons, when present, are post-mortems of this bot's own closed trades on this pair — treat them as operational evidence when weighing the setup, but do not copy them verbatim into reasons.",
].join(" ");

const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["go", "skip"] },
    confidence: { type: "number" },
    reasons: { type: "array", items: { type: "string" } },
  },
  required: ["verdict", "confidence", "reasons"],
};

/**
 * Browser-side entry point — posts the setup to the SAME-ORIGIN /api/llm/review
 * route and the server talks to the the LLM pool. This keeps the LLM call out
 * of the browser entirely (no mixed-content, no CORS) while the UI stays
 * silent: no toggle, no inputs, the risk officer simply runs in the backend.
 * Returns null on ANY failure; the engine's gate treats it as NO-GO.
 */
export async function llmReviewViaApi(
  url: string,
  model: string,
  s: LlmSetup,
): Promise<LlmVerdict | null> {
  try {
    const res = await fetch("/api/llm/review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(LLM_VERDICT_TIMEOUT_MS + 2_000),
      body: JSON.stringify({ url, model, setup: s }),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as Partial<LlmVerdict> & { verdict?: string | null };
    if (j.verdict !== "go" && j.verdict !== "skip") return null;
    return {
      verdict: j.verdict,
      confidence: typeof j.confidence === "number" ? j.confidence : 0.5,
      reasons: Array.isArray(j.reasons) ? j.reasons.slice(0, 10) : [],
      ms: typeof j.ms === "number" ? j.ms : 0,
    };
  } catch {
    return null;
  }
}

/** Bang phut of each khung klines — quy so mau exit so ngay to LLM cam nhan quy mo
 *  du lieu that (288 mau 15m ≈ 3 ngay, not must "vai thang"). */
export const TF_MINUTES: Record<string, number> = {
  "1m": 1,
  "3m": 3,
  "5m": 5,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "2h": 120,
  "4h": 240,
  "6h": 360,
  "8h": 480,
  "12h": 720,
  "1d": 1440,
};

/**
 * Prompt user gui cho llama — export cho test (test-llm-factcheck.mts read truc
 * tiep cac dong checks that not need mock server).
 * Khoi "checks" is so lieu DA TINH SAN bang code, chen CUOI prompt:
 *   • rr_check — tp/sl khop rr. rr DUOC DINH NGHIA is tp/sl should not bao gio
 *     lech, but model 7B still hay bia "RR inconsistent" (already gap that).
 *   • fee_check (0.2.78) — phi round-trip theo CHINH cong thuc settlement
 *     (feeRoi: FEE_PCT × lev × 2): ty trong phi so voi tp ROI and ROI tai
 *     SL/TP SAU PHI. 0.2.77 ROI chot already tru phi but prompt still dua so
 *     GROSS — LLM duyet payoff that not biet ×10 sl 0.3/tp 0.4 that exit is
 *     net −4.0/+3.0 (rr 1:1.33 thanh 1:0.75 after phi). FEE_PCT = 0 → not
 *     dong nao (off sach, prompt y het before 0.2.77).
 *   • coinflip_check — acc/auc cach coin-flip bao nhieu diem, dieu kien skip
 *     "barely above coin flip" ap dung hay not — cham san to model not
 *     muon rubric coin-flip cho so lieu MANH (error that: "val_acc=78.1% is
 *     above 50%" lam ly do skip — 78.1% is +28.1 diem, manh ro).
 *   • liq_check — liquidation cach SL bao nhieu lan: < 1x is liq NAM TRONG
 *     stop (dead before stop), < 2x is SL dat sat liq — dieu kien skip that.
 *   • gate_check — combo has qua nguong engine not (when caller gui score).
 *   • sample_base — quy mo du lieu quy exit ngay to model do not tuong 288 mau
 *     is "vai thang", and do not bao "too few" mot cach mo ho.
 * System prompt cam model mau thuan khoi this; factCheckReasons() gan co ly
 * do nao still trai so lieu.
 */
export function setupPrompt(s: LlmSetup): string {
  const rr = s.slPct > 0 ? s.tpPct / s.slPct : 0;
  const liqPct = s.leverage > 1 ? 100 / s.leverage : 100;
  const tfMin = TF_MINUTES[s.interval] ?? 0;
  const days = tfMin > 0 ? (s.samples * tfMin) / 1440 : 0;
  // ── phi (0.2.78) — CHINH cong thuc settlement (feeRoi tu ./params) ──
  // f = %/ben runtime; feeRt = muc ROI round-trip trade this will ganh when chot.
  // Ti le phi/tp KHONG phu thuoc don bay (ca hai same × lev) — van de is
  // khoang cach GIA tp too hep so voi 2×FEE_PCT (SL/TP dong 5m ATR low).
  const f = Number(pval("FEE_PCT", FEE_PCT));
  const feeRt = feeRoi(s.leverage, 2);
  const tpRoi = s.tpPct * s.leverage;
  const slRoi = Math.abs(s.slPct) * s.leverage;
  const netTp = tpRoi - feeRt; // ROI tai tp SAU PHI
  const netSl = slRoi + feeRt; // do large lo tai SL SAU PHI
  const feeShare = tpRoi > 0 ? (feeRt / tpRoi) * 100 : 100;
  // duoi risk line — only when phi bat: FEE_PCT 0 → risk line y het 0.2.77
  const feeSeg =
    feeRt > 0 && rr > 0
      ? ` · fees 2x${f.toFixed(2)}%/side = ${feeRt.toFixed(2)}% ROI -> net: sl -${netSl.toFixed(2)}% / tp ${netTp >= 0 ? "+" : ""}${netTp.toFixed(2)}% ROI (${
          netTp > 0 ? `net rr 1:${(netTp / netSl).toFixed(2)}` : "payoff inverted by fees — see fee_check"
        })`
      : "";
  // fee_check — verdict cham san: INVERTED (phi ≥ tp) > over HALF > NOT
  // payoff-inverting. Model only is trich, not is tu compute lai.
  const feeLine =
    feeRt > 0 && rr > 0
      ? netTp <= 0
        ? `fee_check: round-trip fees 2x${f.toFixed(2)}%/side = ${feeRt.toFixed(2)}% ROI at x${s.leverage} EXCEED the tp ROI ${tpRoi.toFixed(2)}% — payoff INVERTED by fees (net tp ${netTp.toFixed(2)}%)`
        : `fee_check: round-trip fees 2x${f.toFixed(2)}%/side = ${feeRt.toFixed(2)}% ROI at x${s.leverage} — consumes ${feeShare.toFixed(2)}% of the tp ROI ${tpRoi.toFixed(2)}% (net tp +${netTp.toFixed(2)}%) — ${
            feeShare >= 50 ? "over HALF the target goes to fees" : "NOT payoff-inverting"
          }`
      : null;
  // coinflip_check — dieu kien skip "barely above coin flip" is CHAM SAN:
  // acc/auc cach coin-flip bao nhieu diem. Error that gap o model 7B: muon
  // rubric coin-flip cho mot so lieu MANH ("val_acc=78.1% is above 50%" lam
  // ly do skip). Cham san to model not con cho dien.
  const accNotBarely = s.acc >= 60;
  const aucNotBarely = s.auc >= 0.6;
  const coinflipLine = `coinflip_check: val_acc=${s.acc.toFixed(2)}% (+${(s.acc - 50).toFixed(2)} pts, ${accNotBarely ? "not barely" : "barely"}) · val_auc=${s.auc.toFixed(2)} (+${(s.auc - 0.5).toFixed(2)}${aucNotBarely ? ", not barely" : ", barely"}) — the "barely above coin flip" skip condition ${accNotBarely && aucNotBarely ? "does NOT apply" : "MAY apply"}`;
  // liq_check — liquidation cach SL bao nhieu lan: x20 → liq 5% vs SL 1.2% is
  // 4.2x (an toan — SL luon khop before liq). Ratio < 2x = SL dat sat liq
  // (gap gia xuyen SL → liq still xay exit); ratio < 1 = liq NAM TRONG stop —
  // chac chan dead before stop. Ca hai is dieu kien skip that theo rubric.
  const liqRatio = s.slPct > 0 ? liqPct / s.slPct : 99;
  const liqLine =
    liqRatio < 1
      ? `liq_check: liquidation ${liqPct.toFixed(2)}% is INSIDE the SL ${s.slPct.toFixed(2)}% (liq hits first) — dangerously close`
      : liqRatio < 2
        ? `liq_check: liquidation ${liqPct.toFixed(2)}% is only ${liqRatio.toFixed(2)}x beyond the SL ${s.slPct.toFixed(2)}% — dangerously close`
        : `liq_check: liquidation ${liqPct.toFixed(2)}% is ${liqRatio.toFixed(2)}x beyond the SL ${s.slPct.toFixed(2)}% — NOT dangerously close`;
  const sessionLine = s.sessionOpen ? `session: open=${s.sessionOpen} overlap=${s.sessionOverlap ?? 0} age=${s.sessionAgeMin != null ? Math.round(s.sessionAgeMin) + "m" : "n/a"} pairBullPct=${s.sessionBullPct != null ? s.sessionBullPct.toFixed(2) + "%" : "n/a"} pairDrift=${s.sessionDriftPct != null ? s.sessionDriftPct.toFixed(2) + "%" : "n/a"}${s.sessionDetail ? " " + s.sessionDetail : ""}` : "";
  const marketLine = (s.universeBreadth != null || s.btcRegime || s.universeContext) ? `market: breadth=${s.universeBreadth != null ? s.universeBreadth.toFixed(1) + "%" : "n/a"} btc=${s.btcRegime ?? "n/a"}${s.universeContext ? " " + s.universeContext : ""}` : "";
  const universeLine = s.universeScore != null ? `universe: score=${s.universeScore.toFixed(3)} vol7d=${s.quoteVolume7d ?? 0} volScore=${s.volScore != null ? s.volScore.toFixed(3) : "n/a"}` : "";
  const contextLine = [
    `entry=${s.entryPrice != null ? s.entryPrice : "n/a"}`,
    `atr=${s.atrPct != null ? `${s.atrPct.toFixed(2)}%` : "n/a"}`,
    `noise=${s.noisePct != null ? `${s.noisePct.toFixed(2)}%` : "n/a"}`,
    `regime=${s.regime ?? s.btcRegime ?? "n/a"}`,
    `C=${s.cGate ?? "not_applicable"}`,
    `dcaOpen=${s.dcaOpen === true}`,
    `klines=${s.klinesStatus ?? "unknown"}`,
    `pool=${s.poolProvider ?? "unknown"}`,
  ].join(" ");
  return [
    `pair=${s.symbol} tf=${s.interval} side=${s.side}`,
    `model_quality: prob=${s.prob.toFixed(2)} confidence=${s.confidence.toFixed(2)} val_auc=${s.auc.toFixed(2)} val_acc=${s.acc.toFixed(2)}% train_samples=${s.samples} horizon=${s.horizon}bars`,
    `risk: leverage=x${s.leverage} (liquidation at ${liqPct.toFixed(2)}% adverse) stake=${s.stakePct}%equity sl=${s.slPct.toFixed(2)}%price tp=${s.tpPct.toFixed(2)}%price rr=1:${rr.toFixed(2)}${feeSeg}`,
    `live_context: ${contextLine}`,
    ...(s.slNeededPct != null && s.slParamPct != null
      ? [`sl_param_check: required=${s.slNeededPct.toFixed(2)}% param=${s.slParamPct.toFixed(2)}% -> ${s.slNeededPct > s.slParamPct ? "NO-GO; do not widen SL or DCA" : "within parameter"}`]
      : []),
    ...(sessionLine ? [sessionLine] : []),
    ...(marketLine ? [marketLine] : []),
    ...(universeLine ? [universeLine] : []),
    // ── khoi checks: compute san bang code — system prompt cam model mau thuan ──
    "checks (pre-computed by code — treat as ground truth, do NOT recompute or contradict):",
    ...(rr > 0
      ? [`rr_check: tp/sl = ${rr.toFixed(2)} -> matches rr=1:${rr.toFixed(2)} above -> CONSISTENT`]
      : []),
    ...(feeLine ? [feeLine] : []),
    coinflipLine,
    liqLine,
    ...(typeof s.score === "number"
      ? [
          s.gatePassed
            ? `gate_check: engine gate PASSED (score ${s.score.toFixed(2)})`
            : `gate_check: engine gate NOT passed (score ${s.score.toFixed(2)}) — engine would NOT auto-trade this combo`,
        ]
      : []),
    `sample_base: ${s.samples} train rows${days > 0 ? ` ~ ${days.toFixed(2)} days of ${s.interval} candles` : ""}`,
    // champ_check — champion–challenger: model current so voi dinh tot most
    // tung train of cap this. Engine only trade combo KHONG regressed (champ −
    // 0.02) should dong this chu yeu to LLM thay khoang cach toi dinh: model tut
    // gan gioi han then need is xem xet ky hon du gate still cho qua. Not has lich
    // su champion → skip dong, prompt not them noise.
    ...(s.champAuc && s.champAuc > 0
      ? [
          (() => {
            const gap = s.auc - (s.champAuc ?? 0);
            const verdict =
              gap >= 0 ? "AT or ABOVE champion — regression gate passed" : gap >= -0.02 ? "within regression tolerance (<0.02 below)" : "REGRESSED vs champion — engine would skip this combo";
            return `champ_check: best-ever of this pair+tf is val_auc=${(s.champAuc ?? 0).toFixed(2)}/val_acc=${(s.champAcc ?? 0).toFixed(2)}% — current run val_auc=${s.auc.toFixed(2)} (${gap >= 0 ? "+" : ""}${gap.toFixed(2)}) ${verdict}`;
          })(),
        ]
      : []),
    // track record that of bot (if has) — bang chung van hanh, not must metrics train
    ...(s.track ? [`bot_track_record: ${s.track}`] : []),
    // bai hoc giai phau cac closed trade of CHINH cap this (autopsy) — vong
    // hoc: tai why loss/tai why win → phan setup new has bang chung hau qua
    ...(s.lessons && s.lessons.length > 0
      ? [
          "recent_lessons (post-mortems of the bot's own closed trades on this pair — operational evidence, weigh them):",
          ...s.lessons.map((l) => `- ${l}`),
        ]
      : []),
    // bai hoc RIENG cho flip — only has when in progress duyet lat chieu (tryFlip). Tach
    // block to LLM thay here is review flip and hau qua flip cu the of cap this.
    // Vang mat = review entry thuong, not phan ve flip.
    ...(s.flipLessons && s.flipLessons.length > 0
      ? [
          "flip_lessons (post-mortems of THIS PAIR's own FLIP exits — the bot has reversed here before; weigh these heavily when deciding whether flipping again is wise):",
          ...s.flipLessons.map((l) => `- ${l}`),
        ]
      : []),
  ].join("\n");
}

export const LLM_MAX_CTX_TOKENS = 16384;
export const LLM_CHUNK_TOKENS = 12000;
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}
export function splitPromptIntoChunks(prompt: string, maxTokens = LLM_CHUNK_TOKENS): string[] {
  const maxChars = Math.floor(maxTokens * 3.5);
  if (prompt.length <= maxChars) return [prompt];
  const lines = prompt.split("\n");
  const chunks: string[] = [];
  let cur = "";
  for (const line of lines) {
    if ((cur.length + line.length + 1) > maxChars && cur.length > 0) {
      chunks.push(cur);
      cur = line;
    } else {
      cur = cur ? cur + "\n" + line : line;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}
export function buildPromptChunks(s: LlmSetup): string[] {
  const full = setupPrompt(s);
  return splitPromptIntoChunks(full, LLM_CHUNK_TOKENS);
}

/**
 * Kiem cheo ly do of model voi so lieu in setup — gan co enter CUOI ly do
 * wrong thay because im lang cho qua. KHONG lat verdict: skip hop le still skip, only
 * bien ly do gia thanh vo hinh before user (co current thang above /ai).
 * Bon mau error already gap that voi model 7B:
 *   • "RR inconsistent" when rr CHINH LA tp/sl chia nhau (not bao gio lech).
 *   • "val_acc close to 50%" when val_acc=70.8% — muon rubric coin-flip.
 *   • "val_acc=78.1% is above 50%" in verdict skip — so MANH still is quay
 *     thanh ly do skip. Mau this CHI wrong when verdict skip (in verdict go
 *     then is ly do ung ho hop le) → kiem theo huong verdict.
 *   • "fees not accounted" when fee_check (0.2.78) already tru phi enter moi so ROI
 *     in prompt — co when phi in progress bat; FEE_PCT 0 then nhan dinh that correct.
 * Ly do DUNG giu nguyen: "train_samples=288 is small" voi 288 mau is correct
 * (scan only nap KLINE_LIMIT=500 klines) — model still is skip because ly do that.
 */
export function factCheckReasons(reasons: string[], s: LlmSetup, verdict: "go" | "skip"): string[] {
  const rr = s.slPct > 0 ? s.tpPct / s.slPct : 0;
  const feeRt = feeRoi(s.leverage, 2); // same cong thuc settlement — 0 when FEE_PCT off
  return reasons.map((reason) => {
    const low = reason.toLowerCase();
    // bao RR lech in when rr = tp/sl (same cong thuc voi so above prompt) — wrong moi verdict
    if (
      /(rr|r:r|reward).*(inconsist|mismatch|not match|do not match|doesn.t match|wrong)/.test(low) ||
      /(inconsist|mismatch|wrong).*(rr|r:r|reward)/.test(low)
    )
      return `${reason} ⚠ fact-check: tp/sl=${rr.toFixed(2)} = rr 1:${rr.toFixed(2)} — RR is computed, it cannot mismatch`;
    // bao "phi not yet is compute" in when fee_check already tru san enter moi so ROI
    // (0.2.78 — prompt gio mang so net) — wrong moi verdict. Chi co when phi
    // DANG bat: FEE_PCT 0 then nhan dinh "fees not accounted" is DUNG (off).
    if (
      feeRt > 0 &&
      (/(fee|commission)[^.]{0,48}(not accounted|unaccounted|not considered|not included|not factored|ignored|missing)/.test(low) ||
        /(ignore[sd]?|missing|omit(?:ted|s)?)[^.]{0,24}(fee|commission)/.test(low))
    )
      return `${reason} ⚠ fact-check: fee_check already nets round-trip fees (${feeRt.toFixed(2)}% ROI at x${s.leverage}) — net ROI figures are in the prompt`;
    // verdict skip but muon coin-flip cho so lieu MANH → vo ly
    if (verdict === "skip") {
      if (s.acc >= 60 && /(val_acc|accuracy|acc)/.test(low) && /(50|coin.?flip)/.test(low))
        return `${reason} ⚠ contradicts coinflip_check: val_acc=${s.acc.toFixed(2)}% is ${(s.acc - 50).toFixed(2)} points ABOVE a coin flip`;
      if (s.auc >= 0.6 && /(val_auc|auc)/.test(low) && /(0\.5|coin.?flip)/.test(low))
        return `${reason} ⚠ contradicts coinflip_check: val_auc=${s.auc.toFixed(2)} is ${(s.auc - 0.5).toFixed(2)} ABOVE 0.5`;
    }
    if (typeof s.score !== "number" && /\bscore\b/i.test(low))
      return `${reason} ⚠ fact-check: this setup carries no score — score claims are invented`;
    // OFFICERGATE — threshold-agnostic: gate_check PASSED contradicts any
    // "score below threshold" claim → drop the reason entirely (no invented note)
    if (s.gatePassed === true && /score\s*<\s*\d+|score[^.]{0,32}(below|under)[^.]{0,24}(gate|threshold)/i.test(low))
      return "";
    return reason;
  }).filter((r) => r.length > 0);
}

/** Bo khoi suy nghi <think>…</think> of model think-mode (DeepSeek V3-style
 *  sinh <think> before when tra loi — build 9B current dung the LLM pool also
 *  vay). Server voi --reasoning-format auto thuong already tach sang
 *  reasoning_content, but client tu strip to chac chan voi moi build — ke ca
 *  think KHONG DONG (response is cat cut): tu <think> tro di is reasoning,
 *  not the chua JSON ket luan. Export cho test. */
export function stripThink(text: string): string {
  // think close du — skip nguyen khoi
  let out = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  // think not close (cat cut between chung) — tu <think> toi het chuoi
  out = out.replace(/<think>[\s\S]*$/i, "");
  return out;
}

/** Parse text llama thanh verdict go/skip. Tach rieng "bad-json" (has {...}
 *  but JSON.parse hong — before 0.2.90 roi enter catch-all should hien thi wrong is
 *  "error") khoi "no-json" (not has JSON hoan chinh in text) khoi
 *  "bad-verdict" (JSON hop le but verdict la). Export cho test. */
export function parseVerdictText(
  text: string,
): { verdict: "go" | "skip"; confidence: number; reasons: string[] } | { detail: "no-json" | "bad-json" | "bad-verdict" } {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return { detail: "no-json" };
  let parsed: { verdict?: unknown; confidence?: unknown; reasons?: unknown };
  try {
    parsed = JSON.parse(m[0]);
  } catch {
    return { detail: "bad-json" };
  }
  const verdict = parsed.verdict === "skip" ? "skip" : parsed.verdict === "go" ? "go" : null;
  if (!verdict) return { detail: "bad-verdict" };
  const rawReasons = Array.isArray(parsed.reasons)
    ? parsed.reasons
        .filter((x): x is string => typeof x === "string")
        .slice(0, 10)
        .map((x) => x.slice(0, 120))
    : [];
  const confidence = typeof parsed.confidence === "number" ? Math.min(1, Math.max(0, parsed.confidence)) : 0.5;
  return { verdict, confidence, reasons: rawReasons };
}

/** (0.2.91) Ngan sach sinh token cho MOT lan goi verdict/propose/autopsy —
 *  chinh runtime is qua pval LLM_MAX_TOKENS tu panel. Model think-mode sinh
 *  <think> TRUOC when exit JSON: log that 0.2.90 cho thay 400 token still is an het
 *  that think CHUA DONG (2 task lien tiep dung correct cap → content rong → no-json).
 *  1200 du cho think dai + JSON ket luan; model non-thinking dung EOS som should
 *  not ton them thoi gian. */
export function llmMaxTokens(): number {
  // pval chi doc override DB, KHONG doc .env -> fallback env o day, neu khong .env LLM_MAX_TOKENS=8000 bi bo qua
  const envN = Number(process.env.LLM_MAX_TOKENS?.trim());
  const def = Number.isFinite(envN) && envN >= 200 ? Math.floor(envN) : 1200;
  const n = Number(pval("LLM_MAX_TOKENS", def));
  return Number.isFinite(n) && n >= 200 ? Math.floor(n) : def;
}

/** (0.2.91) Off think ngay tu template phia server — llama.cpp (--jinja) nhan
 *  field `chat_template_kwargs` of request and truyen enter Jinja template nhung
 *  in GGUF; template DeepSeek/Qwen3 ho tro `enable_thinking`. Build old or
 *  server not --jinja skip field this MOT CACH VO HAI. Day is mui nhon chua
 *  goc re "no-json": think tat → model tra JSON ngay tu token dau, not dot
 *  budget. Fix TRIET DE still is chay server voi: --jinja --reasoning-budget 0 */
export const noThinkKwargs = (url?: string, effort: "minimal" | "low" = "minimal"): Record<string, unknown> => {
  if (url?.includes("openrouter.ai")) return { reasoning: { effort, exclude: true } };
  if (url?.includes("localhost") || url?.includes("127.0.0.1") || url?.includes(":4000")) return {};
  return { chat_template_kwargs: { enable_thinking: false } };
};

/** (0.2.91) Doc text tu chat completion + fallback reasoning_content: server
 *  --reasoning-format auto tach <think> enter reasoning_content; when model is cat
 *  between think, content = "" and "Raw model response" above /ai trong tron —
 *  not hieu model in progress lam gi. Gio hien thi chinh phan reasoning + goi y
 *  cach tat think. `text` dung to PARSE (only content), `raw` to HIEN THI. */
export function pickLlmText(j: {
  choices?: { message?: { content?: string; reasoning_content?: string; reasoning?: string } }[];
}): { text: string; raw: string } {
  const msg = j?.choices?.[0]?.message;
  const content = (msg?.content ?? "").trim();
  const reasoning = (msg?.reasoning_content ?? msg?.reasoning ?? "").trim();
  if (content) return { text: content, raw: content };
  if (reasoning) {
    return {
      text: "",
      raw: `[think-only — model generated ${reasoning.length} chars of reasoning but did NOT return JSON verdict in time. Disable think: run the LLM pool with --jinja --reasoning-budget 0]\n${reasoning.slice(0, 800)}${reasoning.length > 800 ? " …" : ""}`,
    };
  }
  return { text: "", raw: "" };
}

/** Full result of one review attempt — for the /ai "duyet thu" test button. */
export interface LlmDebugResult {
  /** true = got a parsed go/skip verdict */
  ok: boolean;
  /** null = provider failure (server down, timeout, malformed verdict) */
  verdict: LlmVerdict | null;
  /** raw model text — rong when request dead before when tra loi */
  raw: string;
  /** "ok" | "timeout" | "error" | "http-<status>" | "no-json" | "bad-json" | "bad-verdict" */
  detail: string;
  /** exact user prompt sent (system prompt stays in SYSTEM_PROMPT) */
  prompt: string;
  url: string;
  model: string;
  ms: number;
  /** body of response error (≤240 ky tu) — giup nhan dien server in progress dung after LLM_URL */
  bodySnippet?: string;
}

/**
 * One review call with full logging — same code path as llmReview, but keeps
 * the raw response and a failure reason instead of swallowing everything.
 * The /ai test button uses this so "trade gia duyet thu" cho xem correct nhung gi
 * production will gui and nhan.
 */
export async function llmReviewDebug(
  url: string,
  model: string,
  s: LlmSetup,
  timeoutMs = LLM_VERDICT_TIMEOUT_MS,
): Promise<LlmDebugResult> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lockBounded = withLlmLock(async () => {
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining <= 0) {
      return {
        ok: false,
        verdict: null,
        raw: "",
        detail: "timeout waiting for review slot",
        prompt: setupPrompt(s),
        url,
        model: model.trim() || LLM_MODEL_DEFAULT,
        ms: Date.now() - started,
      };
    }
    return await llmReviewDebugUnlocked(url, model, s, remaining);
  });
  const timedOut = new Promise<LlmDebugResult>((resolve) => {
    timer = setTimeout(() => resolve({
      ok: false,
      verdict: null,
      raw: "",
      detail: "timeout waiting for review slot",
      prompt: setupPrompt(s),
      url,
      model: model.trim() || LLM_MODEL_DEFAULT,
      ms: Date.now() - started,
    }), timeoutMs);
  });
  try {
    return await Promise.race([lockBounded, timedOut]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function llmReviewDebugUnlocked(
  url: string,
  model: string,
  s: LlmSetup,
  timeoutMs = LLM_VERDICT_TIMEOUT_MS,
): Promise<LlmDebugResult> {
  const started = Date.now();
  const deadline = started + timeoutMs;
  // Resolve "local" → real model id from /v1/models (avoids silent hangs) —
  // resolve MOT lan duy most, dung chung cho ca chunk summaries and call chinh
  // (before here resolveLlmModel is goi lai each chunk — lang phi /v1/models).
  const modelId = await resolveLlmModel(url, model);
  const primary = poolPrimary(url, modelId);
  const members = poolChatMembers(primary);
  const poolHealth = llmPoolStatus();
  const availableMembers = members.filter((member) => !poolHealth.some((state) => state.id === member.id && state.cooldownMsLeft > 0));
  const providerContext = availableMembers.length
    ? [...availableMembers]
        .sort((a, b) => {
          return poolProviderPriority(a.id) - poolProviderPriority(b.id);
        })
        .map((member) => `${member.id}:${member.model()}`)
        .join(",")
    : "none healthy";
  const reviewSetup = { ...s, poolProvider: providerContext };
  const prompt = setupPrompt(reviewSetup);
  let effectivePrompt = prompt;
  const chunks = buildPromptChunks(reviewSetup);
  if (availableMembers.length === 0) {
    const ms = Date.now() - started;
    const unavailable = members.flatMap((member) => {
      const state = poolHealth.find((item) => item.id === member.id && item.cooldownMsLeft > 0);
      return state
        ? [`${member.id}:${state.lastError || "cooldown"} ${Math.ceil(state.cooldownMsLeft / 1000)}s`]
        : [];
    });
    const reason = `provider pool exhausted${unavailable.length ? ` (${unavailable.join(", ")})` : " (no configured providers)"}`;
    console.log(`[llm] ${s.symbol} ${s.interval} | provider=none model=${modelId} | verdict=NO-GO | reason=${reason} | fallback=none | time=${(ms / 1000).toFixed(1)}s`);
    return { ok: false, verdict: null, raw: "", detail: reason, prompt, url, model: modelId, ms };
  }
  if (chunks.length > 1) {
    const summaries: string[] = [];
    for (let i = 0; i < chunks.length - 1; i++) {
      try {
        // Chunk summary qua pool luon — primary 429/timeout then member mien
        // phi ke nhiem, do not dot them quota enter endpoint already tu choi.
        const pr = await chatWithPool(
          {
            system: SYSTEM_PROMPT,
            user: chunks[i] + "\n\nSummarize key risk points in 3 bullet lines, no verdict.",
            temperature: 0,
            maxTokens: 600,
          },
          { primary, timeoutMs: Math.min(8000, Math.max(1, deadline - Date.now())), totalTimeoutMs: Math.max(1, deadline - Date.now()), preferFast: true },
        );
        if (pr.ok && pr.res) {
          const jj = (await pr.res.json()) as { choices?: { message?: { content?: string; reasoning_content?: string } }[] };
          const { text } = pickLlmText(jj);
          if (text) summaries.push(`Part ${i + 1} summary: ${text.slice(0, 2000)}`);
        }
      } catch {}
    }
    effectivePrompt = [...summaries, chunks[chunks.length - 1], "Based on summaries above + this final part, give verdict."].join("\n");
  }
  const base = { prompt: effectivePrompt, url, model: model.trim() || LLM_MODEL_DEFAULT };
  const poolState: { result: PoolResult | null } = { result: null };
  try {
    // MOT call review = di qua TOAN BO pool: primary (llama/OpenRouter) →
    // z.ai flash → groq → configured primary → other healthy providers. Each
    // failure cools down that member; pool exhaustion remains a hard failure.
    const call = async (withSchema: boolean): Promise<Response> => {
      const pr = await chatWithPool(
        {
          system: SYSTEM_PROMPT,
          user: effectivePrompt,
          temperature: 0,
          // REVIEW-TOKENS-CAP — the verdict JSON is tiny; Groq OTPM (1000)
          // rejects requests whose expected output exceeds it (default 1200).
          maxTokens: Math.min(llmMaxTokens(), pval("LLM_REVIEW_MAX_TOKENS", 400)),
          ...(withSchema ? { schema: VERDICT_SCHEMA } : {}),
        },
        {
          primary,
          timeoutMs: Math.min(pval("LLM_REVIEW_CALL_TIMEOUT_MS", 45_000), Math.max(1, deadline - Date.now())),
          totalTimeoutMs: Math.max(1, deadline - Date.now()),
          preferFast: true,
          schemaRetry: true,
        },
      );
      poolState.result = pr;
      if (pr.ok && pr.res) return pr.res;
      // Response error gia giu nhanh !res.ok old; header X-Llm-Pool-Kind cho phep
      // map detail correct semantics before here (timeout/network → "timeout"/"error"
      // thay because "http-503" gia when ca pool dead mang).
      return new Response(
        JSON.stringify({ error: pr.detail ?? "pool-exhausted", ...(pr.bodySnippet ? { snippet: pr.bodySnippet } : {}) }),
        { status: pr.status ?? 503, headers: { "Content-Type": "application/json", "X-Llm-Pool": "exhausted", ...(pr.lastKind ? { "X-Llm-Pool-Kind": pr.lastKind } : {}) } },
      );
    };
    // Parse + fact-check + close goi result — dung chung cho plain and schema retry.
    // (0.2.91) tach text (parse) khoi raw (hien thi): content rong but has
    // reasoning_content → raw current phan think to debug thay because trong tron.
    const finish = (text: string, raw: string): LlmDebugResult => {
      const ms = Date.now() - started;
      const parsed = parseVerdictText(stripThink(text));
      if ("detail" in parsed) {
        const fallback = poolState.result?.fallbacks?.join("->") || "none";
        console.log(`[llm] ${s.symbol} ${s.interval} | provider=none model=${modelId} | verdict=NO-GO | reason=${parsed.detail} | fallback=${fallback} | time=${(ms / 1000).toFixed(1)}s`);
        return { ok: false, verdict: null, raw, detail: parsed.detail, ...base, ms };
      }
      // kiem cheo ly do voi so lieu in setup — ly do noi bua/trai checks is
      // gan co thay because im lang cho qua (verdict giu nguyen: not tu y lat)
      const reasons = factCheckReasons(parsed.reasons, s, parsed.verdict);
      const provider = poolState.result?.member ?? "none";
      const servedModel = poolState.result?.model ?? modelId;
      const fallback = poolState.result?.fallbacks?.length
        ? `${poolState.result.fallbacks.join("->")}->${provider}`
        : "none";
      console.log(`[llm] ${s.symbol} ${s.interval} | provider=${provider} model=${servedModel} | verdict=${parsed.verdict.toUpperCase()} | reason=${reasons[0] ?? "approved"} | fallback=${fallback} | time=${(ms / 1000).toFixed(1)}s`);
      return {
        ok: true,
        verdict: { verdict: parsed.verdict, confidence: parsed.confidence, reasons, ms },
        raw,
        detail: "ok",
        ...base,
        ms,
      };
    };
    // Plain first (fast path). Previous 0.2.90 nhanh 400 gui lai payload GIONG HET
    // (payload(false) × 2 — goi hai lan vo ich); gio 400 then thu schema ngay.
    let res = await call(false);
    if (res.status === 400) res = await call(true);
    if (!res.ok) {
      const bodySnippet = (await res.text().catch(() => "")).slice(0, 240);
      // Pool dead hoan toan that KHONG member nao tra HTTP (mang/timeout) → giu
      // semantics old: "timeout"/"error" thay because "http-503" of Response gia.
      const poolKind = res.headers.get("X-Llm-Pool-Kind");
      const detail = poolKind ? (poolKind === "timeout" ? "timeout" : poolKind === "network" ? "error" : `http-${res.status}`) : `http-${res.status}`;
      const ms = Date.now() - started;
      console.log(`[llm] ${s.symbol} ${s.interval} | provider=none model=${modelId} | verdict=NO-GO | reason=${detail} | fallback=${poolState.result?.fallbacks?.join("->") || "none"} | time=${(ms / 1000).toFixed(1)}s`);
      return { ok: false, verdict: null, raw: "", detail, bodySnippet, ...base, ms };
    }
    const j = (await res.json()) as { choices?: { message?: { content?: string; reasoning_content?: string } }[] };
    const { text, raw } = pickLlmText(j);
    const first = finish(text, raw);
    if (first.ok) return first;
    // plain parse fail (no-json/bad-json/bad-verdict) — thu DUNG MOT lan voi
    // json_schema: grammar of llama.cpp ep JSON hop le tu token dau, cuu model
    // think-mode that not need dung server. Timeout still boc in timeoutMs;
    // if both responses fail, the engine receives no verdict and blocks entry.
    // (Previous 0.2.90: payload(true) is DEAD CODE — comment hua "second try" but
    // not has lan thu nao is goi, schema only nam above giay.)
    try {
      const res2 = await call(true);
      if (res2.ok) {
        const j2 = (await res2.json()) as { choices?: { message?: { content?: string; reasoning_content?: string } }[] };
        const r2 = pickLlmText(j2);
        const second = finish(r2.text, r2.raw);
        if (second.ok) return second;
      }
    } catch {
      // schema retry dead (timeout/build old treo grammar) → giu result lan 1
    }
    return first;
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    console.warn(`[llm] ${s.symbol} ${s.interval} review failed: ${timedOut ? "timeout" : e instanceof Error ? e.message : e}`);
    return {
      ok: false,
      verdict: null,
      raw: "",
      detail: timedOut ? "timeout" : "error",
      ...base,
      ms: Date.now() - started,
    };
  }
}

/** One review call. Returns null on ANY failure; callers must fail closed. */
export async function llmReview(
  url: string,
  model: string,
  s: LlmSetup,
  timeoutMs = LLM_VERDICT_TIMEOUT_MS,
): Promise<LlmVerdict | null> {
  const skipFor = s.slNeededPct != null && s.slParamPct != null && s.slNeededPct > s.slParamPct
    ? `SL need ${s.slNeededPct.toFixed(2)}% > param ${s.slParamPct.toFixed(2)}%`
    : s.cGate === "failOpen"
      ? "C failOpen: no data / 503"
      : s.klinesStatus === "stale" || s.klinesStatus === "unavailable_503"
        ? `klines ${s.klinesStatus}: wait for fresh data`
        : s.dcaOpen
          ? "DCA already open for this coin"
          : null;
  if (skipFor) {
    console.log(`[llm] ${s.symbol} ${s.interval} | provider=none model=flash | verdict=NO-GO | reason=${skipFor} | fallback=none | time=0.0s`);
    return { verdict: "skip", confidence: 1, reasons: [skipFor], ms: 0 };
  }
  // CODE GATE — hard position-risk + direction rules, enforce TRUOC khi goi LLM.
  // Cung cong thuc voi setupPrompt (feeRoi/liqPct) — LLM chi veto phan mem con lai.
  const hardRr = s.slPct > 0 ? s.tpPct / s.slPct : 0;
  const hardLiqPct = s.leverage > 1 ? 100 / s.leverage : 100;
  const hardLiqRatio = s.slPct > 0 ? hardLiqPct / s.slPct : 99;
  const hardNetTp = s.tpPct * s.leverage - feeRoi(s.leverage, 2);
  const hardRegime = (s.btcRegime ?? "").toLowerCase();
  const hard: string[] = [];
  if (hardNetTp <= 0) hard.push(`fee inversion: net tp ROI ${hardNetTp.toFixed(2)}% <= 0 at x${s.leverage}`);
  if (hardLiqRatio < 2) hard.push(`liquidation only ${hardLiqRatio.toFixed(2)}x beyond SL ${s.slPct.toFixed(2)}% - skip`);
  if (hardRr < 1) hard.push(`rr 1:${hardRr.toFixed(2)} below 1:1 - skip`);
  if (s.stakePct > 30) hard.push(`stake ${s.stakePct}% > 30% cap`);
  if (s.leverage > 25) hard.push(`leverage x${s.leverage} > 25 cap`);
  if (hardRegime.includes("down") && s.side === "LONG") hard.push(`BTC regime "${s.btcRegime}" - LONG alt vetoed (code)`);
  // BTC-SHORT-VETO removed 07/12 per user request - SHORT alt cho phep ca khi BTC trend_up
  if (hard.length) {
    console.log(`[llm] ${s.symbol} ${s.interval} | provider=code | verdict=SKIP | reason=${hard[0]} | fallback=none | time=0.0s`);
    return { verdict: "skip", confidence: 1, reasons: hard, ms: 0 };
  }
  // OFFICERGATE (code) — score below the effective officer floor skips before
  // any LLM call. Floor synced from the engine cfg each cycleTick
  // (setOfficerMinScore); fallback env OFFICER_GATE_MIN, then 55.
  if (typeof s.score === "number" && s.score < officerMinScore) {
    return { verdict: "skip", confidence: 1, reasons: [`score ${s.score.toFixed(2)} < officer gate ${officerMinScore}`], ms: 0 };
  }
  const key = `${url}|${model}|${JSON.stringify(s)}`;
  const now = Date.now();
  for (const [cacheKey, entry] of verdictCache) {
    if (entry.expiresAt <= now) verdictCache.delete(cacheKey);
  }
  const cached = verdictCache.get(key);
  if (cached) {
    console.log(`[llm] ${s.symbol} ${s.interval} | provider=cache model=flash | verdict=${cached.verdict.verdict.toUpperCase()} | reason=verdict cache hit | fallback=none | time=0.0s`);
    return { ...cached.verdict, ms: 0 };
  }
  const result = await llmReviewDebug(url, model, s, Math.min(timeoutMs, LLM_VERDICT_TIMEOUT_MS));
  if (result.verdict) {
    verdictCache.set(key, { verdict: result.verdict, expiresAt: now + VERDICT_CACHE_TTL_MS });
    while (verdictCache.size > 500) {
      const oldest = verdictCache.keys().next().value;
      if (oldest === undefined) break;
      verdictCache.delete(oldest);
    }
  }
  return result.verdict;
}

// ─── Evolution proposer — LLM de xuat 1 config enter trade tu du lieu tich hop ───
// Khac llmReview (JSON verdict go/skip): dau enter is BOI CANH tien hoa (cfg
// current, metrics backtest of cac ung vien, feature importance of champion,
// ket qua cac vong thu before, trade giay gan most) and dau exit is MOT ung vien
// config MOI dang JSON chat. Caller (evolve.ts) kep bien tung so before when
// backtest — LLM not bao gio cham engine truc tiep. Fail → null, vong tien
// hoa still chay voi grid/feature-driven nhu old (fail-open).
export interface LlmProposal {
  name: string;
  hypothesis: string;
  slPct: number;
  tpPct: number;
  atrKey: number;
  atrPeriod: number;
  smaFilter: boolean;
  smaPeriod: number;
}

const EVOLVE_SYSTEM_PROMPT =
  "You are the strategy-evolution proposer of a paper-trading engine. " +
  "You receive the current entry config, backtest metrics of existing candidates, " +
  "feature importances of the trained model, past evolution attempts and recent paper trades. " +
  "Propose exactly ONE NEW candidate entry config that is DIFFERENT from the baseline and from " +
  "candidates that already lost. Reason from the data only — never invent numbers. " +
  'Reply with STRICT JSON only: {"name":"<short label>","hypothesis":"<1-2 sentences, English>","slPct":<0.3-20>,"tpPct":<0.4-28>,"atrKey":<0.5-4>,"atrPeriod":<5-30>,"smaFilter":<true|false>,"smaPeriod":<20-250>}';

export async function llmPropose(
  url: string,
  model: string,
  ctxJson: string,
  timeoutMs = pval("LLM_TIMEOUT_MS", LLM_TIMEOUT_MS),
): Promise<{ ok: boolean; proposal: LlmProposal | null; raw: string; detail: string; ms: number }> {
  const started = Date.now();
  const base = { url, model: model.trim() || LLM_MODEL_DEFAULT };
  try {
    // Pool thay cho khoi 429→Groq nhan ban old: primary → openrouter → groq →
    // z.ai → gemini-lite → cloudflare → modelscope. Propose/stats-dive KHONG
    // dung decider — chung only tra go/skip, not du cho JSON proposal.
    const modelId = await resolveLlmModel(url, model);
    const pr = await chatWithPool(
      { system: EVOLVE_SYSTEM_PROMPT, user: ctxJson, temperature: 0.2, maxTokens: llmMaxTokens() },
      { primary: poolPrimary(url, modelId), timeoutMs },
    );
    const ms = Date.now() - started;
    if (!pr.ok || !pr.res) {
      return { ok: false, proposal: null, raw: "", detail: pr.detail ?? "pool-exhausted", ms };
    }
    const j = (await pr.res.json()) as { choices?: { message?: { content?: string; reasoning_content?: string } }[] };
    const { text, raw } = pickLlmText(j);
    // (0.2.90) strip <think> before when match — model think-mode nhet reasoning
    // has dau {} enter content khien regex greedy bat nham cap ngoac of think.
    const m = stripThink(text).match(/\{[\s\S]*\}/);
    if (!m) return { ok: false, proposal: null, raw, detail: "no-json", ms };
    const p = JSON.parse(m[0]) as Record<string, unknown>;
    const num = (k: string): number => {
      const v = Number(p[k]);
      return Number.isFinite(v) ? v : NaN;
    };
    const slPct = num("slPct");
    const tpPct = num("tpPct");
    if (!Number.isFinite(slPct) || !Number.isFinite(tpPct) || slPct <= 0 || tpPct <= 0) {
      return { ok: false, proposal: null, raw: text, detail: "bad-numbers", ms };
    }
    const proposal: LlmProposal = {
      name: typeof p.name === "string" ? p.name.slice(0, 60) : "LLM proposal",
      hypothesis: typeof p.hypothesis === "string" ? p.hypothesis.slice(0, 300) : "",
      slPct,
      tpPct,
      atrKey: Number.isFinite(num("atrKey")) ? num("atrKey") : 2,
      atrPeriod: Number.isFinite(num("atrPeriod")) ? num("atrPeriod") : 10,
      smaFilter: p.smaFilter === true,
      smaPeriod: Number.isFinite(num("smaPeriod")) ? num("smaPeriod") : 200,
    };
    return { ok: true, proposal, raw, detail: "ok", ms };
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return {
      ok: false,
      proposal: null,
      raw: "",
      detail: timedOut ? "timeout" : "error",
      ms: Date.now() - started,
    };
  }
}

// ─── Stats dive — LLM phan tich nguyen nhan goc above snapshot thong ke ────────────────
// Khac llmReview: dau enter is TOAN BO snapshot thong ke (/api/stats — already kem
// nhan co so logic + ket qua cac check compute most quan + do tin cay Wilson) and
// dau exit is VAN BAN phan tich (not must JSON verdict). Van giu nguyen cac
// chan ai van hanh of project this: temperature low, cam bia so, tra tieng Viet.

export interface LlmTextResult {
  ok: boolean;
  text: string;
  /** "ok" | "timeout" | "error" | "http-<status>" | "empty" | "think-only" (0.2.91 —
   *  model only sinh reasoning, not has bai phan tich; text kem phan think) */
  detail: string;
  prompt: string;
  url: string;
  model: string;
  ms: number;
  /** body of response error (≤240 ky tu) — nhan dien server la in progress dung after URL */
  bodySnippet?: string;
}

const STATS_DIVE_SYSTEM = [
  "You are the quantitative auditor of the Elliott paper-trading bot (paper / dry-run only).",
  "The user message is ONE JSON statistics snapshot. Each section includes metrics, note (automated consistency check), accPct, and accNote.",
  "CRITICAL: accPct is the Wilson 95% lower bound on a rate given sample size n. It is STATISTICAL CONFIDENCE of the reported win-rate (or similar), NOT model accuracy, NOT code correctness, NOT XGBoost 'acc'. Low accPct with small n means 'do not trust the WR figure yet' — not 'the engine is broken'.",
  "OUTPUT LANGUAGE: English only. Do not write Vietnamese.",
  "FORMAT (tight bullets, ~800–1200 words if needed for clarity):",
  "1) Consistency — for each section key: ok or warn, using only the note field. Do not invent inconsistencies.",
  "2) Risks ranked — priority order: (a) state=warn, (b) negative net ROI with WR below break-even, (c) tiny n (low accPct = uncertainty), (d) stale scan/universe timestamps if present. Never treat low accPct as a math bug.",
  "3) Verdict — one paragraph: can these numbers support a *parameter* decision (gates, stake, TF) or only 'need more samples'?",
  "4) Actions — up to 5 items, ranked by expected impact. Each item MUST start with KNOB=<key> where key is one of: minScore, minAuc, minProb, riskPct, disableTF, waitN, other. After KNOB: section key + a number from the JSON + current value + proposed value + expected effect. Do NOT strip or omit Actions.",
  "FORBIDDEN actions: change universe re-rank cadence (fixed 8h); 'recheck universe formula' when state=ok; increase leverage when WR < 50%; raise scan frequency when Dock is already sub-15m; vague 'train more' without a knob.",
  "ALLOWED actions: raise minScore / minAuc / minAcc; lower riskPct or leverage; disable weak TFs; wait for n>=30 closed; leave LLM fail-OPEN/CLOSED as configured.",
  "HARD RULES: use only numbers present in the JSON; no live-trading advice; do not paste the JSON; no contradictory action pairs.",
].join(" ");

/**
 * One deep-dive call over the stats snapshot — plain text out, full logging in.
 * Dung boi /ai card "Root cause analysis"; timeout mac dinh 300s because 7B CPU need
 * thoi gian sinh van ban dai hon verdict go/skip.
 */
/** Shrink the /stats snapshot before sending it to the LLM: drop charts and hints,
 *  truncate notes, cap total size near 20k chars to stay within n_ctx.
 *  The LLM only describes results; it never computes them. */
function compactSnapshot(json: string): string {
  let d: any;
  try { d = JSON.parse(json); } catch { return json.slice(0, 20000); }
  const secs = Array.isArray(d?.sections) ? d.sections : [];
  const out = {
    ...d,
    sections: secs.map((x: any) => ({
      key: x.key, state: x.state, accPct: x.accPct,
      note: typeof x.note === "string" ? x.note.slice(0, 800) : x.note,
      metrics: Array.isArray(x.metrics)
        ? x.metrics.map((m: any) => ({ k: m.k, v: m.v, sub: m.sub, tone: m.tone }))
        : [],
    })),
  };
  return JSON.stringify(out).slice(0, 80000);
}
// Chunk snapshot theo sections: moi chunk <= 48000 chars (~12000 token input) + system + max_tokens 1600 < 16384
// Thay vi cat cung 20000 chars lam mat section, chia de giu du data
function chunkSnapshotBySections(json: string): string[] {
  let d: any;
  try { d = JSON.parse(json); } catch { return [json.slice(0, 48000)]; }
  const secs = Array.isArray(d?.sections) ? d.sections : [];
  if (!secs.length) return [compactSnapshot(json)];
  const chunks: string[] = [];
  let cur: any[] = [];
  let curLen = 0;
  const MAX_CHUNK_CHARS = 48000;
  for (const s of secs) {
    const compact = {
      key: s.key, state: s.state, accPct: s.accPct,
      note: typeof s.note === "string" ? s.note.slice(0, 800) : s.note,
      metrics: Array.isArray(s.metrics) ? s.metrics.map((m: any) => ({ k: m.k, v: m.v, sub: m.sub, tone: m.tone })) : [],
    };
    const sLen = JSON.stringify(compact).length;
    if (cur.length && curLen + sLen > MAX_CHUNK_CHARS) {
      chunks.push(JSON.stringify({ ...d, sections: cur }));
      cur = []; curLen = 0;
    }
    cur.push(compact); curLen += sLen;
  }
  if (cur.length) chunks.push(JSON.stringify({ ...d, sections: cur }));
  return chunks.length ? chunks : [compactSnapshot(json)];
}

export async function llmStatsDive(
  url: string,
  model: string,
  snapshotJson: string,
  /** Stats dive is long-form; default floor 300s even if review timeout is lower. */
  timeoutMs = Math.max(pval("LLM_TIMEOUT_MS", LLM_TIMEOUT_MS), 300_000),
): Promise<LlmTextResult> {
  const started = Date.now();
  snapshotJson = compactSnapshot(snapshotJson);
  const base = { prompt: snapshotJson.slice(0, 8000), url, model };
  try {
    // Pool nhu llmPropose — stats dive is bai phan tich dai, not dung decider.
    const pr = await chatWithPool(
      {
        system: STATS_DIVE_SYSTEM,
        user:
          "STATS SNAPSHOT (use ONLY numbers below; answer in English). RULES: describe ALL sections, quoting the numbers shown; rank risks; give Verdict; then give up to 5 concrete Actions (section key + number + knob + expected effect). If closed trades < 30 write \"insufficient n\" for parameter decisions but still describe risks:\n" +
          snapshotJson,
        temperature: 0.15,
        maxTokens: Math.max(llmMaxTokens(), 8000),
      },
      { primary: poolPrimary(url, model.trim() || LLM_MODEL_DEFAULT), timeoutMs },
    );
    const ms = Date.now() - started;
    if (!pr.ok || !pr.res) {
      return { ok: false, text: "", detail: pr.detail ?? "pool-exhausted", ...base, ms, ...(pr.bodySnippet ? { bodySnippet: pr.bodySnippet } : {}) };
    }
    const j = (await pr.res.json()) as { choices?: { message?: { content?: string; reasoning_content?: string; reasoning?: string } }[] };
    // DEBUG stats-dive: log raw when rong de biet OpenRouter tra gi cho Node
    if (!(j?.choices?.[0]?.message?.content ?? "").trim() && !(j?.choices?.[0]?.message?.reasoning_content ?? (j?.choices?.[0]?.message as any)?.reasoning ?? "").trim()) {
      console.log(`[stats-dive] EMPTY raw: choices=${JSON.stringify(j?.choices)?.slice(0, 800)} usage=${JSON.stringify((j as any)?.usage)?.slice(0, 300)}`);
    }
    // (0.2.91) content rong but has reasoning_content → tra reasoning (has nhan)
    // thay because rong — nhan dien ngay model in progress nghi that not yet exit bai phan tich
    const msg = j.choices?.[0]?.message;
    const text = (msg?.content ?? "").trim();
    const reasoning = (msg?.reasoning_content ?? (msg as any)?.reasoning ?? "").trim();
    const shown = text || (reasoning ? `[think-only — ${reasoning.length} chars of reasoning, no analysis; disable think: --jinja --reasoning-budget 0]\n${reasoning.slice(0, 600)}` : "");
    if (!shown) return { ok: false, text: "", detail: "empty", ...base, ms };
    return { ok: true, text: shown, detail: text ? "ok" : "think-only", ...base, ms };
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return {
      ok: false,
      text: "",
      detail: timedOut ? "timeout" : "error",
      ...base,
      ms: Date.now() - started,
    };
  }
}
