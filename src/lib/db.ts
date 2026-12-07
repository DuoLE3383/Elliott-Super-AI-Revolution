import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from '@prisma/client'
import { backupFileName, corruptDbHint, isCorruptDbError, selectBackupsToPrune } from "./db-hardening";

// query logging floods the pm2 log in production (every poll of every route) —
// keep it for dev only, or opt back in with DEBUG_PRISMA=1
const wantQueryLog =
  process.env.NODE_ENV !== "production" || process.env.DEBUG_PRISMA === "1"

// ─── Self-healing schema bootstrap ───────────────────────────────────────────
// Production kept failing with P2021 "The table main.Suggestion does not
// exist" whenever the process pointed at a SQLite file that `prisma db push`
// had never touched (pm2/systemd cwd vs repo, an old .env, a fresh data dir).
// update.sh already syncs the schema at deploy time — but one wrong cwd was
// enough to break it again. The app now guarantees its own schema: on the
// first DB touch it creates every MISSING table through the very same
// DATABASE_URL this process uses, so "pushed into the wrong DB" is
// impossible by construction. Mirrors prisma/schema.prisma exactly; when you
// add a model/column there, mirror it below (update.sh's `prisma db push`
// stays the migration path for column changes on existing DBs — CREATE IF
// NOT EXISTS cannot add columns).
const SCHEMA_SQL: string[] = [
  `CREATE TABLE IF NOT EXISTS "User" ("id" TEXT NOT NULL PRIMARY KEY, "email" TEXT NOT NULL, "name" TEXT, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email")`,
  `CREATE TABLE IF NOT EXISTS "Post" ("id" TEXT NOT NULL PRIMARY KEY, "title" TEXT NOT NULL, "content" TEXT, "published" BOOLEAN NOT NULL DEFAULT false, "authorId" TEXT NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS "Suggestion" ("id" TEXT NOT NULL PRIMARY KEY, "symbol" TEXT NOT NULL, "interval" TEXT NOT NULL, "bias" TEXT NOT NULL, "prob" REAL NOT NULL, "confidence" REAL NOT NULL, "slPct" REAL NOT NULL, "tpPct" REAL NOT NULL, "atrKey" REAL NOT NULL, "atrPeriod" INTEGER NOT NULL, "smaFilter" BOOLEAN NOT NULL, "smaPeriod" INTEGER NOT NULL, "acc" REAL NOT NULL, "auc" REAL NOT NULL, "horizonBars" INTEGER NOT NULL, "entryPrice" REAL NOT NULL, "applied" BOOLEAN NOT NULL DEFAULT false, "appliedAt" DATETIME, "outcome" TEXT, "exitPrice" REAL, "pnlPct" REAL, "resolvedAt" DATETIME, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "Suggestion_symbol_interval_createdAt_idx" ON "Suggestion"("symbol", "interval", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Suggestion_outcome_idx" ON "Suggestion"("outcome")`,
  `CREATE TABLE IF NOT EXISTS "FinetuneRun" ("id" TEXT NOT NULL PRIMARY KEY, "symbol" TEXT NOT NULL, "interval" TEXT NOT NULL, "kind" TEXT NOT NULL DEFAULT 'train', "samples" INTEGER NOT NULL, "valSamples" INTEGER NOT NULL, "acc" REAL NOT NULL, "auc" REAL NOT NULL, "logloss" REAL NOT NULL, "trees" INTEGER NOT NULL, "horizon" INTEGER NOT NULL, "importance" TEXT NOT NULL, "params" TEXT NOT NULL, "applied" BOOLEAN NOT NULL DEFAULT false, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "FinetuneRun_symbol_interval_createdAt_idx" ON "FinetuneRun"("symbol", "interval", "createdAt")`,
  `CREATE TABLE IF NOT EXISTS "AutoTrade" ("id" TEXT NOT NULL PRIMARY KEY, "symbol" TEXT NOT NULL, "interval" TEXT NOT NULL, "side" TEXT NOT NULL, "entryPrice" REAL NOT NULL, "entryTime" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "slPct" REAL NOT NULL, "tpPct" REAL NOT NULL, "leverage" REAL NOT NULL DEFAULT 1, "stakePct" REAL NOT NULL DEFAULT 100, "status" TEXT NOT NULL DEFAULT 'open', "exitPrice" REAL, "exitTime" DATETIME, "pnlPct" REAL, "exitKind" TEXT, "prob" REAL, "acc" REAL, "auc" REAL, "score" REAL, "capitalBefore" REAL, "capitalAfter" REAL, "stakeAmt" REAL, "llmVerdict" TEXT, "llmReason" TEXT, "autopsy" TEXT, "methodId" TEXT, "exitBasis" TEXT, "exitTriggerPrice" REAL, "exitFillPrice" REAL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "AutoTrade_methodId_idx" ON "AutoTrade"("methodId")`,
  `CREATE INDEX IF NOT EXISTS "AutoTrade_status_createdAt_idx" ON "AutoTrade"("status", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "AutoTrade_symbol_interval_idx" ON "AutoTrade"("symbol", "interval")`,
  `CREATE TABLE IF NOT EXISTS "BcastVerdict" ("id" TEXT NOT NULL PRIMARY KEY, "symbol" TEXT NOT NULL, "interval" TEXT NOT NULL, "side" TEXT NOT NULL, "score" REAL NOT NULL, "auc" REAL NOT NULL, "acc" REAL NOT NULL, "verdict" TEXT NOT NULL, "reason" TEXT NOT NULL, "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "BcastVerdict_symbol_interval_key" ON "BcastVerdict"("symbol", "interval")`,
  `CREATE INDEX IF NOT EXISTS "BcastVerdict_verdict_idx" ON "BcastVerdict"("verdict")`,
  // 0.2.32 — dem tich luy tin hieu server already quet thay per combo (KPI "tong")
  `CREATE TABLE IF NOT EXISTS "SignalTotal" ("symbol" TEXT NOT NULL, "interval" TEXT NOT NULL, "total" INTEGER NOT NULL DEFAULT 0, "updatedAt" DATETIME NOT NULL, PRIMARY KEY ("symbol", "interval"))`,
  // 0.2.36 — luu bai phan tich LLM (before gio dive chay xong is mat)
  `CREATE TABLE IF NOT EXISTS "DiveReport" ("id" TEXT NOT NULL PRIMARY KEY, "source" TEXT NOT NULL, "model" TEXT NOT NULL, "ok" BOOLEAN NOT NULL, "ms" INTEGER NOT NULL, "text" TEXT NOT NULL, "detail" TEXT, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "DiveReport_source_createdAt_idx" ON "DiveReport"("source", "createdAt")`,
  // 0.2.36 — Strategy Lab: ung vien chien luoc A/B (grid + feature-driven)
  `CREATE TABLE IF NOT EXISTS "StrategyVariant" ("id" TEXT NOT NULL PRIMARY KEY, "symbol" TEXT NOT NULL, "interval" TEXT NOT NULL, "name" TEXT NOT NULL, "hypothesis" TEXT NOT NULL, "sourceFeature" TEXT NOT NULL DEFAULT '', "config" TEXT NOT NULL, "baseline" BOOLEAN NOT NULL DEFAULT false, "scored" BOOLEAN NOT NULL DEFAULT false, "metrics" TEXT, "applied" BOOLEAN NOT NULL DEFAULT false, "appliedAt" DATETIME, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "scoredAt" DATETIME)`,
  `CREATE INDEX IF NOT EXISTS "StrategyVariant_symbol_interval_createdAt_idx" ON "StrategyVariant"("symbol", "interval", "createdAt")`,
  // 0.2.52 — self-improve agent log
  `CREATE TABLE IF NOT EXISTS "ImproveEvent" ("id" TEXT NOT NULL PRIMARY KEY, "kind" TEXT NOT NULL, "methodId" TEXT NOT NULL DEFAULT '', "detail" TEXT NOT NULL, "note" TEXT NOT NULL DEFAULT '', "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "ImproveEvent_kind_createdAt_idx" ON "ImproveEvent"("kind", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "ImproveEvent_createdAt_idx" ON "ImproveEvent"("createdAt")`,
  // 0.2.54 — nhat ky vong tu tien hoa (promote/keep/confirm/revert)
  `CREATE TABLE IF NOT EXISTS "EvolveLog" ("id" TEXT NOT NULL PRIMARY KEY, "combo" TEXT NOT NULL, "decision" TEXT NOT NULL, "name" TEXT NOT NULL DEFAULT '', "detail" TEXT NOT NULL DEFAULT '', "cfgBefore" TEXT NOT NULL DEFAULT '', "cfgAfter" TEXT NOT NULL DEFAULT '', "metrics" TEXT, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "EvolveLog_createdAt_idx" ON "EvolveLog"("createdAt")`,
  // 0.2.86 — vi von dry-run (mot dong id "wallet"): von after lan reset gan most,
  // live qua pm2 restart; readAutoState dung lam fallback when book trade trong
  `CREATE TABLE IF NOT EXISTS "DryRunState" ("id" TEXT NOT NULL PRIMARY KEY, "capital" REAL NOT NULL, "resetAt" DATETIME NOT NULL, "note" TEXT NOT NULL DEFAULT '')`,
  // 0.2.93 — book dry-run CHIEN LUOC A (Vulcan/DonchianBreakout port) — tach bang
  // khoi AutoTrade (book B) to hai engine not dung chuoi von of nhau
  `CREATE TABLE IF NOT EXISTS "VulcanBook" ("id" TEXT NOT NULL PRIMARY KEY, "symbol" TEXT NOT NULL, "side" TEXT NOT NULL, "entryPrice" REAL NOT NULL, "entryTime" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "status" TEXT NOT NULL DEFAULT 'open', "stopPrice" REAL NOT NULL, "peak" REAL NOT NULL DEFAULT 0, "trailArmed" BOOLEAN NOT NULL DEFAULT false, "exitPrice" REAL, "exitTime" DATETIME, "exitKind" TEXT, "movePct" REAL, "roePct" REAL, "capitalBefore" REAL, "capitalAfter" REAL, "stakeAmt" REAL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "VulcanBook_symbol_status_idx" ON "VulcanBook"("symbol", "status")`,
  `CREATE INDEX IF NOT EXISTS "VulcanBook_status_entryTime_idx" ON "VulcanBook"("status", "entryTime")`,
  // 0.3.0 — soi guong schema.prisma cho HAI model 0.2.97 con thieu (DB new
  // bootstrapped luc before not has bang this → quet book C / book LIVE gay
  // "table does not exist" cho toi when ai that chay prisma db push):
  `CREATE TABLE IF NOT EXISTS "WyckoffBook" ("id" TEXT NOT NULL PRIMARY KEY, "symbol" TEXT NOT NULL, "side" TEXT NOT NULL, "trigger" TEXT NOT NULL, "score" REAL NOT NULL DEFAULT 0, "breadth" REAL, "entryPrice" REAL NOT NULL, "entryTime" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "status" TEXT NOT NULL DEFAULT 'open', "stopPrice" REAL NOT NULL, "stopKind" TEXT NOT NULL DEFAULT 'accum', "accumLow" REAL NOT NULL DEFAULT 0, "peak" REAL NOT NULL DEFAULT 0, "trailArmed" BOOLEAN NOT NULL DEFAULT false, "exitPrice" REAL, "exitTime" DATETIME, "exitKind" TEXT, "exitReason" TEXT, "movePct" REAL, "pnlPct" REAL, "capitalBefore" REAL, "capitalAfter" REAL, "stakeAmt" REAL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "WyckoffBook_symbol_status_idx" ON "WyckoffBook"("symbol", "status")`,
  `CREATE INDEX IF NOT EXISTS "WyckoffBook_status_entryTime_idx" ON "WyckoffBook"("status", "entryTime")`,
  `CREATE TABLE IF NOT EXISTS "LiquidBook" ("id" TEXT NOT NULL PRIMARY KEY, "symbol" TEXT NOT NULL, "side" TEXT NOT NULL, "trigger" TEXT NOT NULL, "score" REAL NOT NULL DEFAULT 0, "breadth" REAL, "entryPrice" REAL NOT NULL, "entryTime" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "status" TEXT NOT NULL DEFAULT 'open', "stopPrice" REAL NOT NULL, "tpPrice" REAL NOT NULL, "peak" REAL NOT NULL DEFAULT 0, "trailArmed" BOOLEAN NOT NULL DEFAULT false, "exitPrice" REAL, "exitTime" DATETIME, "exitKind" TEXT, "exitReason" TEXT, "movePct" REAL, "pnlPct" REAL, "capitalBefore" REAL, "capitalAfter" REAL, "stakeAmt" REAL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "LiquidBook_symbol_status_idx" ON "LiquidBook"("symbol", "status")`,
  `CREATE INDEX IF NOT EXISTS "LiquidBook_status_entryTime_idx" ON "LiquidBook"("status", "entryTime")`,

  // C2 fix — bang CapitalState (schema.prisma dong 413) thieu in bootstrap:
  // DB tu sinh not has bang → moi query capitalState gay P2021. Mirror correct
  // model Prisma to bootstrap tao DB khop schema.prisma 1:1.
  `CREATE TABLE IF NOT EXISTS "CapitalState" ("id" TEXT NOT NULL PRIMARY KEY, "equity" REAL NOT NULL, "settled" REAL NOT NULL, "openMargin" REAL NOT NULL DEFAULT 0, "unrealized" REAL NOT NULL DEFAULT 0, "updatedAt" DATETIME NOT NULL)`,

  // VENUE-ROUTE — LiveBook có cột venue (sàn thật của mirror, default binance)
  `CREATE TABLE IF NOT EXISTS "LiveBook" ("id" TEXT NOT NULL PRIMARY KEY, "symbol" TEXT NOT NULL, "side" TEXT NOT NULL, "entryPrice" REAL NOT NULL, "entryTime" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "status" TEXT NOT NULL DEFAULT 'open', "qty" REAL NOT NULL, "notional" REAL NOT NULL DEFAULT 0, "leverage" REAL NOT NULL DEFAULT 1, "binanceOrderId" TEXT, "dryRunTradeId" TEXT, "venue" TEXT NOT NULL DEFAULT 'binance', "exitPrice" REAL, "exitTime" DATETIME, "exitKind" TEXT, "binanceExitOrderId" TEXT, "movePct" REAL, "roePct" REAL, "balanceBefore" REAL, "balanceAfter" REAL, "note" TEXT, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "LiveBook_symbol_status_idx" ON "LiveBook"("symbol", "status")`,
  `CREATE INDEX IF NOT EXISTS "LiveBook_status_entryTime_idx" ON "LiveBook"("status", "entryTime")`,
];

// ─── Add cot cho DB DA TON TAI (0.2.28 autopsy) ────────────────────────────
// CREATE IF NOT EXISTS not dung bang old → cot new must ALTER TABLE ADD
// COLUMN. Deploy above VPS only is git pull + build + pm2 restart (not ai chay
// `prisma db push`), should bootstrap tu chay cac ALTER below here luc boot.
// SQLite ADD COLUMN is tuc thoi voi cot nullable — not khoa bang.
// 0.2.31: hoi `PRAGMA table_info` TRUOC to only ALTER cot con thieu — cot already
// has is correct nhu mong doi, but mot ALTER thua still du to Prisma client in
// `prisma:error … duplicate column name` do chot in log build/pm2 (logger
// of client chay TRUOC catch of ta). Not query that bai ⇒ not log do.
const SCHEMA_COLUMNS: { table: string; column: string; ddl: string }[] = [
  { table: "AutoTrade", column: "llmVerdict", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "llmVerdict" TEXT` },
  { table: "AutoTrade", column: "llmReason", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "llmReason" TEXT` },
  { table: "AutoTrade", column: "autopsy", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "autopsy" TEXT` },
  { table: "AutoTrade", column: "methodId", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "methodId" TEXT` },
  // 0.3.3 — TP1 partial → runner (trade-mgmt.ts)
  { table: "AutoTrade", column: "p1Pct", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "p1Pct" REAL` },
  { table: "AutoTrade", column: "p1Share", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "p1Share" REAL` },
  { table: "AutoTrade", column: "tp2Pct", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "tp2Pct" REAL` },
  { table: "AutoTrade", column: "trailPct", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "trailPct" REAL` },
  // C2 fix — 3 cot exit schema.prisma (dong 109-111) thieu in bootstrap:
  // closeTradeDirect write 3 truong this o MOI lan close — DB tu sinh thieu cot is
  // MOI lan close gay P2022 "column does not exist", trade tich ket not gioi han.
  { table: "AutoTrade", column: "exitBasis", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "exitBasis" TEXT` },
  { table: "AutoTrade", column: "exitTriggerPrice", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "exitTriggerPrice" REAL` },
  { table: "AutoTrade", column: "exitFillPrice", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "exitFillPrice" REAL` },
  // C2 fix (cont) — AutoTrade (book B) on legacy DB also missing stakeAmt: SCHEMA_SQL
  // cannot ALTER, old DB missing column breaks stake/settle/findMany with P2022 on first query
  // (test-db-migrate catches this).
  { table: "AutoTrade", column: "stakeAmt", ddl: `ALTER TABLE "AutoTrade" ADD COLUMN "stakeAmt" REAL` },
  // C2 fix — stakeAmt for 3 books A/C/D on DBs ALREADY EXISTING created before migration
  // (DB new already has san in CREATE TABLE; DB old thieu cot is settle/locked gay).
  { table: "VulcanBook", column: "stakeAmt", ddl: `ALTER TABLE "VulcanBook" ADD COLUMN "stakeAmt" REAL` },
  { table: "WyckoffBook", column: "stakeAmt", ddl: `ALTER TABLE "WyckoffBook" ADD COLUMN "stakeAmt" REAL` },
  { table: "LiquidBook", column: "stakeAmt", ddl: `ALTER TABLE "LiquidBook" ADD COLUMN "stakeAmt" REAL` },
  // VENUE-ROUTE — cột venue của LiveBook cho DB đã tồn tại (default binance =
  // mọi row cũ giữ nguyên hành vi mirror qua binance-live như trước)
  { table: "LiveBook", column: "venue", ddl: `ALTER TABLE "LiveBook" ADD COLUMN "venue" TEXT NOT NULL DEFAULT 'binance'` },
];
const MODEL_TABLES = ["User", "Post", "Suggestion", "FinetuneRun", "AutoTrade", "BcastVerdict", "SignalTotal", "DiveReport", "StrategyVariant", "ImproveEvent", "EvolveLog", "DryRunState", "VulcanBook", "WyckoffBook", "LiquidBook", "LiveBook", "CapitalState"];
/** exported for the /api health diagnostic */
export { MODEL_TABLES };

const isP2021 = (e: unknown): boolean =>
  typeof e === "object" && e != null && (e as { code?: string }).code === "P2021";

/** Best-effort: make sure the SQLite file's parent dir exists so a fresh
 * DATABASE_URL cannot fail with "unable to open database file". Absolute
 * paths (what .env/install write) are used as-is; relative ones resolve
 * against the process cwd. */
function ensureSqliteDir(url: string | undefined): void {
  if (!url?.startsWith("file:")) return;
  let p = url.slice(5);
  const q = p.indexOf("?");
  if (q >= 0) p = p.slice(0, q);
  if (!p || p === ":memory:") return;
  try {
    const abs = path.isAbsolute(p) ? p : path.resolve(/*turbopackIgnore: true*/ process.cwd(), p);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
  } catch {
    // read-only FS or odd URL — the bootstrap will surface the real error
  }
}

let schemaReady: Promise<void> | null = null;

// ─── 0.2.92 — DB HARDENING ──────────────────────────────────────────────────
// WAL + busy_timeout decrease xung dot write between engine and luong read dashboard;
// integrity_check luc boot phat current corrupt SOM; VACUUM INTO each ngay tao
// ban .db sach (giu 7 ban) in <thu_muc_db>/backups — VACUUM INTO an toan
// when app in progress chay, and tu fail voi thong bao ro if DB already hong.

let backupTimer: ReturnType<typeof setInterval> | null = null;

/** Duong dan tuyet doi of file SQLite tu DATABASE_URL (null if not must file). */
function sqliteDbPath(): string | null {
  const url = process.env.DATABASE_URL;
  if (!url?.startsWith("file:")) return null;
  let p = url.slice(5);
  const q = p.indexOf("?");
  if (q >= 0) p = p.slice(0, q);
  if (!p || p === ":memory:") return null;
  return path.isAbsolute(p) ? p : path.resolve(process.cwd(), p);
}

async function hardenSqlite(base: PrismaClient): Promise<void> {
  try {
    for (const pragma of ["PRAGMA journal_mode=WAL", "PRAGMA busy_timeout=5000", "PRAGMA synchronous=NORMAL"]) {
      await base.$queryRawUnsafe(pragma);
    }
    // 0.2.100 — next build open 17 worker song song: integrity/backup only has y
    // nghia o RUNTIME. Build phase skip — het spam luc collect page data.
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    const rows = await base
      .$queryRawUnsafe<Array<Record<string, unknown>>>("PRAGMA integrity_check")
      .catch(() => null);
    if (rows) {
      // 0.2.100 — SUA BAO HONG AO: Prisma tra correct ten cot SQLite is
      // "integrity_check" (chung thuc bang client that), KHONG must "integrity"
      // nhu code old read → moi row deu thanh "error" voi chi tiet trong — DB khoe
      // also is gao DATABASE CORRUPT after each luot build/restart.
      const valOf = (r: Record<string, unknown>): unknown => r.integrity_check ?? r.integrity ?? Object.values(r)[0];
      const bad = rows.filter((r) => String(valOf(r) ?? "") !== "ok");
      if (bad.length > 0) {
        const sample = bad.slice(0, 2).map((r) => String(valOf(r))).join(" | ");
        console.error(
          `[db] integrity_check — DATABASE CORRUPT (${bad.length} error: ${sample}) — backup will that bai toi when sua: ${corruptDbHint(sqliteDbPath() ?? undefined)}`,
        );
      } else {
        console.warn("[db] integrity_check — ok (WAL + busy_timeout enabled)");
      }
    }
  } catch (e) {
    if (isCorruptDbError(e)) {
      console.error(`[db] integrity_check — DATABASE CORRUPT: ${e instanceof Error ? e.message : String(e)} — ${corruptDbHint(sqliteDbPath() ?? undefined)}`);
    } else {
      console.warn(`[db] harden — pragma not applied: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** Backup hang ngay qua VACUUM INTO — 1 file/ngay, giu 7 ban new most. */
async function backupDatabase(base: PrismaClient): Promise<void> {
  try {
    const dbPath = sqliteDbPath();
    if (!dbPath) return;
    const dir = path.join(path.dirname(dbPath), "backups");
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, backupFileName(new Date()));
    if (!fs.existsSync(target)) {
      await base.$queryRawUnsafe(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      console.warn(`[db] backup — ${target}`);
    }
    const stale = selectBackupsToPrune(
      fs.readdirSync(dir).filter((f) => /^elliott-\d{4}-\d{2}-\d{2}\.db$/.test(f)),
      7,
    );
    for (const f of stale) {
      try {
        fs.unlinkSync(path.join(dir, f));
      } catch {
        // file in progress is process different read — skip, luot after don tiep
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (isCorruptDbError(e)) console.error(`[db] backup FAILED — DB corrupt, needs .recover: ${corruptDbHint(sqliteDbPath() ?? undefined)}`);
    else console.warn(`[db] backup failed (non-blocking): ${msg}`);
  }
}

function scheduleDailyBackup(base: PrismaClient): void {
  if (backupTimer) return;
  backupTimer = setInterval(() => void backupDatabase(base), 24 * 3_600_000);
  backupTimer.unref?.(); // not giu process live only because timer
}

async function runBootstrap(base: PrismaClient): Promise<void> {
  ensureSqliteDir(process.env.DATABASE_URL);
  const before = new Set<string>(
    (await base.$queryRawUnsafe<{ name: string }[]>(
      "SELECT name FROM sqlite_master WHERE type='table'",
    ))?.map((r) => r.name) ?? [],
  );
  for (const stmt of SCHEMA_SQL) await base.$executeRawUnsafe(stmt);
  // ALTER cho DB old — only cot THIEU (already hoi PRAGMA before); catch giu lai lam
  // luoi an toan cho race hiem (2 process bootstrap same luc)
  const existingCols = new Map<string, Set<string>>();
  for (const { table } of SCHEMA_COLUMNS) {
    if (existingCols.has(table)) continue;
    const rows = await base.$queryRawUnsafe<{ name: string }[]>(`PRAGMA table_info("${table}")`);
    existingCols.set(table, new Set((rows ?? []).map((r) => r.name)));
  }
  let altered = 0;
  const alteredTables = new Set<string>();
  for (const { table, column, ddl } of SCHEMA_COLUMNS) {
    if (existingCols.get(table)?.has(column)) continue;
    try {
      await base.$executeRawUnsafe(ddl);
      altered += 1;
      alteredTables.add(table);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/duplicate column/i.test(msg)) console.warn(`[db] schema bootstrap — ALTER failed: ${msg}`);
    }
  }
  if (altered > 0)
    console.warn(`[db] schema bootstrap — added ${altered} missing column(s) to existing tables`);
  // C2 fix (tiep) — SQLite cho tao index above cot CHUA ton tai (not throw, tao
  // index rong) → CREATE INDEX in SCHEMA_SQL chay TRUOC ALTER above DB legacy
  // to lai index stale "row N missing from index" (integrity_check gao DATABASE
  // HONG). REINDEX bang vua ALTER dung lai index tu du lieu that — tu lanh.
  for (const table of alteredTables) {
    try {
      await base.$executeRawUnsafe(`REINDEX "${table}"`);
    } catch (e) {
      console.warn(`[db] schema bootstrap — REINDEX ${table} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const missing = MODEL_TABLES.filter((t) => !before.has(t));
  const dbPath = (process.env.DATABASE_URL ?? "(no DATABASE_URL)").replace(/^file:/, "");
  if (missing.length > 0) {
    console.warn(
      `[db] schema bootstrap — created missing table(s): ${missing.join(", ")} (db: ${dbPath})`,
    );
  } else {
    console.warn(`[db] schema bootstrap — ok (all ${MODEL_TABLES.length} tables present, db: ${dbPath})`);
  }
  await hardenSqlite(base);
  // 0.2.100 — backup VACUUM INTO only chay o runtime (build phase: 17 worker
  // same open DB — not ai need backup, also do not hen timer backup in worker)
  if (process.env.NEXT_PHASE !== "phase-production-build") {
    void backupDatabase(base);
    scheduleDailyBackup(base);
  }
}

/** Never throws into a query's way: a failed bootstrap is LOGGED (reason + db
 * path land in the pm2/journal output) and swallowed so the original query
 * still runs — its own error (P2021 etc.) is the more useful one to surface. */
async function ensureSchemaQuiet(base: PrismaClient): Promise<void> {
  try {
    await ensureSchema(base);
  } catch (e) {
    const dbPath = (process.env.DATABASE_URL ?? "?").replace(/^file:/, "");
    console.error(
      `[db] schema bootstrap FAILED (db: ${dbPath}): ${e instanceof Error ? e.message : String(e)} — queries continue; check file permissions/ownership for the app user`,
    );
  }
}

/** Idempotent, memoized per process. A failure does not poison the memo —
 * the next DB op retries the bootstrap (e.g. disk was briefly full). */
function ensureSchema(base: PrismaClient): Promise<void> {
  if (process.env.NEXT_PHASE === "phase-production-build") return Promise.resolve();
  if (!schemaReady) {
    schemaReady = runBootstrap(base).catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

function createClient() {
  const base = new PrismaClient({
    log: wantQueryLog ? ['query', 'error', 'warn'] : ['error', 'warn'],
  })
  return base.$extends({
    query: {
      $allModels: {
        $allOperations: async ({ args, query }) => {
          await ensureSchemaQuiet(base);
          try {
            return await query(args);
          } catch (e) {
            if (isP2021(e)) {
              // DB file swapped at runtime (share-db.sh, restore, data dir
              // moved): rebuild the missing tables once, then retry the very
              // same operation. If the rebuild fails again the ORIGINAL P2021
              // is rethrown so route-level graceful handlers still work.
              schemaReady = null;
              await ensureSchemaQuiet(base);
              return await query(args);
            }
            throw e;
          }
        },
      },
    },
  });
}

type DbClient = ReturnType<typeof createClient>;

const globalForPrisma = globalThis as unknown as {
  prisma: DbClient | undefined
}

export const db: DbClient = globalForPrisma.prisma ?? createClient()

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db
