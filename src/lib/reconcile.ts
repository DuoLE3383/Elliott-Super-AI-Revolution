// ─── reconcile — READ-ONLY DB ↔ Binance USDT-M position check (pure core) ────
// Compares the positions Elliott BELIEVES are live (LiveBook status='open',
// venue binance — the only table that mirrors real positions; paper books are
// never compared) with what Binance actually holds (positionRisk with
// positionAmt != 0, plus openOrders). REPORT ONLY: nothing here places, closes,
// cancels or repairs anything. The IO side lives in reconcile-run.ts; this file
// stays pure so it is fully unit-testable (tests/reconcile.test.mts).

export type PosSide = "LONG" | "SHORT";

/** one open LiveBook row (only the fields the diff needs) */
export interface DbOpenPos {
  symbol: string;
  side: string; // LONG | SHORT
  qty: number;
}

/** one Binance positionRisk row (raw strings as the API returns them) */
export interface ExchangePos {
  symbol: string;
  positionAmt: string | number;
  positionSide?: string; // BOTH (one-way) | LONG | SHORT (hedge)
}

/** one Binance openOrders row (only symbol is used) */
export interface ExchangeOrder {
  symbol: string;
}

export interface SymSide {
  symbol: string;
  side: PosSide;
}

export interface PosDiff {
  /** DB says open, Binance has nothing on that symbol */
  onlyInDb: SymSide[];
  /** Binance holds a position the DB does not know about */
  onlyOnExchange: SymSide[];
  /** both sides hold the symbol but in opposite directions */
  sideMismatch: Array<{ symbol: string; dbSide: PosSide; exSide: PosSide }>;
  /** same symbol+side, quantity differs by more than QTY_TOL (relative) */
  qtyMismatch: SymSide[];
  /** open orders on a symbol with neither a DB row nor an exchange position */
  orphanOrders: string[];
}

export const QTY_TOL = 0.05;

const normSide = (s: unknown): PosSide | null => {
  const u = String(s ?? "").toUpperCase();
  return u === "LONG" ? "LONG" : u === "SHORT" ? "SHORT" : null;
};

/** positionRisk row → {symbol, side, qty} or null when flat/invalid */
export function exchangeSide(p: ExchangePos): { symbol: string; side: PosSide; qty: number } | null {
  const amt = Number(p.positionAmt);
  if (!Number.isFinite(amt) || amt === 0) return null;
  const ps = normSide(p.positionSide);
  return { symbol: String(p.symbol).toUpperCase(), side: ps ?? (amt > 0 ? "LONG" : "SHORT"), qty: Math.abs(amt) };
}

function aggregate(rows: Array<{ symbol: string; side: PosSide; qty: number }>): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.symbol}|${r.side}`;
    m.set(k, (m.get(k) ?? 0) + (Number.isFinite(r.qty) ? Math.abs(r.qty) : 0));
  }
  return m;
}

const splitKey = (k: string): SymSide => {
  const [symbol, side] = k.split("|");
  return { symbol, side: side as PosSide };
};
const bySym = (a: { symbol: string }, b: { symbol: string }): number => a.symbol.localeCompare(b.symbol);

/** Pure diff. dbOpen = LiveBook open rows; exchangePositions = positionRisk rows
 *  (flat rows ignored); openOrders optional. Rows of the same symbol+side are summed. */
export function diffPositions(dbOpen: DbOpenPos[], exchangePositions: ExchangePos[], openOrders: ExchangeOrder[] = []): PosDiff {
  const dbRows: Array<{ symbol: string; side: PosSide; qty: number }> = [];
  for (const r of dbOpen) {
    const side = normSide(r.side);
    if (!side || !r.symbol) continue;
    dbRows.push({ symbol: String(r.symbol).toUpperCase(), side, qty: Number(r.qty) });
  }
  const exRows = exchangePositions.map(exchangeSide).filter((x): x is { symbol: string; side: PosSide; qty: number } => x != null);
  const db = aggregate(dbRows);
  const ex = aggregate(exRows);

  const out: PosDiff = { onlyInDb: [], onlyOnExchange: [], sideMismatch: [], qtyMismatch: [], orphanOrders: [] };
  const dbKeysLeft = new Set(db.keys());
  const exKeysLeft = new Set(ex.keys());

  // same symbol+side → compare quantity
  for (const k of db.keys()) {
    if (!ex.has(k)) continue;
    dbKeysLeft.delete(k);
    exKeysLeft.delete(k);
    const a = db.get(k) ?? 0;
    const b = ex.get(k) ?? 0;
    const den = Math.max(a, b);
    if (den > 0 && Math.abs(a - b) / den > QTY_TOL) out.qtyMismatch.push(splitKey(k));
  }
  // leftovers: same symbol on both sides but opposite direction → side mismatch
  const exLeftBySym = new Map<string, string>();
  for (const k of exKeysLeft) exLeftBySym.set(splitKey(k).symbol, k);
  for (const k of [...dbKeysLeft]) {
    const { symbol, side } = splitKey(k);
    const ek = exLeftBySym.get(symbol);
    if (!ek) continue;
    out.sideMismatch.push({ symbol, dbSide: side, exSide: splitKey(ek).side });
    dbKeysLeft.delete(k);
    exKeysLeft.delete(ek);
    exLeftBySym.delete(symbol);
  }
  for (const k of dbKeysLeft) out.onlyInDb.push(splitKey(k));
  for (const k of exKeysLeft) out.onlyOnExchange.push(splitKey(k));

  const held = new Set<string>([...dbRows.map((r) => r.symbol), ...exRows.map((r) => r.symbol)]);
  const orphan = new Set<string>();
  for (const o of openOrders) {
    const s = String(o?.symbol ?? "").toUpperCase();
    if (s && !held.has(s)) orphan.add(s);
  }
  out.orphanOrders = [...orphan].sort();
  out.onlyInDb.sort(bySym);
  out.onlyOnExchange.sort(bySym);
  out.sideMismatch.sort(bySym);
  out.qtyMismatch.sort(bySym);
  return out;
}

export function diffCount(d: PosDiff): number {
  return d.onlyInDb.length + d.onlyOnExchange.length + d.sideMismatch.length + d.qtyMismatch.length + d.orphanOrders.length;
}

/** stable signature of a diff ("" = in sync) — used for change detection + cooldown */
export function diffSignature(d: PosDiff): string {
  if (diffCount(d) === 0) return "";
  return [
    `db:${d.onlyInDb.map((x) => `${x.symbol}/${x.side}`).join(",")}`,
    `ex:${d.onlyOnExchange.map((x) => `${x.symbol}/${x.side}`).join(",")}`,
    `side:${d.sideMismatch.map((x) => `${x.symbol}/${x.dbSide}/${x.exSide}`).join(",")}`,
    `qty:${d.qtyMismatch.map((x) => `${x.symbol}/${x.side}`).join(",")}`,
    `ord:${d.orphanOrders.join(",")}`,
  ].join(";");
}

// ─── result + Telegram decision ──────────────────────────────────────────────

export type ReconcileStatus = "in-sync" | "diverged" | "no-key" | "error";

export interface ReconcileCounts {
  dbOpen: number;
  exchangeOpen: number;
  openOrders: number;
  onlyInDb: number;
  onlyOnExchange: number;
  sideMismatch: number;
  qtyMismatch: number;
  orphanOrders: number;
}

export interface ReconcileResult {
  at: number;
  status: ReconcileStatus;
  counts: ReconcileCounts | null;
  diff: PosDiff | null;
  note?: string;
}

export function countsOf(dbOpen: number, exchangeOpen: number, openOrders: number, d: PosDiff): ReconcileCounts {
  return {
    dbOpen,
    exchangeOpen,
    openOrders,
    onlyInDb: d.onlyInDb.length,
    onlyOnExchange: d.onlyOnExchange.length,
    sideMismatch: d.sideMismatch.length,
    qtyMismatch: d.qtyMismatch.length,
    orphanOrders: d.orphanOrders.length,
  };
}

export const ALERT_COOLDOWN_MS = 60 * 60_000;

/** alert memory between runs. lastSig = the state last COMMUNICATED to the
 *  channel (null = nothing yet since boot) — not merely the last observed one,
 *  so a cooldown-suppressed change is retried instead of being lost. */
export interface AlertState {
  lastSig: string | null;
  sentAt: Record<string, number>;
}

export function newAlertState(): AlertState {
  return { lastSig: null, sentAt: {} };
}

export interface AlertDecision {
  send: boolean;
  sig: string;
  recovered: boolean;
  /** lastSig before this decision (for undoAlert when the send fails) */
  prev: string | null;
}

/** Decide whether this run should notify. Only when the state differs from the
 *  last one COMMUNICATED (in-sync→diverged, diverged→in-sync, diff content
 *  changed); an identical diff is never re-sent within ALERT_COOLDOWN_MS. A change
 *  suppressed by the cooldown is NOT recorded as communicated, so it is sent once
 *  the cooldown passes (the channel never stays on a stale "in sync" while
 *  diverged). no-key/error never change state and never alert.
 *  First run after boot: in-sync → silent; diverged → alert. Mutates `st`. */
export function decideAlert(st: AlertState, r: ReconcileResult, now: number): AlertDecision {
  const prev = st.lastSig;
  if (r.status !== "in-sync" && r.status !== "diverged") return { send: false, sig: prev ?? "", recovered: false, prev };
  const sig = r.status === "in-sync" || !r.diff ? "" : diffSignature(r.diff);
  if (prev === sig) return { send: false, sig, recovered: false, prev };
  if (prev === null && sig === "") {
    st.lastSig = ""; // boot baseline: in sync, nothing to say
    return { send: false, sig, recovered: false, prev };
  }
  const recovered = sig === "" && prev !== null && prev !== "";
  const last = st.sentAt[sig];
  if (last != null && now - last < ALERT_COOLDOWN_MS) return { send: false, sig, recovered, prev };
  st.lastSig = sig;
  st.sentAt[sig] = now;
  for (const [k, t] of Object.entries(st.sentAt)) if (now - t > 24 * ALERT_COOLDOWN_MS) delete st.sentAt[k];
  return { send: true, sig, recovered, prev };
}

/** the Telegram send failed → forget it, so the next run retries */
export function undoAlert(st: AlertState, d: AlertDecision): void {
  if (!d.send) return;
  st.lastSig = d.prev;
  delete st.sentAt[d.sig];
}

/** Telegram text for a CHANNEL others may read: symbols, sides and mismatch
 *  category ONLY — never balances, quantities, notional, keys or account ids. */
export function reconcileMessage(r: ReconcileResult): string {
  const head = "⚖️ Đối chiếu vị thế";
  if (r.status === "in-sync" || !r.diff || diffCount(r.diff) === 0) {
    return `${head} — ĐÃ KHỚP\nDB và sàn Binance đồng bộ trở lại, không còn chênh lệch vị thế.`;
  }
  const d = r.diff;
  const lines = [`${head} — LỆCH DB ↔ Binance`];
  const ss = (xs: SymSide[]): string => xs.map((x) => `${x.symbol} ${x.side}`).join(", ");
  if (d.onlyInDb.length) lines.push(`• DB có / sàn không: ${ss(d.onlyInDb)}`);
  if (d.onlyOnExchange.length) lines.push(`• Sàn có / DB không: ${ss(d.onlyOnExchange)}`);
  if (d.sideMismatch.length) lines.push(`• Lệch chiều: ${d.sideMismatch.map((x) => `${x.symbol} (DB ${x.dbSide} / sàn ${x.exSide})`).join(", ")}`);
  if (d.qtyMismatch.length) lines.push(`• Lệch khối lượng >${Math.round(QTY_TOL * 100)}%: ${ss(d.qtyMismatch)}`);
  if (d.orphanOrders.length) lines.push(`• Lệnh chờ không có vị thế: ${d.orphanOrders.join(", ")}`);
  lines.push("Chỉ báo cáo — hệ thống không tự đặt, đóng hay sửa lệnh/DB.");
  return lines.join("\n");
}

// ─── last result (process-wide, read by GET /api/engine) ─────────────────────

const g = globalThis as { __elliotReconcile?: ReconcileResult };

export function setLastReconcile(r: ReconcileResult): void {
  g.__elliotReconcile = r;
}

/** snapshot-safe view: {at, status, counts} only (no symbols, no amounts) */
export function lastReconcileView(): { at: number; status: ReconcileStatus; counts: ReconcileCounts | null } | null {
  const r = g.__elliotReconcile;
  return r ? { at: r.at, status: r.status, counts: r.counts } : null;
}
