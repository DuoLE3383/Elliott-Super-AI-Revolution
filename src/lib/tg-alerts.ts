// ─── tg-alerts — 3 tang thong bao Telegram cho auto engine (0.2.71) ──────────
// "suggest what user need to notify" — tra loi bang cau truc, not must cam
// compute:
//   1. ALERT  🔴 su kien chu bot PHAI biet NGAY (loss streak, drawdown) —
//      KHONG BAO GIO is mute; ban correct luc cham nguong (crossing/boi N) to
//      not spam each trade.
//   2. DIGEST 📊 hourly/daily already gop bang trade (0.2.70) — ket qua luon nhin
//      is after 1 tieng ke ca when mute push per-trade.
//   3. MUTE   🔕 tin rom not hanh dong is (near/veto/autopsy/scan/close)
//      — tat THEO LOAI qua TG_MUTE, chinh runtime above panel /ai.
//
// Pure helpers (lossStreakOf/ddCrossOf) tach rieng to test not cham mang;
// notifyClosed() is diem don duy most after when close trade — thay 5 cho goi
// msgClose rai rac in engine.ts should sua mot cho is an ca 5.

import { pval, TG_DD_ALERT, TG_MUTE, TG_STREAK_ALERT } from "./params";
import { type AutoState, type AutoTradeRow } from "./autotrade";
import { readAutoState } from "./autostate";
import { effectiveChatId, effectiveToken, tgSendMessage } from "./telegram-store";
import { msgClose, msgDrawdown, msgLossStreak } from "./tg-msgs";
import { isFlashMethod, readUnifiedSettled } from "./unified-balance";
import { getBalance } from "./staking";

/** cac loai tin has the is TAT qua TG_MUTE (alert nam outside danh sach this) */
export type TgMuteCat = "near" | "veto" | "autopsy" | "scan" | "close";

/** cat this has in progress is TAT not? — read runtime override each lan goi (re:
 *  pval only tra globalThis), token la/rong is skip im lang. */
export function tgMuted(cat: TgMuteCat): boolean {
  const raw = String(pval("TG_MUTE", TG_MUTE) ?? "");
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .includes(cat);
}

/** hinh dang toi thieu mot closed trade need cho streak/dd — du to test ghep */
export type ClosedLike = {
  status: string;
  exitTime?: string | Date | null;
  pnlPct?: number | null;
  /** M6/single-ledger — margin (USDT) already khoa luc open (null = row co) */
  stakeAmt?: number | null;
  capitalBefore?: number | null;
  capitalAfter?: number | null;
};

/** PnL USDT of 1 closed trade — chuan single ledger S × pnlPct/100; row co con
 *  chuoi capitalBefore/After THAT (different null) then fallback chuoi. Not doan
 *  is → NaN (block bay Number(null)=0 tung bia "+0.00"). */
export function deltaUsdOf(t: ClosedLike): number {
  const s = Number((t as any).stakeAmt);
  const p = Number(t.pnlPct);
  if (Number.isFinite(s) && s > 0 && Number.isFinite(p)) return (s * p) / 100;
  const b = t.capitalBefore != null ? Number(t.capitalBefore) : NaN;
  const a = t.capitalAfter != null ? Number(t.capitalAfter) : NaN;
  if (Number.isFinite(b) && Number.isFinite(a)) return a - b;
  return NaN;
}

/** Cac trade loss LIEN TIEP compute toi current, new most before (pnl ≤ 0 = loss —
 *  hoa not reset chuoi; win cat chuoi ngay). lossStreakOf = .length. */
export function losingStreakTrades<T extends ClosedLike>(trades: T[]): T[] {
  const closed = trades
    .filter((x) => x.status === "closed" && x.exitTime)
    .sort((a, b) => +new Date(b.exitTime ?? 0) - +new Date(a.exitTime ?? 0));
  const out: T[] = [];
  for (const t of closed) {
    if ((t.pnlPct ?? 0) > 0) break;
    out.push(t);
  }
  return out;
}

export function lossStreakOf(trades: ClosedLike[]): number {
  return losingStreakTrades(trades).length;
}

export interface DdCross {
  peak: number;
  level: number;
  nowEq: number;
  ddPct: number;
}

/**
 * Drawdown crossing — dinh von in cua book `windowMs` (dung NGUOC tu anchor
 * that nowEq − Σ delta chuan of MOI closed trade in cua book), muc bao dong
 * = peak × (1 − ddPct%). Ban DUNG LAN duong von di XUONG qua muc that
 * (before that ≥ level, bay gio < level) — hoi phuc roi pha tiep new ban lai.
 * Not du du lieu cua book (cold start) → null, not doan.
 */
export function ddCrossOf(
  trades: ClosedLike[],
  prevEq: number,
  nowEq: number,
  ddPct: number,
  windowMs: number,
  atMs: number,
): DdCross | null {
  if (!(ddPct > 0) || !(windowMs > 0)) return null;
  const win = trades.filter((x) => x.status === "closed" && x.exitTime && +new Date(x.exitTime) >= atMs - windowMs);
  if (win.length === 0) return null;
  // Peak era CO: gia tri capitalBefore/After THAT of trade in cua so (hanh vi
  // giu nguyen cho row legacy con chuoi von).
  let peak = 0;
  for (const t of win) peak = Math.max(peak, t.capitalBefore ?? 0, t.capitalAfter ?? 0);
  if (!(peak > 0)) {
    // capitalBefore/After already ngung write (era stakeAmt) → peak old luon = 0 →
    // drawdown KHONG BAO GIO ban. Dung peak NGUOC tu anchor that nowEq (balance
    // after trade vua close), tru dan delta chuan (S × pnlPct/100) theo thu tu close
    // new → old; trade not do is delta (NaN) then skip — not bia.
    let eq = nowEq;
    peak = eq > 0 ? eq : 0;
    const seq = win
      .map((t) => ({ at: +new Date(t.exitTime!), d: deltaUsdOf(t) }))
      .filter((x) => Number.isFinite(x.d))
      .sort((a, b) => b.at - a.at);
    for (const x of seq) {
      eq -= x.d;
      if (eq > peak) peak = eq;
    }
  }
  if (!(peak > 0)) return null;
  const level = peak * (1 - ddPct / 100);
  if (level <= 0) return null;
  if (prevEq >= level && nowEq < level) return { peak, level, nowEq, ddPct };
  return null;
}

/** tg ready check giong engine (token + chatId deu must has) */
const tgReady = (): boolean => Boolean(effectiveToken().token && effectiveChatId().id);

/**
 * Diem don SAU KHI DONG LENH — goi thay cho cum "if (tgReady) { s2 = await
 * readAutoState(); void tgSendMessage(msgClose(...)) }" lap 5 cho in
 * engine.ts: (1) push AUTO CLOSE tru when mute "close"; (2) 🔴 loss streak
 * when chuoi loss cham boi TG_STREAK_ALERT; (3) 🔴 drawdown when von cat down
 * muc dinh 24h × (1 − TG_DD_ALERT%). Telegram is phu — error gui not throw.
 */
export async function notifyClosed(closed: AutoTradeRow): Promise<void> {
  if (!tgReady()) return;
  try {
    const st: AutoState = await readAutoState();
    // Unified dry-run Balance (settled wallet, all paper books) — same number
    // /api/capital reports when no position is open. Live Balance comes from
    // the Binance API call, never from this helper.
    const closeScope = isFlashMethod((closed as any).methodId) ? "flash" : "main";
    const unified = await readUnifiedSettled(closeScope).catch(() => null);
    const balAfter = await getBalance(closeScope).catch(() => unified?.balance ?? st.capital ?? (closed.capitalAfter ?? 0)); // Total Balance = Free + Locked, 1 nguon duy nhat
    // Delta chuan single-ledger (S × pnlPct/100, fallback chuoi co that);
    // NaN → giu 0 nhu hanh vi old — balBefore only phu vu cho nguong dd.
    const dSelf = deltaUsdOf(closed);
    const deltaUsdt = Number.isFinite(dSelf) ? dSelf : 0;
    const balBefore = balAfter - deltaUsdt;
    if (!tgMuted("close")) {
      // Track record = Book B THẬT (đúng label "Book B only"): st.stats tính từ
      // closedAsc (full history autoTrade, không trộn 4 book, không cap) và
      // netPnlPct = Σ(stakeAmt × pnlPct/100) / start — ROI vốn thật của book.
      // Trước đây dùng unified.netPnlPct = (free-cash − start)/start: free đã bị
      // trừ margin locked (staking.lockStake bump −S) → khi có lệnh mở, dòng
      // "Net ROI" nhảy âm giả (6 lệnh force ×10% → hiện -38.91% trong khi equity
      // thật +0.18%). unified vẫn dùng cho balAfter (số cash chuẩn).
      await tgSendMessage(
        msgClose(closed,
          closeScope === "flash" && unified ? unified.closed : st.stats.closed,
          closeScope === "flash" && unified ? unified.winRate : st.stats.winRate,
          closeScope === "flash" && unified ? unified.netPnlPct : st.stats.netPnlPct,
          balAfter),
        "HTML",
      );
    }
    const n = pval("TG_STREAK_ALERT", TG_STREAK_ALERT);
    if (n > 0) {
      const chain = losingStreakTrades(st.trades);
      if (chain.length >= n && chain.length % n === 0) {
        await tgSendMessage(msgLossStreak(chain.length, chain, balAfter), "HTML");
      }
    }
    const dd = pval("TG_DD_ALERT", TG_DD_ALERT);
    if (dd > 0) {
      const x = ddCrossOf(st.trades, balBefore, balAfter, dd, 86_400_000, Date.now());
      if (x) await tgSendMessage(msgDrawdown(x, closed), "HTML");
    }
  } catch {
    // telegram is phu — not block vong engine
  }
}
