// Unified dry-run Balance — one number for every display.
// freqtrade dry-run: DryRunState "wallet-settled" = Total = start + realized PnL (changes only on CLOSE). Free = Total - Locked, computed on-the-fly, not stored.
// Updated on every close by bumpSettledWallet(delta) — no full-history scan.
// "wallet" stays as START capital (for ROI denominator), never mutated by closes.
// Fallback: if "wallet-settled" missing, recompute from sum and create it.

import { db } from "./db";

export interface UnifiedSettled {
  balance: number;
  closed: number;
  wins: number;
  winRate: number;
  netPnlPct: number;
}

const r2 = (x: number): number => Math.round(x * 100) / 100;

// ─── Ledger scopes — flash wallet tách khỏi dry-run chính ───
// main : start "wallet" + free "wallet-settled" (all books, EXCEPT flash* orders)
// flash: start "flash" + free "flash-settled" (only AutoTrade methodId flash*)
// Khi bật LIVE, ví thật là Binance live wallet (LiveBook + binance-live keys).
export type LedgerScope = "main" | "flash";
const SCOPES = {
  main: { start: "wallet", settled: "wallet-settled" },
  flash: { start: "flash", settled: "flash-settled" },
} as const;
const FLASH_PREFIX = "flash";
const FLASH_START = 100000;
/** Does methodId belong to flash wallet (prefix "flash") - shared for stake/settle/close. */
export const isFlashMethod = (m?: string | null): boolean => typeof m === "string" && m.startsWith(FLASH_PREFIX);

async function sumClosedDelta(scope: LedgerScope = "main"): Promise<{ delta: number; closed: number; wins: number }> {
  // H8 - delta per closed trade = stakeAmt x pnlPct/100 (single ledger: S locked at
  // open, ROI on S). capitalBefore/capitalAfter chain already dead after migration -
  // using it as delta is always 0 and syncSettled pulls balance back to start price.
  let delta = 0, closed = 0, wins = 0;
  if (scope === "flash") {
    const rows: any[] = await db.autoTrade.findMany({
      where: { status: "closed", methodId: { startsWith: FLASH_PREFIX } },
      select: { stakeAmt: true, pnlPct: true },
    });
    for (const r of rows) {
      const s = Number(r.stakeAmt ?? 0);
      const v = Number(r.pnlPct ?? NaN);
      if (Number.isFinite(v)) { closed++; if (v > 0) wins++; }
      if (s > 0 && Number.isFinite(v)) delta += (s * v) / 100;
    }
    return { delta, closed, wins };
  }
  const books = [
    { model: "vulcanBook", pct: "roePct" },
    { model: "autoTrade", pct: "pnlPct" },
    { model: "wyckoffBook", pct: "pnlPct" },
    { model: "liquidBook", pct: "pnlPct" },
  ] as const;
  for (const { model, pct } of books) {
    try {
      const rows: any[] = await (db as any)[model].findMany({
        where: model === "autoTrade"
          ? { status: "closed", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: FLASH_PREFIX } } }] }
          : { status: "closed" },
        select: { stakeAmt: true, [pct]: true },
      });
      for (const r of rows) {
        const s = Number(r.stakeAmt ?? 0);
        const v = Number((r as any)[pct] ?? NaN);
        if (Number.isFinite(v)) { closed++; if (v > 0) wins++; }
        if (s > 0 && Number.isFinite(v)) delta += (s * v) / 100;
      }
    } catch {}
  }
  return { delta, closed, wins };
}

export async function syncSettledWallet(scope: LedgerScope = "main"): Promise<number> {
  const ids = SCOPES[scope];
  const wallet = await db.dryRunState.findUnique({ where: { id: ids.start } }).catch(() => null);
  const start = wallet?.capital ?? (scope === "flash" ? FLASH_START : 1000);
  const { delta } = await sumClosedDelta(scope);
  const balance = r2(start + delta);
  await db.dryRunState.upsert({
    where: { id: ids.settled },
    create: { id: ids.settled, capital: balance, resetAt: new Date(), note: "settled" },
    update: { capital: balance, note: "settled" },
  }).catch(() => null);
  return balance;
}

export async function bumpSettledWallet(delta: number, scope: LedgerScope = "main"): Promise<void> {
  if (!Number.isFinite(delta) || delta === 0) return;
  // H4 - if row missing then sync from history FIRST then still apply delta; before here function
  // returned early and LOST the whole delta in in-progress call (stake not locked / close not added
  // money). DB error is no longer swallowed: caller (settle path) will see and revert trade.
  const ids = SCOPES[scope];
  const existing = await db.dryRunState.findUnique({ where: { id: ids.settled } }).catch(() => null);
  if (!existing) await syncSettledWallet(scope);
  await db.dryRunState.update({
    where: { id: ids.settled },
    data: { capital: { increment: r2(delta) } },
  });
}

export async function resetSettledWallet(to: number, scope: LedgerScope = "main"): Promise<void> {
  const ids = SCOPES[scope];
  await db.dryRunState.upsert({
    where: { id: ids.settled },
    create: { id: ids.settled, capital: r2(to), resetAt: new Date(), note: "settled" },
    update: { capital: r2(to), resetAt: new Date(), note: "settled" },
  }).catch(() => null);
}

export async function readUnifiedSettled(scope: LedgerScope = "main"): Promise<UnifiedSettled> {
  const ids = SCOPES[scope];
  const wallet = await db.dryRunState.findUnique({ where: { id: ids.start } }).catch(() => null);
  const start = wallet?.capital ?? (scope === "flash" ? FLASH_START : 1000);
  const settled = await db.dryRunState.findUnique({ where: { id: ids.settled } }).catch(() => null);
  let balance: number;
  let closed = 0, wins = 0;
  if (settled) {
    balance = r2(settled.capital ?? start);
    const s = await sumClosedDelta(scope).catch(() => ({ delta: 0, closed: 0, wins: 0 }));
    closed = s.closed; wins = s.wins;
  } else {
    const s = await sumClosedDelta(scope);
    balance = r2(start + s.delta);
    closed = s.closed; wins = s.wins;
    await db.dryRunState.upsert({
      where: { id: ids.settled },
      create: { id: ids.settled, capital: balance, resetAt: new Date(), note: "settled" },
      update: { capital: balance, note: "settled" },
    }).catch(() => null);
  }
  return { balance, closed, wins, winRate: closed ? (wins / closed) * 100 : 0, netPnlPct: start > 0 ? r2(((balance - start) / start) * 100) : 0 };
}

// Real-wallet helpers — H9: MOT dinh nghia "Locked" duy most theo stakeAmt.
// Dinh nghia old (capitalBefore × stakePct/100) luon tra 0 after migration single
// ledger because not con ai write capitalBefore → guard "het von" of engine thanh
// dead code (H1 nua hai). Locked = tong stakeAmt trade open above ca 4 book,
// dung chung cho staking.getLocked and engine guard.
export async function sumOpenStakeAmt(scope: LedgerScope = "main"): Promise<number> {
  let locked = 0;
  const models = scope === "flash"
    ? ["autoTrade"] as const
    : ["autoTrade", "vulcanBook", "wyckoffBook", "liquidBook"] as const;
  for (const model of models) {
    const rows: any[] = await (db as any)[model].findMany({
      where: scope === "flash"
        ? { status: "open", methodId: { startsWith: FLASH_PREFIX } }
        : model === "autoTrade"
          ? { status: "open", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: FLASH_PREFIX } } }] }
          : { status: "open" },
      select: { stakeAmt: true },
    });
    for (const r of rows) {
      const s = Number(r.stakeAmt ?? 0);
      if (Number.isFinite(s) && s > 0) locked += s;
    }
  }
  return Math.round(locked * 100) / 100;
}
export async function getLockedMargin(scope: LedgerScope = "main"): Promise<number> {
  return sumOpenStakeAmt(scope);
}
export async function getWalletSnapshot(scope: LedgerScope = "main"): Promise<{ settled: number; locked: number; available: number }> {
  const s = await readUnifiedSettled(scope).catch(() => null);
  const settled = s ? s.balance : (scope === "flash" ? FLASH_START : 1000); // settled = Total
  const locked = await getLockedMargin(scope).catch(() => 0);
  return { settled, locked, available: Math.round((settled - locked) * 100) / 100 };
}

// ─── Tách ví flash khỏi main — CHẠY 1 LẦN, idempotent ───
// flash-settled = 1000 + sum delta flash* closed orders; main wallet-settled is subtracted
// lại đúng phần đó → main_mới + flash = main_cũ + 1000 (vốn flash mới).
export async function splitFlashLedger(): Promise<{ ok: boolean; alreadySplit: boolean; flashSettled: number; flashDelta: number; flashOpen: number; rebased: boolean }> {
  const existing = await db.dryRunState.findUnique({ where: { id: SCOPES.flash.settled } }).catch(() => null);
  const agg = await sumClosedDelta("flash");
  const flashOpen = await sumOpenStakeAmt("flash");
  // alreadySplit CHỈ khi row là kết quả split thật (note "flash-split") — nếu
  // flash-settled is created early by readUnifiedSettled (note "settled", e.g.
  // ai đó GET /api/flash/wallet trước khi split) thì vẫn PHẢI rebase main,
  // nếu không main còn giữ phần delta flash → double count.
  if (existing && existing.note === "flash-split") {
    const flashRows = await db.autoTrade.count({ where: { methodId: { startsWith: FLASH_PREFIX } } }).catch(() => -1);
    if (flashRows === 0 && r2(existing.capital ?? FLASH_START) !== FLASH_START) {
      await db.dryRunState.update({ where: { id: SCOPES.flash.settled }, data: { capital: FLASH_START } });
      await db.dryRunState.upsert({
        where: { id: SCOPES.flash.start },
        create: { id: SCOPES.flash.start, capital: FLASH_START, resetAt: new Date(), note: "flash-start" },
        update: { capital: FLASH_START },
      }).catch(() => null);
      return { ok: true, alreadySplit: true, flashSettled: FLASH_START, flashDelta: 0, flashOpen: 0, rebased: true };
    }
    return { ok: true, alreadySplit: true, flashSettled: r2(existing.capital ?? FLASH_START), flashDelta: agg.delta, flashOpen, rebased: false };
  }
  await db.dryRunState.upsert({
    where: { id: SCOPES.flash.start },
    create: { id: SCOPES.flash.start, capital: FLASH_START, resetAt: new Date(), note: "flash-start" },
    update: {},
  }).catch(() => null);
  // subtract open stake too (open already subtracted from settled) -> free correct after split regardless
  // thời điểm gọi (lý tưởng: split ngay sau deploy, trước lệnh flash* đầu tiên).
  const flashSettled = r2(FLASH_START + agg.delta); // freqtrade: settled = Total = start + realized, do NOT subtract open
  await db.dryRunState.upsert({
    where: { id: SCOPES.flash.settled },
    create: { id: SCOPES.flash.settled, capital: flashSettled, resetAt: new Date(), note: "flash-split" },
    update: { capital: flashSettled, note: "flash-split" },
  });
  const mainRow = await db.dryRunState.findUnique({ where: { id: SCOPES.main.settled } }).catch(() => null);
  let rebased = false;
  if (mainRow) {
    await bumpSettledWallet(-agg.delta, "main");
    rebased = true;
  }
  return { ok: true, alreadySplit: false, flashSettled, flashDelta: agg.delta, flashOpen, rebased };
}
