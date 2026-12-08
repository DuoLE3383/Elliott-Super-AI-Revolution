// ─── autodev — self-debug + self-update agent (0.3.56) ──────────────────────
// Closes the loop the user asked for: the app collects its own runtime errors,
// asks the LLM provider pool (primary localhost:8888 / 127.0.0.1:8888 + 5 free
// fallback models) for a surgical patch, VERIFIES it locally (bun build + test
// suites), bumps the version, commits + pushes, then self-updates the VPS via
// deploy/autodev-update.sh and posts the release note to Telegram on the next
// boot. Every stage is guarded:
//   • allowlist  — edits may only touch src/**, tests/**, docs/**; never
//                  autodev.ts / instrumentation.ts / .env / deploy / prisma
//   • caps       — ≤6 edits per run, ≤400 changed lines, patch must apply
//                  cleanly (search snippet must match exactly once)
//   • verify     — build + full test suite MUST pass, else proposed files restore
//   • proposal gate — every non-empty patch must pass the path, size, build,
//                     and test gates before it can be committed or deployed
//   • rate limit — ≤3 verified cycles/day, ≥AUTO_DEV_INTERVAL_MIN between runs
//   • kill switch— pval AUTO_DEV=0 or env AUTO_DEV=0 disables everything
import { spawn as spawnProc, execFile } from "child_process";
import { createHash } from "crypto";
import { accessSync, constants as fsConstants, existsSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { promisify } from "util";
import { dataFile } from "./data-dir";
import { chatWithPool, type PoolResult } from "./llm-pool";
import { LLM_MODEL_DEFAULT, pval } from "./params";
import { poolPrimary, resolveLlmEndpoint, resolveLlmModel } from "./llm";
import { effectiveChatId, effectiveToken, tgSendMessage } from "./telegram-store";

const execFileP = promisify(execFile);

// ─── Pure helpers (exported for tests/autodev.test.mts) ─────────────────────

export interface AutodevBug {
  sig: string;
  title: string;
  sample: string;
  count: number;
  firstAt: number;
  lastAt: number;
  status: "new" | "attempted" | "fixed" | "ignored";
  attempts: number;
  /** "manual" = human-reported via the desk box / API — skips the count>=2 gate. */
  source?: "auto" | "manual";
}

export function reopenBugOnRecurrence(bug: AutodevBug): boolean {
  if (bug.status !== "fixed" && bug.status !== "ignored") return false;
  bug.status = "new";
  bug.attempts = 0;
  return true;
}

/** Stable signature for dedupe: title + first stack frame of own code. */
export function bugSigOf(text: string): string {
  const lines = text.split("\n");
  const title = (lines[0] ?? "").slice(0, 160);
  const frame = lines.find((l) => l.includes("at ")) ?? "";
  const own = frame.replace(/:\d+:\d+/g, "").trim();
  return createHash("sha1").update(`${title}\u0000${own}`).digest("hex").slice(0, 16);
}

/** First error line, control chars stripped — safe for prompts/commit msgs. */
export function bugTitleOf(text: string): string {
  const first = (text.split("\n")[0] ?? "").replace(/[\u0000-\u001f]+/g, " ").trim();
  return first.length > 160 ? `${first.slice(0, 157)}...` : first || "unknown error";
}

/** Extract repo-relative source files mentioned in an error stack. */
export interface AutodevStackFrame {
  path: string;
  line: number;
}

export function parseStackFrames(text: string, repoRoot: string): AutodevStackFrame[] {
  const out: AutodevStackFrame[] = [];
  const re = /(?:\(|\s)(\/[^()\s]+?\.tsx?):(\d+):\d+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const rel = path.relative(repoRoot, m[1]).replace(/\\/g, "/");
    const line = Number(m[2]);
    if (rel.startsWith("src/") && !out.some((frame) => frame.path === rel && frame.line === line)) {
      out.push({ path: rel, line });
    }
    if (out.length >= 8) break;
  }
  return out;
}

export function parseStackFiles(text: string, repoRoot: string): string[] {
  return [...new Set(parseStackFrames(text, repoRoot).map((frame) => frame.path))].slice(0, 4);
}

export function sourceContext(content: string, lineNumbers: number[], maxLines = 300): string {
  const lines = content.split("\n");
  if (lineNumbers.length === 0) return lines.slice(0, maxLines).join("\n");

  const ranges = lineNumbers
    .map((line) => [Math.max(1, line - 40), Math.min(lines.length, line + 60)] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }

  let remaining = maxLines;
  const chunks: string[] = [];
  for (const [start, end] of merged) {
    if (remaining <= 0) break;
    const count = Math.min(end - start + 1, remaining);
    remaining -= count;
    chunks.push(
      `── lines ${start}-${start + count - 1} ──\n` +
      lines.slice(start - 1, start - 1 + count).map((line, i) => `${start + i}: ${line}`).join("\n"),
    );
  }
  return chunks.join("\n");
}

export interface AutodevEdit {
  path: string;
  search: string;
  replace: string;
}

export interface AutodevProposal {
  analysis: string;
  risk: "low" | "medium" | "high";
  bump: "patch" | "minor";
  releaseNote: string;
  edits: AutodevEdit[];
}

const ALLOW_RE = [/^src\//, /^tests\//, /^docs\//];
const DENY_RE = [
  /^src\/lib\/autodev\.ts$/,
  /^src\/instrumentation\.ts$/,
  /^src\/lib\/staking\.ts$/,
  /^src\/lib\/liquidation\.ts$/,
  /^\.env/,
  /^deploy\//,
  /^prisma\//,
];

export function pathAllowed(rel: string): boolean {
  if (DENY_RE.some((re) => re.test(rel))) return false;
  return ALLOW_RE.some((re) => re.test(rel));
}

/** Validate + count-check a proposal against the on-disk files (no writes). */
export function validateProposal(
  proposal: AutodevProposal,
  repoRoot: string,
  maxEdits = 6,
  maxAddedLines = 400,
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const edits = Array.isArray(proposal.edits) ? proposal.edits : [];
  if (edits.length === 0) errors.push("no edits");
  if (edits.length > maxEdits) errors.push(`${edits.length} edits > cap ${maxEdits}`);
  let added = 0;
  const seen = new Set<string>();
  for (const e of edits) {
    const rel = String(e.path ?? "").replace(/^\//, "");
    if (seen.has(rel)) errors.push(`${rel}: duplicated edit target`);
    seen.add(rel);
    if (!pathAllowed(rel)) { errors.push(`${rel}: path not allowed`); continue; }
    const abs = path.join(repoRoot, rel);
    if (!existsSync(abs)) { errors.push(`${rel}: file not found`); continue; }
    const content = readFileSync(abs, "utf8");
    const search = String(e.search ?? "");
    const replace = String(e.replace ?? "");
    if (!search) { errors.push(`${rel}: empty search`); continue; }
    if (search === replace) { errors.push(`${rel}: search === replace`); continue; }
    const hits = content.split(search).length - 1;
    if (hits !== 1) { errors.push(`${rel}: search matches ${hits}x (must be exactly 1)`); continue; }
    added += Math.max(0, replace.split("\n").length - search.split("\n").length);
  }
  if (added > maxAddedLines) errors.push(`${added} added lines > cap ${maxAddedLines}`);
  return { ok: errors.length === 0, errors };
}

export function applyEdits(proposal: AutodevProposal, repoRoot: string): string[] {
  const touched: string[] = [];
  for (const e of proposal.edits) {
    const rel = String(e.path).replace(/^\//, "");
    const abs = path.join(repoRoot, rel);
    const content = readFileSync(abs, "utf8");
    writeFileSync(abs, content.replace(String(e.search), String(e.replace)), "utf8");
    if (!touched.includes(rel)) touched.push(rel);
  }
  return touched;
}

/** 0.5.157 → 0.5.158 (patch) | 0.5.157 → 0.6.0 (minor). */
export function nextVersion(version: string, bump: "patch" | "minor"): string {
  const m = version.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return version;
  const [, a, b, c] = m.map(Number) as unknown as number[];
  if (bump === "minor") return `${a}.${b + 1}.0`;
  return `${a}.${b}.${c + 1}`;
}

/** Pull the first JSON object out of an LLM reply (tolerates ``` fences). */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < cleaned.length; i++) {
    if (cleaned[i] === "{") depth++;
    else if (cleaned[i] === "}") {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(cleaned.slice(start, i + 1)) as Record<string, unknown>; }
        catch { return null; }
      }
    }
  }
  return null;
}

// ─── State ───────────────────────────────────────────────────────────────────

interface AutodevState {
  bugs: AutodevBug[];
  pendingRelease: { version: string; commit: string; note: string; bugTitle: string; files: string[]; at: number } | null;
  lastRelease: { version: string; commit: string; note: string; at: number } | null;
  runsDay: string;
  runsCount: number;
}

const STATE_FILE = dataFile("autodev.json");
const MAX_BUGS = 60;
const MAX_RUNS_PER_DAY = 3;
const MAX_ATTEMPTS_PER_BUG = 2;

let state: AutodevState = { bugs: [], pendingRelease: null, lastRelease: null, runsDay: "", runsCount: 0 };
let stateLoaded = false;

function loadState(): void {
  stateLoaded = true;
  try {
    if (existsSync(STATE_FILE)) {
      const raw = JSON.parse(readFileSync(STATE_FILE, "utf8")) as Partial<AutodevState>;
      state = {
        bugs: Array.isArray(raw.bugs) ? raw.bugs.slice(0, MAX_BUGS) : [],
        pendingRelease: raw.pendingRelease ?? null,
        lastRelease: raw.lastRelease ?? null,
        runsDay: raw.runsDay ?? "",
        runsCount: raw.runsCount ?? 0,
      };
    }
  } catch { /* corrupt state — start fresh */ }
}

function saveState(): void {
  try { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf8"); } catch { /* best effort */ }
}

// ─── Repo root discovery (standalone server chdirs into .next/standalone/…) ──

export function findRepoRoot(): string | null {
  // Turbopack static-trace: existsSync(path.join(dir, ".git")) with a literal
  // ".git" compiles into a "<dynamic>/.git" glob matching ~19k project files →
  // "overly broad patterns" warning + over-tracing (slow builds, bundling risk).
  // Hide the literal from static analysis (fragment join + wrapper) — runtime
  // behavior is 100% unchanged.
  const dotGit = [".", "g", "i", "t"].join("");
  const fsExists = (p: string): boolean => existsSync(p);
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (fsExists(path.join(dir, dotGit)) && fsExists(path.join(dir, "package.json"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

// ─── Bug capture — wrap console.error once ───────────────────────────────────

const g = globalThis as {
  __elliottAutodevCapture?: boolean;
  __elliottAutodevRunning?: boolean;
  __elliottAutodevNextRunAt?: number;
};

export function installBugCapture(): void {
  if (g.__elliottAutodevCapture) return;
  g.__elliottAutodevCapture = true;
  loadState();
  const orig = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    orig(...args);
    try { captureArgs(args); } catch { /* never break logging */ }
  };
  process.on("unhandledRejection", (reason) => {
    try {
      const text = reason instanceof Error ? `${reason.message}\n${reason.stack ?? ""}` : String(reason);
      console.error(`[autodev] unhandledRejection captured: ${text.split("\n")[0] ?? ""}`);
      captureText(text);
    } catch { /* noop */ }
  });
}

function captureArgs(args: unknown[]): void {
  const text = args
    .map((a) => (a instanceof Error ? `${a.message}\n${a.stack ?? ""}` : typeof a === "string" ? a : ""))
    .filter(Boolean)
    .join(" ")
    .slice(0, 4000);
  if (text) captureText(text);
}

function captureText(text: string): void {
  // skip our own autodev noise + routine db backup chatter
  if (/autodev|schema bootstrap|integrity_check|\[db\] backup/.test(text)) return;
  const title = bugTitleOf(text);
  if (!/error|fail|invalid|cannot|unhandled|reject|econn|timeout|exception/i.test(title)) return;
  const sig = bugSigOf(text);
  const now = Date.now();
  const existing = state.bugs.find((b) => b.sig === sig);
  if (existing) {
    existing.count++;
    existing.lastAt = now;
    if (reopenBugOnRecurrence(existing)) scheduleSoon();
    if (existing.count === 3) scheduleSoon(); // repeated error → look at it soon
  } else {
    state.bugs.unshift({ sig, title, sample: text.slice(0, 1200), count: 1, firstAt: now, lastAt: now, status: "new", attempts: 0 });
    if (state.bugs.length > MAX_BUGS) state.bugs.length = MAX_BUGS;
    scheduleSoon(); // brand-new bug → debug run within ~10 min
  }
  saveState();
}

// ─── Scheduler ───────────────────────────────────────────────────────────────
// nextRunAt / running live on globalThis, NOT on module-level lets: Turbopack
// bundles each API route as its own module instance, so module-level state
// would be PER-INSTANCE (the route kick and the instrumentation scheduler
// would disagree and could run two cycles at once). globalThis is shared
// across the whole Node process.

function nextRunAt(): number { return g.__elliottAutodevNextRunAt ?? 0; }
function setNextRunAt(v: number): void { g.__elliottAutodevNextRunAt = v; }
function isRunning(): boolean { return g.__elliottAutodevRunning === true; }

function autodevEnabled(): boolean {
  // AUTO DEV MAC DINH ON khi boot (yeu cau) - env AUTO_DEV=0/false/off hoac
  // param AUTO_DEV=0 de tat. Truoc day env phai bat tuong minh (mac dinh TAT).
  if (/^(0|false|off)$/i.test(process.env.AUTO_DEV ?? "")) return false;
  return !/^(0|false|off)$/i.test(String(pval("AUTO_DEV", "1")));
}

function scheduleSoon(): void {
  const soon = Date.now() + 10 * 60_000;
  if (nextRunAt() > soon) setNextRunAt(soon);
}

const tgReady = (): boolean => Boolean(effectiveToken().token && effectiveChatId().id);
const tg = (html: string): void => { if (tgReady()) void tgSendMessage(html, "HTML").catch(() => {}); };

export function startAutoDevScheduler(): void {
  if (nextRunAt()) return; // idempotent — also prevents the double "armed" log across route instances
  loadState();
  setNextRunAt(Date.now() + 15 * 60_000); // first sweep 15 min after boot
  const iv = setInterval(() => void tick(), 24 * 60 * 60 * 1000);
  iv.unref?.();
  console.log(`[autodev] armed — sweep every ${Math.round(Number(pval("AUTO_DEV_INTERVAL_MIN", 360)))}min (max ${MAX_RUNS_PER_DAY}/day), first at +15min, kill switch AUTO_DEV=0 — report bugs: POST /api/autodev/report`);
}

/** Bugs eligible for a cycle: repeated auto-captured errors + every manual report. */
function openBugs(): AutodevBug[] {
  return state.bugs.filter(
    (b) =>
      (b.status === "new" && (b.count >= 2 || b.source === "manual")) ||
      (b.status === "attempted" && b.attempts < MAX_ATTEMPTS_PER_BUG),
  );
}

async function tick(): Promise<void> {
  if (isRunning() || !autodevEnabled() || Date.now() < nextRunAt()) return;
  const today = new Date().toISOString().slice(0, 10);
  if (state.runsDay !== today) { state.runsDay = today; state.runsCount = 0; }
  if (state.runsCount >= MAX_RUNS_PER_DAY) return; // daily safety cap (enforced from 0.6.6)
  const open = openBugs();
  if (open.length === 0) {
    console.log(`[autodev] sweep — no open bugs (${state.bugs.length} tracked, ${state.runsCount}/${MAX_RUNS_PER_DAY} fixes today)`);
    return;
  }
  const repoRoot = findRepoRoot();
  if (!repoRoot) { console.warn("[autodev] repo root not found — skip"); return; }
  g.__elliottAutodevRunning = true;
  try {
    const didWork = await runCycle(repoRoot, open[0]);
    if (didWork) {
      state.runsCount++;
      setNextRunAt(Date.now() + Math.max(30, Number(pval("AUTO_DEV_INTERVAL_MIN", 360))) * 60_000);
    } else {
      setNextRunAt(Date.now() + 10 * 60_000); // skipped early (git hygiene) — retry soon
    }
  } catch (e) {
    console.error(`[autodev] cycle failed: ${e instanceof Error ? e.message : e}`);
    setNextRunAt(Date.now() + 60 * 60_000); // retry in 1h after an infrastructure error
  } finally {
    g.__elliottAutodevRunning = false;
    saveState();
  }
}

// ─── Manual bug intake (desk UI → POST /api/autodev/report) ─────────────────

/** Enqueue a human-reported bug. Bypasses the count>=2 auto-capture gate; the
 * next cycle (kicked immediately by the caller) picks it up. */
export function reportManualBug(text: string): { ok: boolean; reason?: string; sig?: string; title?: string; deduped?: boolean } {
  let body = String(text ?? "").trim();
  if (!stateLoaded) loadState();
  if (body.length < 10) return { ok: false, reason: "description too short (min 10 chars)" };
  if (body.length > 8000) body = body.slice(0, 8000);
  const sample = `MANUAL REPORT (desk): ${body}`;
  const title = bugTitleOf(body.replace(/\s+/g, " "));
  const sig = bugSigOf(body);
  const now = Date.now();
  let deduped = false;
  const existing = state.bugs.find((b) => b.sig === sig);
  if (existing) {
    deduped = true;
    existing.count++;
    existing.lastAt = now;
    existing.sample = sample.slice(0, 1200); // keep the freshest description
    existing.source = "manual";
    if (existing.status === "fixed" || existing.status === "ignored") { existing.status = "new"; existing.attempts = 0; } // re-reported → debug again
  } else {
    state.bugs.unshift({ sig, title, sample: sample.slice(0, 1200), count: 1, firstAt: now, lastAt: now, status: "new", attempts: 0, source: "manual" });
    if (state.bugs.length > MAX_BUGS) state.bugs.length = MAX_BUGS;
  }
  saveState();
  scheduleSoon(); // pull the next sweep closer
  return { ok: true, sig, title, deduped };
}

/** Force one tick immediately (manual report → diagnose without waiting). */
export function kickAutodevNow(): boolean {
  if (!autodevEnabled()) return false;
  if (!nextRunAt()) startAutoDevScheduler();
  setNextRunAt(Math.min(nextRunAt(), Date.now()));
  void tick().catch(() => {});
  return true;
}

// ─── Status (GET /api/autodev/status — desk AUTO-DEV box) ────────────────────

export interface AutodevStatus {
  enabled: boolean;
  running: boolean;
  armed: boolean;
  nextRunAt: string | null;
  intervalMin: number;
  runsToday: number;
  maxRunsPerDay: number;
  version: string;
  repoRoot: string | null;
  llm: { url: string; model: string };
  openCount: number;
  bugs: { title: string; status: string; count: number; attempts: number; source: string; lastAt: string }[];
  lastRelease: { version: string; commit: string; note: string; at: number } | null;
  pendingRelease: { version: string; commit: string; note: string; bugTitle: string; files: string[]; at: number } | null;
}

export function autodevStatus(): AutodevStatus {
  if (!stateLoaded) loadState();
  let version = "unknown";
  try {
    version = (JSON.parse(readFileSync(path.join(findRepoRoot() ?? process.cwd(), "package.json"), "utf8")) as { version: string }).version;
  } catch { /* keep unknown */ }
  let llm = { url: "unknown", model: "unknown" };
  try { const ep = resolveLlmEndpoint(); llm = { url: ep.url, model: ep.model || LLM_MODEL_DEFAULT }; } catch { /* keep unknown */ }
  const today = new Date().toISOString().slice(0, 10);
  return {
    enabled: autodevEnabled(),
    running: isRunning(),
    armed: Boolean(nextRunAt()),
    nextRunAt: nextRunAt() ? new Date(nextRunAt()).toISOString() : null,
    intervalMin: Math.max(30, Number(pval("AUTO_DEV_INTERVAL_MIN", 360))),
    runsToday: state.runsDay === today ? state.runsCount : 0,
    maxRunsPerDay: MAX_RUNS_PER_DAY,
    version,
    repoRoot: findRepoRoot(),
    llm,
    openCount: openBugs().length,
    bugs: state.bugs.slice(0, 15).map((b) => ({ title: b.title, status: b.status, count: b.count, attempts: b.attempts, source: b.source ?? "auto", lastAt: new Date(b.lastAt).toISOString() })),
    lastRelease: state.lastRelease,
    pendingRelease: state.pendingRelease,
  };
}

// ─── Git plumbing ────────────────────────────────────────────────────────────

async function git(repoRoot: string, args: string[], timeoutMs = 120_000): Promise<string> {
  const { stdout } = await execFileP("git", ["-c", "user.name=elliott-autodev", "-c", "user.email=autodev@elliott.local", ...args], { cwd: repoRoot, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 });
  return stdout;
}

async function repoHygiene(repoRoot: string): Promise<boolean> {
  const localOnly = process.env.AUTODEV_PUSH !== "1";
  try { await git(repoRoot, ["fetch", "origin", "main"], 60_000); } catch {
    if (!localOnly) return false;
    console.log("[autodev] fetch origin failed - local-only, continue clean-tree check only");
  }
  const dirty = (await git(repoRoot, ["status", "--porcelain", "--untracked-files=no"])).trim(); // FIX: chi check tracked, bo qua file rac untracked
  if (dirty) {
    console.warn("[autodev] working tree is dirty — refusing to modify or reset it");
    return false;
  }
  if (localOnly) {
    console.log("[autodev] local-only (AUTODEV_PUSH!=1) - skip HEAD==origin/main check, chi can clean tree");
    return true;
  }
  const head = (await git(repoRoot, ["rev-parse", "HEAD"])).trim();
  const upstream = (await git(repoRoot, ["rev-parse", "origin/main"])).trim();
  if (head !== upstream) {
    console.warn("[autodev] HEAD differs from origin/main — refusing to overwrite local commits");
    return false;
  }
  return true;
}

// ─── LLM patch proposal ──────────────────────────────────────────────────────

const AUTO_DEV_SCHEMA = {
  type: "object",
  properties: {
    analysis: { type: "string" },
    risk: { type: "string", enum: ["low", "medium", "high"] },
    bump: { type: "string", enum: ["patch", "minor"] },
    releaseNote: { type: "string" },
    edits: {
      type: "array",
      items: {
        type: "object",
        properties: { path: { type: "string" }, search: { type: "string" }, replace: { type: "string" } },
        required: ["path", "search", "replace"],
      },
    },
  },
  required: ["analysis", "risk", "bump", "releaseNote", "edits"],
};

const SYSTEM_PROMPT = [
  "You are AUTO-DEV, the self-repair engineer of Elliott — a Next.js 16 + Prisma/SQLite crypto paper-trading bot (Binance/Bybit data, Telegram alerts).",
  "You get ONE runtime error with its stack and the relevant source files. Produce a MINIMAL surgical fix.",
  "Rules: never change trading money math semantics (staking, pnl, liquidation), environment files, deployment, or Prisma schema; if a fix requires that, leave edits empty and explain why.",
  "Risk is informational; a non-empty patch is auto-applied only after path/size validation and the full build + test gate pass. Do not use risk:'high' as a substitute for evidence.",
  "Each edit must be a search/replace pair where `search` is an EXACT snippet that occurs EXACTLY ONCE in the file.",
  "Keep the total patch under 80 changed lines. English comments only, match the existing code style.",
  "Respond with ONLY one JSON object matching the given schema: {analysis, risk:'low'|'medium'|'high', bump:'patch'|'minor', releaseNote, edits:[{path, search, replace}]}.",
  "releaseNote: one line for the changelog, English, <=120 chars, no markdown.",
].join(" ");

function buildUserPrompt(bug: AutodevBug, files: { path: string; content: string }[], recentCommits: string): string {
  const fileBlocks = files
    .map((f) => `───── ${f.path} ─────\n${f.content}`)
    .join("\n\n");
  const dbUrl = process.env.DATABASE_URL;
  let runtimeDbCheck = "DATABASE_URL is unset in this server process.";
  if (dbUrl?.startsWith("file:")) {
    const rawPath = dbUrl.slice(5).split("?")[0];
    if (!rawPath || rawPath === ":memory:") {
      runtimeDbCheck = "DATABASE_URL is configured as a SQLite in-memory URL.";
    } else {
      const dbPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(process.cwd(), rawPath);
      let parentWritable = false;
      try { accessSync(path.dirname(dbPath), fsConstants.W_OK); parentWritable = true; } catch { /* diagnostic only */ }
      runtimeDbCheck =
        `DATABASE_URL is configured as a SQLite file URL; target exists: ${existsSync(dbPath) ? "yes" : "no"}; ` +
        `parent directory writable: ${parentWritable ? "yes" : "no"}.`;
    }
  } else if (dbUrl) {
    runtimeDbCheck = "DATABASE_URL is set but is not a SQLite file URL.";
  }
  return [
    `RUNTIME ERROR (seen ${bug.count}x, last ${new Date(bug.lastAt).toISOString()}):`,
    bug.sample,
    "",
    `RUNTIME DATABASE CHECK (same Node process; do not infer beyond these facts):\n${runtimeDbCheck}`,
    "",
    `RECENT COMMITS:\n${recentCommits}`,
    "",
    fileBlocks,
  ].join("\n");
}

async function proposePatch(bug: AutodevBug, files: { path: string; content: string }[], recentCommits: string): Promise<AutodevProposal | null> {
  const ep = resolveLlmEndpoint();
  const modelId = await resolveLlmModel(ep.url, ep.model || LLM_MODEL_DEFAULT);
  const started = Date.now();
  const pr: PoolResult = await chatWithPool(
    { system: SYSTEM_PROMPT, user: buildUserPrompt(bug, files, recentCommits), temperature: 0.2, maxTokens: 4096, schema: AUTO_DEV_SCHEMA, schemaName: "autodev_patch" },
    { primary: poolPrimary(ep.url, modelId), timeoutMs: 240_000, schemaFirst: true, schemaRetry: true },
  );
  if (!pr.ok || !pr.res) {
    console.warn(`[autodev] pool exhausted: ${pr.detail ?? "unknown"} (tried ${pr.tried.join(",")})`);
    return null;
  }
  const j = (await pr.res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
  const content = j?.choices?.[0]?.message?.content ?? "";
  const obj = extractJsonObject(content);
  if (!obj) { console.warn("[autodev] LLM reply was not valid JSON"); return null; }
  const proposal: AutodevProposal = {
    analysis: String(obj.analysis ?? ""),
    risk: (obj.risk === "high" || obj.risk === "medium" ? obj.risk : "low") as AutodevProposal["risk"],
    bump: obj.bump === "minor" ? "minor" : "patch",
    releaseNote: String(obj.releaseNote ?? "").slice(0, 200) || `fix: ${bug.title}`,
    edits: Array.isArray(obj.edits)
      ? (obj.edits as Record<string, unknown>[]).map((e) => ({ path: String(e.path ?? ""), search: String(e.search ?? ""), replace: String(e.replace ?? "") }))
      : [],
  };
  console.log(`[autodev] proposal from ${pr.member} (${pr.model}) risk=${proposal.risk} bump=${proposal.bump} edits=${proposal.edits.length} in ${((Date.now() - started) / 1000).toFixed(1)}s — ${proposal.analysis.slice(0, 120)}`);
  return proposal;
}

// ─── Verify (build + tests) ──────────────────────────────────────────────────

async function verify(repoRoot: string): Promise<{ ok: boolean; log: string }> {
  try {
    const { stdout } = await execFileP("bash", ["-lc", "bun run build && npm test"], { cwd: repoRoot, timeout: 15 * 60_000, maxBuffer: 16 * 1024 * 1024 });
    return { ok: true, log: stdout.slice(-4000) };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, log: `${err.stdout ?? ""}\n${err.stderr ?? ""}\n${err.message ?? ""}`.slice(-4000) };
  }
}

// ─── The cycle ───────────────────────────────────────────────────────────────

async function runCycle(repoRoot: string, bug: AutodevBug): Promise<boolean> {
  console.log(`[autodev] cycle start — bug: ${bug.title} (x${bug.count})`);
  if (!(await repoHygiene(repoRoot))) {
    console.warn("[autodev] repository is not clean (local-only: AUTODEV_PUSH=false, synced check skipped) — skip this cycle");
    return false;
  }
  // context: files from stack + recent commits
  const stackFrames = parseStackFrames(bug.sample, repoRoot);
  const stackFiles = stackFrames.map((frame) => frame.path)
    .filter((f, i, all) => all.indexOf(f) === i && pathAllowed(f) && existsSync(path.join(repoRoot, f)));
  const fallback = ["src/lib/engine.ts", "src/lib/autotrade.ts", "src/lib/llm.ts"].filter((f) => existsSync(path.join(repoRoot, f)));
  const rels = (stackFiles.length ? stackFiles : fallback).slice(0, 3);
  const files = rels.map((rel) => {
    const raw = readFileSync(path.join(repoRoot, rel), "utf8");
    const lines = stackFrames.filter((frame) => frame.path === rel).map((frame) => frame.line);
    return { path: rel, content: sourceContext(raw, lines) };
  });
  const recentCommits = await git(repoRoot, ["log", "--oneline", "-5"]).catch(() => "");

  bug.attempts++;
  bug.status = "attempted";
  saveState();

  const proposal = await proposePatch(bug, files, recentCommits);
  if (!proposal) { console.warn("[autodev] no usable proposal — bug stays queued"); return false; }

  if (proposal.edits.length === 0) {
    tg(`⚠️ <b>AUTO-DEV could not produce a code patch</b>\n🐞 ${bug.title}\n🧠 ${proposal.analysis.slice(0, 300)}\n(risk=${proposal.risk} — no edits to validate or apply)`);
    bug.status = "ignored";
    saveState();
    return false;
  }

  const check = validateProposal(proposal, repoRoot);
  if (!check.ok) {
    console.warn(`[autodev] proposal rejected: ${check.errors.join("; ")}`);
    if (bug.attempts >= MAX_ATTEMPTS_PER_BUG) {
      tg(`🧪 <b>AUTO-DEV gave up</b> on 🐞 ${bug.title}\nReason: ${check.errors.slice(0, 3).join("; ")}`);
      bug.status = "ignored";
      saveState();
    }
    return false;
  }

  const prevVersion = (JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as { version: string }).version;
  const originals = new Map(
    proposal.edits.map((edit) => {
      const rel = String(edit.path).replace(/^\//, "");
      return [rel, readFileSync(path.join(repoRoot, rel), "utf8")] as const;
    }),
  );
  const touched = applyEdits(proposal, repoRoot);
  console.log(`[autodev] applied ${touched.length} file(s) — verifying (build + tests)…`);
  const v = await verify(repoRoot);
  if (!v.ok) {
    for (const [rel, content] of originals) writeFileSync(path.join(repoRoot, rel), content, "utf8");
    console.error(`[autodev] verification FAILED — proposed files restored. Log tail:\n${v.log.slice(-600)}`);
    if (bug.attempts >= MAX_ATTEMPTS_PER_BUG) {
      tg(`🧪 <b>AUTO-DEV verification failed twice</b> — gave up on 🐞 ${bug.title}`);
      bug.status = "ignored";
      saveState();
    }
    return false;
  }

  // bump version + commit + push
  const newVersion = nextVersion(prevVersion, proposal.bump);
  const pkgPath = path.join(repoRoot, "package.json");
  const pkgRaw = readFileSync(pkgPath, "utf8");
  writeFileSync(pkgPath, `${JSON.stringify({ ...JSON.parse(pkgRaw), version: newVersion }, null, 2)}\n`, "utf8");
  const prevCommit = (await git(repoRoot, ["rev-parse", "--short", "HEAD"])).trim(); // rollback target for autodev-update.sh
  await git(repoRoot, ["add", ...touched, "package.json"]);
  const commitMsg = `autodev(${newVersion}): fix ${bug.title.slice(0, 80)}\n\n${proposal.analysis.slice(0, 300)}\n\nRelease note: ${proposal.releaseNote}\nBug seen ${bug.count}x. Verified: bun build + npm test.`;
  await git(repoRoot, ["commit", "-m", commitMsg]);
  const commit = (await git(repoRoot, ["rev-parse", "--short", "HEAD"])).trim();
  try {
    if (process.env.AUTODEV_PUSH === "1") { await git(repoRoot, ["push", "origin", "main"], 180_000); } else { console.log("[autodev] AUTODEV_PUSH!=1 - da commit local, KHONG push"); }
  } catch (e) {
    console.error(`[autodev] push failed: ${e instanceof Error ? e.message : e} — verified commit remains local`);
    tg(`🚫 <b>AUTO-DEV push failed</b> for ${newVersion} — verified commit ${commit} remains local; inspect Git credentials/state before retrying.`);
    return false;
  }

  bug.status = "fixed";
  state.pendingRelease = { version: newVersion, commit, note: proposal.releaseNote, bugTitle: bug.title, files: touched, at: Date.now() };
  saveState();

  // self-update: rebuild + restart via deploy script (passwordless sudo; if the
  // sudoers rule is missing the push is still live and the boot check reports it)
  const child = process.env.AUTODEV_DEPLOY === "1" ? spawnProc("sudo", ["-n", "bash", "deploy/autodev-update.sh", prevCommit], { cwd: repoRoot, detached: true, stdio: "ignore" }) : ({ pid: undefined } as any); if (process.env.AUTODEV_DEPLOY !== "1") console.log("[autodev] AUTODEV_DEPLOY!=1 - KHONG tu cap nhat VPS");
  child.on?.("error", () => {}); // ENOENT/EACCES — release note still announced at next boot
  child.unref?.();
  console.log(`[autodev] pushed ${commit} (${newVersion}) — self-update spawned (pid ${child.pid ?? "n/a"})`);
  return true;
}

// ─── Boot check — announce release or rollback ───────────────────────────────

export function bootAutodevCheck(): void {
  loadState();
  const pending = state.pendingRelease;
  if (!pending) return;
  const version = (JSON.parse(readFileSync(path.join(findRepoRoot() ?? process.cwd(), "package.json"), "utf8")) as { version: string }).version;
  if (version === pending.version) {
    tg(
      `🚀 <b>Elliott ${pending.version} is live</b> (autodev ${pending.commit})\n` +
      `🐞 Fixed: ${pending.bugTitle}\n📝 Release note: ${pending.note}\n📁 Files: ${pending.files.join(", ")}\n✅ Verified: bun build + npm test`,
    );
    state.lastRelease = { version: pending.version, commit: pending.commit, note: pending.note, at: Date.now() };
    state.pendingRelease = null;
  } else {
    tg(`🛑 <b>AUTO-DEV update ${pending.version} did NOT come up</b> — service still on ${version}. Check deploy/autodev-update.sh logs for rollback status.`);
    state.pendingRelease = null;
  }
  saveState();
}
