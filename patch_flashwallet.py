#!/usr/bin/env python3
# patch_flashwallet.py - VI FLASH RIENG + nhan Telegram FLASH cho lenh flash*
#   (a) unified-balance.ts : scoped ledger main|flash (full rewrite) + splitFlashLedger
#   (b) staking.ts         : scope param cho getFree/getLocked/getWallet/settleOpen/... (default main)
#   (c) tg-msgs.ts         : bookCode -> "FLASH" khi methodId bat dau bang "flash" (OPEN/CLOSE/NEAR)
#   (d) tg-alerts.ts       : notifyClosed doc balance+stats theo scope cua trade
#   (e) engine.ts          : closeTradeDirect settle theo scope row.methodId (dong vao flash wallet)
#   (f) autotrade route    : POST open stake/refund/balance theo scope body.methodId; DELETE refund scope
#   (g) desk/order route   : methodId "desk" -> "flash", equity tinh tren flash wallet
#   (h) /api/flash/wallet  : GET snapshot flash wallet, POST splitFlashLedger (chay 1 lan)
# Idempotent: chay nhieu lan khong loi. Backup .bak_flashwallet (khong ghi de backup cu).
# SAU KHI APPLY: npx tsc --noEmit && npm run build && pm2 restart elliott
#   roi POST /api/flash/wallet 1 LAN (split + rebase main) TRUOC lenh flash* dau tien.
import os, shutil, sys

TAG = "flashwallet"

def p(*parts):
    return os.path.join("src", *parts)

def backup(path):
    b = path + ".bak_" + TAG
    if not os.path.exists(b):
        shutil.copy2(path, b)

def edit_file(path, pairs, marker, label):
    if not os.path.exists(path):
        print("KHONG THAY FILE: %s" % path); sys.exit(2)
    src = open(path, encoding="utf-8").read()
    if marker in src:
        print("da ton tai (%s) - bo qua." % label); return
    for i, (old, new) in enumerate(pairs):
        n = src.count(old)
        if n != 1:
            print("  [anchor fail %s #%d x%d] grep -nF %s %s" % (label, i + 1, n, repr(old[:70]), path)); sys.exit(3)
        src = src.replace(old, new)
    backup(path)
    open(path, "w", encoding="utf-8").write(src)
    print("+ sua %s (%s)" % (path, label))

def fix_book_icon(src):
    out, done = [], False
    for ln in src.split("\n"):
        if ln.startswith("const BOOK_ICON") and "FLASH:" not in ln:
            ln = ln.replace("};", ', FLASH: "\u26a1\ufe0f" };')
            done = True
        out.append(ln)
    return "\n".join(out), done

def main():
    changed = False

    UB_PATH = p("lib", "unified-balance.ts")
    if os.path.exists(UB_PATH) and "splitFlashLedger" in open(UB_PATH, encoding="utf-8").read():
        print("da ton tai (unified-balance scoped) - bo qua.")
    else:
        if not os.path.exists(UB_PATH):
            print("KHONG THAY FILE: %s" % UB_PATH); sys.exit(2)
        backup(UB_PATH)
        open(UB_PATH, "w", encoding="utf-8").write(r"""// Unified dry-run Balance — one number for every display.
// Single source: DryRunState "wallet-settled" = settled wallet (closed only).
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
// main : start "wallet"  + free "wallet-settled" (mọi book, TRỪ lệnh flash*)
// flash: start "flash"   + free "flash-settled"  (chỉ AutoTrade methodId flash*)
// Khi bật LIVE, ví thật là Binance live wallet (LiveBook + binance-live keys).
export type LedgerScope = "main" | "flash";
const SCOPES = {
  main: { start: "wallet", settled: "wallet-settled" },
  flash: { start: "flash", settled: "flash-settled" },
} as const;
const FLASH_PREFIX = "flash";
const FLASH_START = 1000;
/** methodId có thuộc ví flash không (prefix "flash") — dùng chung cho stake/settle/close. */
export const isFlashMethod = (m?: string | null): boolean => typeof m === "string" && m.startsWith(FLASH_PREFIX);

async function sumClosedDelta(scope: LedgerScope = "main"): Promise<{ delta: number; closed: number; wins: number }> {
  // H8 — delta tung closed trade = stakeAmt × pnlPct/100 (single ledger: S khoa luc
  // open, ROI above S). Chuoi capitalBefore/capitalAfter already dead after migration —
  // dung no is delta luon = 0 and syncsettle keo balance ve start gia.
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
  // H4 — row thieu then sync tu lich su TRUOC roi still ap delta; before here ham
  // return som and BO nguyen delta in progress goi (stake not khoa / close not cong
  // tien). Error DB not con is nuot: caller (settle path) will thay and hoan trade.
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
  const settled = s ? s.balance : (scope === "flash" ? FLASH_START : 1000);
  const locked = await getLockedMargin(scope).catch(() => 0);
  return { settled, locked, available: Math.round((settled - locked) * 100) / 100 };
}

// ─── Tách ví flash khỏi main — CHẠY 1 LẦN, idempotent ───
// flash-settled = 1000 + Σ delta lệnh flash* closed; main wallet-settled bị trừ
// lại đúng phần đó → main_mới + flash = main_cũ + 1000 (vốn flash mới).
export async function splitFlashLedger(): Promise<{ ok: boolean; alreadySplit: boolean; flashSettled: number; flashDelta: number; flashOpen: number; rebased: boolean }> {
  const existing = await db.dryRunState.findUnique({ where: { id: SCOPES.flash.settled } }).catch(() => null);
  const agg = await sumClosedDelta("flash");
  const flashOpen = await sumOpenStakeAmt("flash");
  // alreadySplit CHỈ khi row là kết quả split thật (note "flash-split") — nếu
  // flash-settled tự được tạo sớm bởi readUnifiedSettled (note "settled", ví dụ
  // ai đó GET /api/flash/wallet trước khi split) thì vẫn PHẢI rebase main,
  // nếu không main còn giữ phần delta flash → double count.
  if (existing && existing.note === "flash-split") {
    return { ok: true, alreadySplit: true, flashSettled: r2(existing.capital ?? FLASH_START), flashDelta: agg.delta, flashOpen, rebased: false };
  }
  await db.dryRunState.upsert({
    where: { id: SCOPES.flash.start },
    create: { id: SCOPES.flash.start, capital: FLASH_START, resetAt: new Date(), note: "flash-start" },
    update: {},
  }).catch(() => null);
  // trừ cả stake đang mở (mở đã trừ khỏi settled) → free đúng sau split bất kể
  // thời điểm gọi (lý tưởng: split ngay sau deploy, trước lệnh flash* đầu tiên).
  const flashSettled = r2(FLASH_START + agg.delta - flashOpen);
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
""")

        print("+ ghi scoped ledger: %s" % UB_PATH); changed = True

    ST_PATH = p("lib", "staking.ts")
    if os.path.exists(ST_PATH) and "type LedgerScope" in open(ST_PATH, encoding="utf-8").read():
        print("da ton tai (staking scope) - bo qua.")
    else:
        if not os.path.exists(ST_PATH):
            print("KHONG THAY FILE: %s" % ST_PATH); sys.exit(2)
        backup(ST_PATH)
        open(ST_PATH, "w", encoding="utf-8").write(r"""// staking.ts - SINGLE LEDGER, 1 cuc stake. Scope-aware: "main" (vi dry-run chinh)
// hoac "flash" (vi flash rieng — rows DryRunState "flash"/"flash-settled", chi
// lenh AutoTrade methodId bat dau bang "flash"). Mac dinh "main" — code cu
// khong truyen scope van chay dung vi chinh (backward compatible, inert).
// B = Balance (von tong, khong doi khi mo) = Free + Locked
// S = Stake = S% x FREE (margin khoa vao lenh)  <- H1 fix: compute above Free, not above tong so du
// Free = wallet-settled hien tai (da tru stake cac lenh mo)
// Locked = sum stakeAmt lenh dang mo (mot dinh nghia duy nhat — H9)
// Mo: settleOpen(pct) -> B giu nguyen, Free -= S, Locked += S
// Dong: settleClose(S, pnlPct) -> exited = S + S x PnL%, Free += exited, Locked -= S, B' = Free + Locked
//
// H1 (audit 29/11/2026): before here S = B x pct/100 voi B = Free + Locked — stake
// compute above ca phan already khoa, Free is day enter am when many trade open. Gio S luon
// compute above Free should S <= Free tuyet doi; guard "het von" of engine (H1 nua hai)
// hoat dong lai nho getLockedMargin read correct stakeAmt.
// M5: cac duong DE TIEN (settleOpen/settleClose) read vi che do STRICT — error DB
// lan up caller thay because fallback 1000 im lang; duong hien thi still fallback.
import { bumpSettledWallet, readUnifiedSettled, sumOpenStakeAmt, type LedgerScope } from "./unified-balance";

// Free = wallet-settled hien tai (da tru stake cac lenh mo) — fallback 1000 only
// dung cho hien thi, KHONG dung in settle path (settleOpen/settleClose dung getFreeStrict).
export async function getFree(scope: LedgerScope = "main"): Promise<number> {
  const u = await readUnifiedSettled(scope).catch(() => null);
  return u?.balance ?? 1000;
}
// STRICT read cho cac path dung tien — M5: error DB must no exit, not stake above von bia.
async function getFreeStrict(scope: LedgerScope = "main"): Promise<number> {
  const u = await readUnifiedSettled(scope); // not catch — error lan up
  return u.balance;
}
// Locked = sum stakeAmt lenh open tren cac book cua scope — MOT dinh nghia duy nhat (H9),
// chuyen huong sang unified-balance.sumOpenStakeAmt (same nguon voi getLockedMargin).
export async function getLocked(scope: LedgerScope = "main"): Promise<number> {
  return sumOpenStakeAmt(scope).catch(() => 0);
}
// B = Free + Locked
export async function getBalance(scope: LedgerScope = "main"): Promise<number> {
  return Math.round(((await getFree(scope)) + (await getLocked(scope))) * 100) / 100;
}
// Alias cu: getWallet = Free (de code cu khong vo)
export async function getWallet(scope: LedgerScope = "main"): Promise<number> { return getFree(scope); }

export async function settleOpen(stakePct: number, scope: LedgerScope = "main"): Promise<{ B: number; S: number; Free: number; Locked: number }> {
  // H1 — S compute above FREE (tien con dung la), not above tong so du gom ca Locked.
  // pct <= 100 => S <= Free tuyet doi, Free khong the bi day enter am.
  const Free0 = await getFreeStrict(scope);
  const S = Math.round(Free0 * (stakePct / 100) * 100) / 100;
  if (S > 0) await bumpSettledWallet(-S, scope); // Free -= S, B khong doi — error DB lan up (H4/M5), caller hoan trade
  const Free = await getFree(scope);
  const Locked = await getLocked(scope);
  return { B: Math.round((Free + Locked) * 100) / 100, S, Free, Locked };
}

export async function settleClose(S: number, pnlPct: number, scope: LedgerScope = "main"): Promise<{ B: number; exited: number; Free: number; Locked: number }> {
  const exited = Math.round((S + S * (pnlPct / 100)) * 100) / 100;
  await bumpSettledWallet(exited, scope); // Free += exited, Locked giam theo DB (lenh da dong) — error lan up (H4)
  const Free = await getFree(scope);
  const Locked = await getLocked(scope);
  const B = Math.round((Free + Locked) * 100) / 100;
  return { B, exited, Free, Locked };
}

// Alias cu cho code dang goi stake/settle
export async function stake(pct: number, scope: LedgerScope = "main"): Promise<number> { return (await settleOpen(pct, scope)).S; }
export async function settle(stakeAmt: number, pnlPct: number, scope: LedgerScope = "main"): Promise<number> { return (await settleClose(stakeAmt, pnlPct, scope)).B; }
""")

        print("+ ghi scope-aware staking: %s" % ST_PATH); changed = True

    TG_PATH = p("lib", "tg-msgs.ts")
    if not os.path.exists(TG_PATH):
        print("KHONG THAY FILE: %s" % TG_PATH); sys.exit(2)
    src = open(TG_PATH, encoding="utf-8").read()
    if "methodId?: string | null" in src:
        print("da ton tai (tg-msgs FLASH label) - bo qua.")
    else:
        src, done = fix_book_icon(src)
        if not done:
            print("  [anchor fail BOOK_ICON] grep -n 'const BOOK_ICON' %s" % TG_PATH); sys.exit(3)
        for i, (old, new) in enumerate([('export const bookCode = (r: { book?: string | null }): string => (r.book ?? "B").toUpperCase();', 'export const bookCode = (r: { book?: string | null; methodId?: string | null }): string =>\n  typeof r.methodId === "string" && r.methodId.startsWith("flash") ? "FLASH" : (r.book ?? "B").toUpperCase();'), ('  r: { symbol: string; interval: string; side: string; book?: string | null },', '  r: { symbol: string; interval: string; side: string; book?: string | null; methodId?: string | null },')]):
            n = src.count(old)
            if n != 1:
                print("  [anchor fail tg-msgs #%d x%d]" % (i + 1, n)); sys.exit(3)
            src = src.replace(old, new)
        backup(TG_PATH)
        open(TG_PATH, "w", encoding="utf-8").write(src)
        print("+ sua %s (nhan FLASH theo methodId)" % TG_PATH); changed = True

    TA_PATH = p("lib", "tg-alerts.ts")
    edit_file(TA_PATH, [('import { readUnifiedSettled } from "./unified-balance";', 'import { isFlashMethod, readUnifiedSettled } from "./unified-balance";'), ('    const unified = await readUnifiedSettled().catch(() => null);', '    const closeScope = isFlashMethod((closed as any).methodId) ? "flash" : "main";\n    const unified = await readUnifiedSettled(closeScope).catch(() => null);'), ('        msgClose(closed, st.stats.closed, st.stats.winRate, st.stats.netPnlPct, balAfter),', '        msgClose(closed,\n          closeScope === "flash" && unified ? unified.closed : st.stats.closed,\n          closeScope === "flash" && unified ? unified.winRate : st.stats.winRate,\n          closeScope === "flash" && unified ? unified.netPnlPct : st.stats.netPnlPct,\n          balAfter),')], "closeScope", "notifyClosed scope")

    ENG_PATH = p("lib", "engine.ts")
    edit_file(ENG_PATH, [('import { getLockedMargin, readUnifiedSettled } from "./unified-balance";', 'import { getLockedMargin, readUnifiedSettled, isFlashMethod } from "./unified-balance";'), ('    await settleToWallet(stakeAmt, pnlPct); // settleClose -> B', '    const closeScope = isFlashMethod(row.methodId) ? "flash" : "main";\n    await settleToWallet(stakeAmt, pnlPct, closeScope); // settleClose -> B (methodId flash* -> flash wallet)')], "isFlashMethod", "closeTradeDirect scope")

    AUTO_PATH = p("app", "api", "autotrade", "route.ts")
    edit_file(AUTO_PATH, [('import { getWallet, stake as stakeFromWallet, settle as settleToWallet } from "@/lib/staking";', 'import { getWallet, stake as stakeFromWallet, settle as settleToWallet } from "@/lib/staking";\nimport { isFlashMethod } from "@/lib/unified-balance";'), ('  const equityNow = await getWallet();', '  const scope = isFlashMethod(typeof body.methodId === "string" ? body.methodId : null) ? "flash" : "main";\n  const equityNow = await getWallet(scope);'), ('  const stakeAmtNow = await stakeFromWallet(stakePctNow); // mo tru stake ngay', '  const stakeAmtNow = await stakeFromWallet(stakePctNow, scope); // mo tru stake ngay (scope flash* -> flash wallet)'), ('    await settleToWallet(stakeAmtNow, 0).catch((re) =>', '    await settleToWallet(stakeAmtNow, 0, scope).catch((re) =>'), ('const tg = await tgSendMessage(msgOpen(trade, equityNow, undefined, await getWallet()), "HTML", { dedupeKey: `open:${row.id}` });', 'const tg = await tgSendMessage(msgOpen(trade, equityNow, undefined, await getWallet(scope)), "HTML", { dedupeKey: `open:${row.id}` });'), ('        await settleToWallet(stakeAmt, 0).catch((e) =>', '        await settleToWallet(stakeAmt, 0, isFlashMethod(row.methodId) ? "flash" : "main").catch((e) =>')], "isFlashMethod", "autotrade open scope")

    DESK_PATH = p("app", "api", "desk", "order", "route.ts")
    if not os.path.exists(DESK_PATH):
        print("KHONG THAY FILE: %s (chua apply patch_deskorder.py?)" % DESK_PATH); sys.exit(2)
    edit_file(DESK_PATH, [('      methodId: "desk", source: "desk", book: "B", forced: true,', '      methodId: "flash", source: "desk", book: "FLASH", forced: true,'), ('    const equity = await getWallet().catch(() => 0);', '    const equity = await getWallet("flash").catch(() => 0);')], 'methodId: "flash"', "desk order -> flash")

    FW_PATH = p("app", "api", "flash", "wallet", "route.ts")
    if os.path.exists(FW_PATH) and "splitFlashLedger" in open(FW_PATH, encoding="utf-8").read():
        print("da ton tai (flash/wallet route) - bo qua.")
    else:
        os.makedirs(os.path.dirname(FW_PATH), exist_ok=True)
        if os.path.exists(FW_PATH):
            backup(FW_PATH)
        open(FW_PATH, "w", encoding="utf-8").write('// ─── /api/flash/wallet — ví FLASH riêng (scope "flash" của unified ledger) ───\n// GET  : snapshot ví flash (settled/locked/available) + thống kê lệnh methodId\n//        flash* đã đóng (closed / wins / winRate / netPnlPct).\n// POST : TÁCH ví flash khỏi dry-run chính — CHẠY 1 LẦN ngay sau deploy, idempotent:\n//          • tạo row DryRunState "flash" (anchor 1000, note flash-start)\n//          • tạo "flash-settled" = 1000 + Σ delta lệnh flash* đã đóng − stake đang mở\n//          • rebase "wallet-settled" (main) −flashDelta → phần delta lệnh flash\n//            chuyển đúng chủ: main_mới + flash = main_cũ + 1000 (vốn flash mới).\n//        Gọi POST TRƯỚC khi mở lệnh flash* đầu tiên để chuỗi vốn sạch.\nimport { NextResponse } from "next/server";\nimport { getWalletSnapshot, readUnifiedSettled, splitFlashLedger } from "@/lib/unified-balance";\n\nexport const dynamic = "force-dynamic";\n\nexport async function GET() {\n  const wallet = await getWalletSnapshot("flash").catch(() => null);\n  const stats = await readUnifiedSettled("flash").catch(() => null);\n  return NextResponse.json({\n    ok: Boolean(wallet),\n    wallet,\n    stats: stats\n      ? { closed: stats.closed, wins: stats.wins, winRate: stats.winRate, netPnlPct: stats.netPnlPct }\n      : null,\n  });\n}\n\nexport async function POST() {\n  try {\n    return NextResponse.json(await splitFlashLedger());\n  } catch (e) {\n    return NextResponse.json(\n      { ok: false, error: e instanceof Error ? e.message : "split failed" },\n      { status: 500 },\n    );\n  }\n}\n')

        print("+ tao route: %s" % FW_PATH); changed = True

    print("XONG. Build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")
    print("Sau build: curl -s -X POST localhost:3000/api/flash/wallet   # split 1 lan, truoc lenh flash* dau tien")

if __name__ == "__main__":
    main()
