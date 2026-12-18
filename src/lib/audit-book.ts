// ─── Audit-book — RA LAI SO DRY-RUN, compute lai ROI tung closed trade ───────────
//
// Boi canh (0.2.87): lich su dry-run is TICH of many phien ban cong thuc —
// before 0.2.77 ROI gross (not phi), thanh ly has luc not ep −100, DCA write
// entry bang trung binh cong (wrong — bu same notional must is trung binh dieu
// hoa, sua same ban this). So because the tron lan cac trade compute theo "luat old" voi
// trade compute theo "luat new": thong ke win rate — most is phia SHORT, von hay
// di kem bu DCA — not con phan anh correct hieu qua that.
//
// Cong cu this KHONG change luat: no ap DUNG cong thuc chot current hanh (0.2.77+,
// mot nguon voi closeTradeDirect + PATCH /api/autotrade close) up cap
// (entryPrice, exitPrice, leverage, exitKind) DA LUU of tung trade, roi:
//   • audit  — liet ke moi dong lech (stored = recomputed) + thong ke
//              LONG/SHORT tach biet before & after when chuan hoa;
//   • repair — write ROI correct + TINH LAI CHUOI VON (capitalBefore/After chay
//              lai theo thoi gian, stake% × ROI) — sua mot dong that not
//              tai lap chuoi von is book still wrong ve equity.
//
// Thuan (not IO) — API route read DB roi truyen enter; test chay truc tiep.

import { feeRoi, pval, RISK_MAX_STAKE } from "./params";
import { fetchKlinesDirect } from "./klines-direct";
import { combineClosePnl } from "./trade-mgmt";

/** Historical stake envelope for AUDIT ONLY: [0.5 .. max(50, RISK_MAX_STAKE)] (pre-hard-limit). Deliberately
 *  NOT the live clampStake (which is capped by HARD_MAX_STAKE_PCT): trades opened
 *  before the 3% hard limit must not be flagged/rewritten by an audit repair. */
function clampStake(riskPct: number): number {
  const cap = Math.max(50, Number(pval("RISK_MAX_STAKE", RISK_MAX_STAKE)) || 0);
  return Math.max(0.5, Math.min(cap, riskPct));
}

// ─── Kieu dau enter — struct toi thieu, an khop voi AutoTradeRow ────────────────

export interface AuditTradeRow {
  id: string;
  side: string;
  status: string;
  entryPrice: number;
  exitPrice: number | null;
  leverage: number;
  stakePct: number | null;
  exitKind: string | null;
  pnlPct: number | null;
  p1Pct?: number | null;
  p1Share?: number | null;
  stakeAmt?: number | null; // H8/M7 — margin khoa luc open (single ledger)
  capitalBefore: number | null;
  capitalAfter: number | null;
  createdAt: string | Date;
  /** engine write luc MO trade (0.3.55) — thieu then fallback createdAt */
  entryTime?: string | Date | null;
  /** engine write luc DONG trade (0.3.55) — thieu then fallback createdAt */
  exitTime?: string | Date | null;
}

export interface AuditRowIssue {
  id: string;
  kind?: "pnl" | "stake";
  side: string;
  symbol?: string;
  interval?: string;
  exitKind: string | null;
  stored: number;
  expected: number;
  diff: number;
}

export interface AuditSideStat {
  side: "LONG" | "SHORT";
  closed: number;
  wins: number;
  winRate: number;
  netPnl: number;
  /** so trade of phia this is compute wrong theo cong thuc current hanh */
  mismatched: number;
}

export interface AuditReport {
  total: number;
  closed: number;
  checked: number;
  ok: number;
  issues: AuditRowIssue[];
  /** thong ke theo phia — before (book luu) and after (chuan hoa cong thuc current hanh) */
  sides: { before: AuditSideStat[]; after: AuditSideStat[] };
  /** tong ROI toan book: before vs after chuan hoa */
  netBefore: number;
  netAfter: number;
}

// ─── Cong thuc chot HIEN HANH — mot nguon voi closeTradeDirect / PATCH close ──
// (entry/exit fetch TU DONG DA LUU — audit not doan lai gia enter/exit, only compute
// lai ROI correct luat tu same cap gia that book write.)

/** ROI % ky vong of mot closed trade theo cong thuc current hanh (0.2.77+):
 *  move% × don bay − phi round-trip; thanh ly (di chuyen bat loi cham
 *  100/lev %) ep −100; not bao gio below −100.
 *  0.2.88 — VA BUG DAO DAU: before here `adverse = -movePct` cho SHORT khien
 *  dieu kien `adverse <= -(100/lev)` ban enter trade SHORT THANG large (move ≥
 *  100/lev %) thay because trade THUA den han thanh ly — mot SHORT ×5 win ≥20%
 *  gia is write −100 lieu mang. Gio dung thang movePct ≤ −(100/lev), mot nguon
 *  voi liquidationHit() of engine (autotrade.ts) — kiem thu hoi quy o
 *  scripts/test-audit-book.mts chot ca 4 goc LONG/SHORT × win/loss. */
export function expectedPnlPctOf(row: Pick<AuditTradeRow, "side" | "entryPrice" | "exitPrice" | "leverage" | "exitKind" | "p1Pct" | "p1Share">): number | null {
  const entry = row.entryPrice;
  const exit = row.exitPrice;
  const lev = row.leverage;
  if (!entry || !exit || !(lev > 0)) return null;
  const movePct = row.side === "SHORT" ? ((entry - exit) / entry) * 100 : ((exit - entry) / entry) * 100;
  let rem = Math.round((movePct * lev - feeRoi(lev)) * 100) / 100;
  if (lev > 1 && movePct <= -(100 / lev)) rem = -100;
  else if (rem < -100) rem = -100;
  // FIX 0.3.x — trade Runner already bank TP1: tong = combine(p1, rem), not must rem tran.
  // Day is ly do XAUT/NEAR/ATOM luu pnlPct = rem (thieu phan bank) that Audit old still bao clean.
  return combineClosePnl(row.p1Pct ?? null, row.p1Share ?? null, rem);
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/** Dot check — tra bao cao day du, KHONG dung DB. */
export function auditBook(trades: AuditTradeRow[]): AuditReport {
  const closed = trades.filter((t) => t.status === "closed" && t.exitPrice != null && t.entryPrice > 0);
  const issues: AuditRowIssue[] = [];
  let ok = 0;
  for (const t of closed) {
    const expected = expectedPnlPctOf(t);
    if (expected == null) continue;
    const stored = t.pnlPct ?? 0;
    const pnlBad = Math.abs(stored - expected) > 0.005;
    const storedStake = t.stakePct ?? 10;
    const expectedStake = clampStake(storedStake);
    const stakeBad = Math.abs(storedStake - expectedStake) > 0.005;
    if (!pnlBad && !stakeBad) {
      ok += 1;
      continue;
    }
    if (pnlBad) {
      issues.push({
        id: t.id,
        kind: "pnl",
        side: t.side === "SHORT" ? "SHORT" : "LONG",
        symbol: (t as { symbol?: string }).symbol,
        interval: (t as { interval?: string }).interval,
        exitKind: t.exitKind ?? null,
        stored: round2(stored),
        expected,
        diff: round2(expected - stored),
      });
    }
    if (stakeBad) {
      issues.push({
        id: t.id,
        kind: "stake",
        side: t.side === "SHORT" ? "SHORT" : "LONG",
        symbol: (t as { symbol?: string }).symbol,
        interval: (t as { interval?: string }).interval,
        exitKind: t.exitKind ?? null,
        stored: round2(storedStake),
        expected: expectedStake,
        diff: round2(expectedStake - storedStake),
      });
    }
  }
  return {
    total: trades.length,
    closed: closed.length,
    checked: closed.length,
    ok,
    issues,
    sides: { before: sideStats(trades, false), after: sideStats(trades, true) },
    netBefore: round2(closed.reduce((a, t) => a + (t.pnlPct ?? 0), 0)),
    netAfter: round2(closed.reduce((a, t) => a + (expectedPnlPctOf(t) ?? t.pnlPct ?? 0), 0)),
  };
}

/** Stats theo phia — `fixed` = false dung ROI in progress luu, true dung ROI chuan. */
function sideStats(trades: AuditTradeRow[], fixed: boolean): AuditSideStat[] {
  const out: AuditSideStat[] = [];
  for (const side of ["LONG", "SHORT"] as const) {
    const rows = trades.filter((t) => t.status === "closed" && t.side === side && t.exitPrice != null && t.entryPrice > 0);
    const wins = rows.filter((t) => ((fixed ? expectedPnlPctOf(t) : t.pnlPct) ?? 0) > 0).length;
    const net = rows.reduce((a, t) => a + ((fixed ? expectedPnlPctOf(t) : t.pnlPct) ?? 0), 0);
    const mismatched = rows.filter((t) => {
      const e = expectedPnlPctOf(t);
      const pnlBad = e != null && Math.abs((t.pnlPct ?? 0) - e) > 0.005;
      const stakeBad = Math.abs((t.stakePct ?? 10) - clampStake(t.stakePct ?? 10)) > 0.005;
      return pnlBad || stakeBad;
    }).length;
    out.push({
      side,
      closed: rows.length,
      wins,
      winRate: rows.length ? Math.round((wins / rows.length) * 1000) / 10 : 0,
      netPnl: round2(net),
      mismatched,
    });
  }
  return out;
}

// ─── Repair — sua ROI + tai lap CHUOI VON theo thoi gian ─────────────────────

export interface RepairUpdate {
  stakePct?: number;
  id: string;
  /** ROI already chuan hoa (only xuat current when different so in progress luu) */
  pnlPct?: number;
  capitalBefore?: number;
  capitalAfter?: number;
}

export interface RepairPlan {
  updates: RepairUpdate[];
  /** so dong thuc su thay change ROI */
  pnlFixed: number;
  /** so dong is dan lai moc von (chuoi von chay lai) */
  capitalRefixed: number;
  /** von cuoi chuoi after repair */
  finalCapital: number | null;
  /** book has >1 trade open — trade MO is skip (not dan lai capitalBefore):
   *  chuoi von only biet moc tai thoi diem createdAt, ≥2 trade open same kep
   *  between hai lan close then not has cach gan correct cho ca hai — re-anchor
   *  loai this will lam meo margin/stake% in progress chay (guard V3). */
  opensSkipped: number;
}

/**
 * Lap ke hoach sua toan book — 0.3.55 RE-ANCHOR theo bat bien CAPITAL-AT-OPEN.
 *
 * Ban ≤0.3.54 noi chuoi TUAN TU theo createdAt (cb ke thua ca trade before) —
 * correct cho book tuan tu thuan, but SAI ban chat cho book chong vi the (many
 * trade chay song song): cb of mot trade is VON TAI THOI DIEM MO (= base + Σ
 * pnl already chot before luc open), not must ca of trade close lien before in
 * thu tu createdAt. Chay repair old above book chong vi the is dan wrong cb ca hai
 * chieu + write lai delta wrong — equity still tu hop le (ΣΔ not mat) but tung moc
 * von meo, audit bao "dut" o at (46 dong above book B that).
 *
 * Luat 0.3.55 (mot nguon voi detector audit-capital-sync + engine write cb):
 *   • settle = closed trade du du lieu, sap theo thoi diem DONG (exitTime);
 *   • moc neo = base vi (wallet-aware) > capitalBefore settle som most > 1000;
 *   • quet theo thoi diem MO increase dan: cb = anchor + Σ delta cac settle already
 *     chot voi exitTime ≤ entryTime +2s (cua book same tick close→open);
 *   • delta = cb × stake% × ROI% (ROI chuan current hanh), ca = cb + delta, bottom 0;
 *   • trade MO: only dan cb when book has ≤1 trade open — ≥2 trade open then skip het
 *     (guard V3, opensSkipped>0) to not meo margin/stake% in progress chay.
 * Chay hai lan lien cho exit same ket qua (idempotent) — lan hai 0 cap nhat.
 */
export function repairBook(trades: AuditTradeRow[], base?: number): RepairPlan {
  const openCount = trades.filter((t) => t.status !== "closed").length;
  const isSettle = (t: AuditTradeRow): boolean =>
    t.status === "closed" && t.exitPrice != null && t.entryPrice > 0;
  const tEn = (t: AuditTradeRow): number => +(new Date(t.entryTime ?? t.createdAt));
  const tEx = (t: AuditTradeRow): number => +(new Date(t.exitTime ?? t.createdAt));
  const storedDelta = (t: AuditTradeRow): number | null =>
    t.capitalAfter != null && t.capitalBefore != null ? round2(t.capitalAfter - t.capitalBefore) : null;

  // settle: moi closed trade du du lieu, sap theo thoi diem DONG — trat tu tien
  // that enter vi, KHONG must createdAt (trade open before has the close after).
  const settle = trades.filter(isSettle).sort((a, b) => tEx(a) - tEx(b));
  // moc neo: base vi (wallet-aware) > capitalBefore of settle som most > 1000
  const anchor =
    base != null && base > 0
      ? base
      : settle.length > 0
        ? settle[0].capitalBefore ?? 1000
        : 1000;

  // ROI chuan current hanh of tung settle — also is ROI will is write if lech
  const pnlOf = new Map<string, number>();
  for (const s of settle) pnlOf.set(s.id, expectedPnlPctOf(s) ?? s.pnlPct ?? 0);

  const deltaAt = new Map<string, number>(); // delta chuan of settle already quet
  const updates = new Map<string, RepairUpdate>();
  let sweep = 0;
  let pnlFixed = 0;
  let capitalRefixed = 0;
  let finalCapital: number | null = null;

  const chron = [...trades].sort((a, b) => tEn(a) - tEn(b));
  for (const t of chron) {
    // nap moi settle already CHOT before luc MO trade this (+2s cho close/open same tick)
    while (sweep < settle.length && tEx(settle[sweep]) <= tEn(t) + 2_000) {
      const s = settle[sweep];
      if (s.id === t.id) break; // trade not tu chot enter von luc MO chinh no
      sweep += 1;
    }
    const u: RepairUpdate = { id: t.id };
    if (isSettle(t)) {
      // M7 fix — KHONG con viet capitalBefore/capitalAfter: chuoi von already dead
      // after migration single ledger, caller also skip 2 spread this. Repair only
      // write pnlPct + stakePct (hai thu con has nghia); capitalRefixed luon 0 —
      // toast/log not con noi doi "already dan lai N moc von".
      const pnl = pnlOf.get(t.id) ?? t.pnlPct ?? 0;
      if (Math.abs((t.pnlPct ?? 0) - pnl) > 0.005) {
        u.pnlPct = pnl;
        pnlFixed += 1;
      }
      const stake = clampStake(t.stakePct ?? 10);
      if (stake !== (t.stakePct ?? 10)) u.stakePct = stake;
      // delta bao cao theo single ledger: stakeAmt × pnl/100 (chuoi cb×stake×pnl
      // only correct when stake compute above von-dong — not con correct after migration)
      const delta = round2(((t.stakeAmt ?? 0) * (pnl / 100)) * 100) / 100;
      deltaAt.set(t.id, delta);
      // finalCapital set after loop as wallet
    } else {
      // trade MO (or closed thieu exitPrice): not has delta rieng — not write
      // gi enter von (H8/M7). Van kiem stakePct lech envelope to sua.
      const isOpen = t.status !== "closed";
      if (isOpen && openCount > 1) continue;
      const stake = clampStake(t.stakePct ?? 10);
      if (stake !== (t.stakePct ?? 10)) u.stakePct = stake;
    }
    if (Object.keys(u).length > 1) updates.set(t.id, u);
  }
  let sumDelta = 0;
  for (const d of deltaAt.values()) sumDelta += d;
  finalCapital = round2(anchor + sumDelta);
  return { updates: [...updates.values()], pnlFixed, capitalRefixed, finalCapital, opensSkipped: openCount > 1 ? openCount : 0 };
}


// Entry close audit 0.4.2
// English only from here on. This check is separate from auditBook.
// auditBook verifies stored ROI from stored entry and exit. It never
// re-derives prices. auditEntryClose verifies entryPrice against the
// closed candle close at entryTime. A ticker entry drifts from close.
// A 0.4.2 entry must equal closed close. Flag when abs diff exceeds 0.5 pct.
// No history rewrite. This is a read-only report.

export interface EntryCloseRow {
  id: string;
  symbol: string;
  interval: string;
  entryPrice: number;
  entryTime: string | Date | number | null;
  createdAt: string | Date;
}

export interface EntryCloseIssue {
  id: string;
  symbol: string;
  interval: string;
  entryPrice: number;
  closePrice: number;
  diffPct: number;
  label: string;
  flagged: boolean;
}

export interface EntryCloseReport {
  total: number;
  checked: number;
  closeCount: number;
  tickerCount: number;
  flaggedCount: number;
  avgAbsDiff: number;
  maxAbsDiff: number;
  issues: Array<EntryCloseIssue>;
}

function tfMinOf(interval: string): number {
  if (interval === "1m") return 1;
  if (interval === "5m") return 5;
  if (interval === "15m") return 15;
  if (interval === "30m") return 30;
  if (interval === "1h") return 60;
  if (interval === "4h") return 240;
  if (interval === "1d") return 1440;
  if (interval === "1w") return 10080;
  return 15;
}

function entryMsOf(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (raw instanceof Date) return raw.getTime();
  const s = String(raw);
  if (s.trim() === "") return 0;
  const asNum = Number(s);
  if (Number.isFinite(asNum) && s.includes("-") === false && s.includes("/") === false && s.includes(":") === false) return asNum;
  const d = new Date(s).getTime();
  return Number.isFinite(d) ? d : 0;
}

export async function closedCloseAt(symbol: string, interval: string, entryMs: number): Promise<number> {
  try {
    const tfMin = tfMinOf(interval);
    const curStart = entryMs - entryMs % (tfMin * 60000);
    const closedEnd = curStart - 1;
    const kl = await fetchKlinesDirect(symbol, interval, 3, { endTime: closedEnd });
    const last = kl.at(-1);
    if (!last) return 0;
    return last.c;
  } catch {
    return 0;
  }
}

export async function auditEntryClose(trades: Array<AuditTradeRow>): Promise<EntryCloseReport> {
  const closed = trades.filter((t) => t.status === "closed" && t.entryPrice > 0);
  const issues: Array<EntryCloseIssue> = Array.of();
  let closeCount = 0;
  let tickerCount = 0;
  let flaggedCount = 0;
  let sumAbs = 0;
  let maxAbs = 0;
  for (const t of closed) {
    const asRow = t as unknown as EntryCloseRow;
    const entryMs = entryMsOf(asRow.entryTime ?? t.createdAt);
    if (!entryMs) continue;
    const sym = asRow.symbol ?? "";
    const itv = asRow.interval ?? "";
    if (!sym || !itv) continue;
    const closePrice = await closedCloseAt(sym, itv, entryMs);
    if (!closePrice) continue;
    const diffPct = (t.entryPrice - closePrice) / closePrice * 100;
    const absDiff = diffPct < 0 ? -diffPct : diffPct;
    const isClose = absDiff <= 0.001;
    const flagged = absDiff > 0.5;
    if (isClose) closeCount += 1;
    else tickerCount += 1;
    if (flagged) flaggedCount += 1;
    sumAbs += absDiff;
    if (absDiff > maxAbs) maxAbs = absDiff;
    issues.push({
      id: t.id,
      symbol: sym,
      interval: itv,
      entryPrice: t.entryPrice,
      closePrice,
      diffPct: Math.round(diffPct * 10000) / 10000,
      label: isClose ? "close" : "ticker",
      flagged,
    });
  }
  const checked = issues.length;
  return {
    total: trades.length,
    checked,
    closeCount,
    tickerCount,
    flaggedCount,
    avgAbsDiff: checked ? Math.round(sumAbs / checked * 10000) / 10000 : 0,
    maxAbsDiff: Math.round(maxAbs * 10000) / 10000,
    issues,
  };
}

