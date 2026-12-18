// ─── binance-live — dat trade THAT qua Binance USDT-M (0.2.97) ────────────────
// LIVE mode = lop MIRROR of book dry-run B: engine giay quyet dinh → module
// this gui MARKET order that + write khop enter bang LiveBook. Dry-run LUON chay
// du live bat hay tat.
//
// Safe:
//   · KHONG has key hop le (binance-keys.json or env) → moi ham tu choi.
//   · LIVE must is bat bang action "liveStart" (engine route) after when
//     testBinanceKeys() OK — state live in engine.json, restart giu nguyen.
//   · Qty: balance × stake% × leverage / price → lam tron theo stepSize of
//     symbol (cache exchangeInfo 12h) → san loc minNotional < 5 USDT then BO.
//   · positionSide one-way (BTCUSDT): LONG = BUY open/SELL close,
//     SHORT = SELL open/BUY close (reduceOnly when close).
//   · Timeout 12s, moi error only log + note enter LiveBook — not bao gio giet
//     dry-run cycle.

import { db } from "./db";
import { effectiveKeys } from "./binance-keys";
import { fetchKlinesDirect } from "./klines-direct";
import { fmtPrice } from "./i18n";
import { binanceNow } from "./binance-time";
import { assertLiveOrders } from "./live-orders-guard";
import { hardLev, hardStake, liveCollateral } from "./hard-limits";

const TRADE_HOST = (): string => {
  const raw = (process.env.BINANCE_TRADE_HOST ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(raw) ? raw : "https://fapi.binance.com";
};

// ── exchangeInfo cache — stepSize/tickSize/minNotional each symbol ────────────

interface SymbolFilter {
  stepSize: number;
  tickSize: number;
  minNotional: number;
}
interface ExchCache {
  at: number;
  map: Map<string, SymbolFilter>;
}
let exchCache: ExchCache | null = null;
const EXCH_TTL = 12 * 60 * 60_000;

// LIVE-SL: DELETE allowed for cancel-all-open-orders
async function signed(method: "GET" | "POST" | "DELETE", endpoint: string, params: Record<string, string> = {}, timeoutMs = 12_000): Promise<{ ok: boolean; status: number; body: unknown }> {
  assertLiveOrders(method, `binance ${endpoint}`);
  const eff = effectiveKeys();
  if (!eff) throw new Error("no-key");
  // TIME-OFFSET — server-corrected timestamp (WSL2 clock drift → Binance -1021)
  const usp = new URLSearchParams({ ...params, timestamp: String(await binanceNow()), recvWindow: "10000" });
  const { createHmac } = await import("crypto");
  usp.set("signature", createHmac("sha256", eff.secret).update(usp.toString()).digest("hex"));
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${TRADE_HOST()}${endpoint}?${usp.toString()}`, {
      method,
      headers: { "X-MBX-APIKEY": eff.key },
      signal: ctl.signal,
    });
    const body: unknown = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(t);
  }
}

export async function symbolFilter(symbol: string): Promise<SymbolFilter | null> {
  const now = Date.now();
  if (!exchCache || now - exchCache.at > EXCH_TTL) {
    try {
      const res = await fetch(`${TRADE_HOST()}/fapi/v1/exchangeInfo`);
      const j = (await res.json()) as { symbols?: Array<{ symbol: string; quantityPrecision?: number; filters?: Record<string, unknown>[] }> };
      const map = new Map<string, SymbolFilter>();
      for (const s of j.symbols ?? []) {
        let stepSize = 0.001;
        let tickSize = 0.0001;
        let minNotional = 5;
        for (const f of s.filters ?? []) {
          if ((f as { filterType?: string }).filterType === "LOT_SIZE") {
            const ss = (f as { stepSize?: string }).stepSize;
            if (ss) stepSize = Number(ss);
          }
          if ((f as { filterType?: string }).filterType === "PRICE_FILTER") {
            const ts = (f as { tickSize?: string }).tickSize;
            if (ts) tickSize = Number(ts);
          }
          if ((f as { filterType?: string }).filterType === "MIN_NOTIONAL") {
            const nv = (f as { notional?: string }).notional;
            if (nv) minNotional = Number(nv);
          }
        }
        map.set(s.symbol, { stepSize, tickSize, minNotional });
      }
      exchCache = { at: now, map };
    } catch {
      return exchCache?.map.get(symbol) ?? null;
    }
  }
  return exchCache.map.get(symbol) ?? null;
}

/** Lam tron qty down boi stepSize (floor) — loai 0. */
export function roundQty(qty: number, step: number): number {
  if (step <= 0) return qty;
  const q = Math.floor(qty / step) * step;
  return Number(q.toPrecision(12));
}

export interface BinanceBalance {
  ok: boolean;
  balance: number | null;
  available?: number | null; // FREQ-SIZE: free margin left on the futures wallet
  canTrade: boolean | null;
  note?: string;
}

/** totalWalletBalance (USDT-M) — von book live. */
export async function liveBalance(): Promise<BinanceBalance> {
  try {
    const r = await signed("GET", "/fapi/v2/account");
    if (!r.ok) {
      const b = r.body as { code?: number; msg?: string } | null;
      return { ok: false, balance: null, canTrade: null, note: b?.msg ?? `HTTP ${r.status}` };
    }
    const acc = r.body as { totalWalletBalance?: string; availableBalance?: string; canTrade?: boolean } | null;
    return {
      ok: true,
      balance: acc?.totalWalletBalance != null ? Number(acc.totalWalletBalance) : null,
      available: acc?.availableBalance != null ? Number(acc.availableBalance) : null, // FREQ-SIZE
      canTrade: acc?.canTrade ?? null,
    };
  } catch (e) {
    return { ok: false, balance: null, canTrade: null, note: e instanceof Error ? e.message : "error" };
  }
}

/** Dat leverage cho symbol (one-way). Error ke — market order still chay voi lev
 *  current has above san. */
async function ensureLeverage(symbol: string, leverage: number): Promise<void> {
  try {
    await signed("POST", "/fapi/v1/leverage", { symbol, leverage: String(Math.max(1, Math.floor(hardLev(leverage)))) });
  } catch {
    /* ignore */
  }
}

export interface MarketOrderResult {
  ok: boolean;
  orderId?: string;
  avgPrice?: number;
  executedQty?: number;
  note?: string;
}

/** MARKET order + read avgPrice khop thuc te (place roi GET order — MARKET
 *  khop gan ngay should avgPrice has san in status FILLED/NEW). */
export async function marketOrder(symbol: string, side: "BUY" | "SELL", qty: number, opts?: { reduceOnly?: boolean }): Promise<MarketOrderResult> {
  try {
    const params: Record<string, string> = {
      symbol,
      side,
      type: "MARKET",
      quantity: String(qty),
      newOrderRespType: "RESULT",
    };
    if (opts?.reduceOnly) params.reduceOnly = "true";
    const r = await signed("POST", "/fapi/v1/order", params);
    const b = r.body as { orderId?: number; avgPrice?: string; executedQty?: string; status?: string; msg?: string; code?: number } | null;
    if (!r.ok || !b?.orderId) {
      return { ok: false, note: b?.msg ?? `HTTP ${r.status}` };
    }
    let avg = Number(b.avgPrice ?? 0);
    let exec = Number(b.executedQty ?? 0);
    if (!avg || avg <= 0) {
      // MARKET RESULT tra avgPrice=0 o mot so truong hop — GET lai
      const g = await signed("GET", "/fapi/v1/order", { symbol, orderId: String(b.orderId) });
      const gb = g.body as { avgPrice?: string; executedQty?: string } | null;
      if (gb?.avgPrice) avg = Number(gb.avgPrice);
      if (gb?.executedQty) exec = Number(gb.executedQty);
    }
    return { ok: true, orderId: String(b.orderId), avgPrice: avg > 0 ? avg : undefined, executedQty: exec > 0 ? exec : undefined };
  } catch (e) {
    return { ok: false, note: e instanceof Error ? e.message : "error" };
  }
}

/** LIVE-SL - place a STOP_MARKET reduceOnly protective stop (venue-side SL). */
export async function stopMarketOrder(symbol: string, side: "BUY" | "SELL", qty: number, stopPrice: number, tick: number): Promise<MarketOrderResult> {
  try {
    const t = tick > 0 ? tick : 0.0001;
    const sp = Number((Math.round(stopPrice / t) * t).toPrecision(12));
    const params: Record<string, string> = {
      symbol,
      side,
      type: "STOP_MARKET",
      quantity: String(qty),
      stopPrice: String(sp),
      reduceOnly: "true",
      workingType: "MARK_PRICE",
      newOrderRespType: "RESULT",
    };
    const r = await signed("POST", "/fapi/v1/order", params);
    const b = r.body as { orderId?: number; msg?: string } | null;
    if (!r.ok || !b?.orderId) return { ok: false, note: b?.msg ?? `HTTP ${r.status}` };
    return { ok: true, orderId: String(b.orderId) };
  } catch (e) {
    return { ok: false, note: e instanceof Error ? e.message : "error" };
  }
}

/** LIVE-SL - cancel every resting order (the protective stop) for a symbol. */
export async function cancelSymbolOrders(symbol: string): Promise<boolean> {
  try {
    const r = await signed("DELETE", "/fapi/v1/allOpenOrders", { symbol: symbol });
    return r.ok;
  } catch {
    return false;
  }
}

export interface LiveMirrorResult {
  ok: boolean;
  note: string;
  liveId?: string;
}

/** Mirror mot trade MO of book giay → MARKET that + dong LiveBook.
 *  notional = balance × stakePct% × leverage; qty floor theo stepSize;
 *  minNotional not reach → skip trade (write note). */
export async function liveOpen(symbol: string, side: "LONG" | "SHORT", dryRunTradeId: string, leverage: number, stakePct: number, note?: string): Promise<LiveMirrorResult> {
  // HARD-LIMITS — integer leverage <= HARD_MAX_LEV (venue takes integers; floor
  // so the cap can never round up), stake <= HARD_MAX_STAKE_PCT of capital.
  leverage = Math.max(1, Math.floor(hardLev(leverage)));
  stakePct = hardStake(stakePct);
  try {
    const bal = await liveBalance();
    if (!bal.ok || !bal.balance || bal.balance <= 0) {
      return { ok: false, note: `live open skipped: ${bal.note ?? "could not read balance"}` };
    }
    // gia tham chieu: klines 1m gan most (du chinh xac cho qty)
    const kl = await fetchKlinesDirect(symbol, "1m", 2);
    const price = kl.length ? kl[kl.length - 1].c : 0;
    if (!(price > 0)) return { ok: false, note: "live open skipped: could not read price" };
    const f = await symbolFilter(symbol);
    if (!f) return { ok: false, note: "live open skipped: symbol not on futures" };
    // FREQ-SIZE - freqtrade-style slot sizing: collateral per trade =
    // (available balance x tradable ratio) / remaining open slots, then
    // notional = collateral x leverage. Compounds down as slots fill and
    // never over-commits the wallet. HARD-LIMITS: collateral is also capped at
    // min(stakePct, HARD_MAX_STAKE_PCT)% of the wallet balance (capital).
    const slots = Math.max(1, Number(process.env.LIVE_MAX_OPEN ?? 5) || 5);
    const ratio = Math.min(1, Math.max(0.1, Number(process.env.LIVE_BAL_RATIO ?? 0.95) || 0.95));
    const openNow = await db.liveBook.count({ where: { status: "open" } });
    if (openNow >= slots) return { ok: false, note: `live open skipped: max open trades ${slots} reached (LIVE_MAX_OPEN)` };
    const avail = bal.available ?? bal.balance ?? 0;
    const collateral = liveCollateral({ available: avail, balance: bal.balance, ratio, slotsLeft: slots - openNow, stakePct });
    const notional = collateral * leverage;
    let qty = roundQty(notional / price, f.stepSize);
    if (qty <= 0 || qty * price < Math.max(f.minNotional, 5)) {
      return { ok: false, note: `live open skipped: notional ${notional.toFixed(2)} USDT < min ${Math.max(f.minNotional, 5)} USDT` };
    }
    await ensureLeverage(symbol, leverage);
    const ord = await marketOrder(symbol, side === "LONG" ? "BUY" : "SELL", qty);
    if (!ord.ok) return { ok: false, note: `live open error: ${ord.note ?? "?"}` };
    const fill = ord.avgPrice ?? price;
    const row = await db.liveBook.create({
      data: {
        symbol,
        side,
        entryPrice: fill,
        status: "open",
        qty: ord.executedQty ?? qty,
        notional: (ord.executedQty ?? qty) * fill,
        leverage,
        binanceOrderId: ord.orderId,
        dryRunTradeId,
        balanceBefore: bal.balance,
        note: note ?? null,
      },
    });
    // LIVE-SL - place a real protective stop on the venue (never fails the open).
    try {
      if ((process.env.LIVE_SL_ON ?? "1") !== "0") {
        const dry = await db.autoTrade.findUnique({ where: { id: dryRunTradeId } });
        const slPct = dry?.slPct ?? 0;
        if (slPct > 0) {
          const rawStop = side === "LONG" ? fill * (1 - slPct / 100) : fill * (1 + slPct / 100);
          const sl = await stopMarketOrder(symbol, side === "LONG" ? "SELL" : "BUY", ord.executedQty ?? qty, rawStop, f.tickSize);
          if (sl.ok) console.log(`[live] SL placed ${symbol} ${side} stop ${rawStop.toPrecision(6)} orderId ${sl.orderId}`);
          else console.log(`[live] SL not placed ${symbol} - ${sl.note}`);
        } else {
          console.log(`[live] SL skipped ${symbol} - dry trade has no slPct`);
        }
      }
    } catch (e) {
      console.log(`[live] SL error ${symbol}: ${e instanceof Error ? e.message : "unknown"}`);
    }
    console.log(`[live] OPEN ${side} ${symbol} qty ${(ord.executedQty ?? qty).toPrecision(6)} @ ${fmtPrice(fill)} orderId ${ord.orderId} balance ${bal.balance}`);
    return { ok: true, note: "opened", liveId: row.id };
  } catch (e) {
    return { ok: false, note: `live open error: ${e instanceof Error ? e.message : "unknown"}` };
  }
}

/** Mirror mot trade DONG of book giay → MARKET reduceOnly nguoc chieu.
 *  dryRunTradeId khop dong LiveBook in progress open of same symbol. */
export async function liveClose(symbol: string, side: "LONG" | "SHORT", dryRunTradeId: string, exitKind: string): Promise<LiveMirrorResult> {
  try {
    const open = await db.liveBook.findFirst({ where: { status: "open", symbol, dryRunTradeId }, orderBy: { entryTime: "desc" } });
    if (!open) return { ok: false, note: "live close skipped: no open live row found" };
    const ord = await marketOrder(symbol, side === "LONG" ? "SELL" : "BUY", open.qty, { reduceOnly: true });
    const bal = await liveBalance();
    if (!ord.ok) {
      await db.liveBook.update({ where: { id: open.id }, data: { note: `close fail: ${ord.note ?? "?"} (keep open, retry next tick)` } });
      return { ok: false, note: `live close error: ${ord.note ?? "?"}` };
    }
    // LIVE-SL - protective stop is no longer needed once the live position closed.
    await cancelSymbolOrders(symbol);
    const fill = ord.avgPrice ?? open.entryPrice;
    const raw = side === "LONG" ? (fill - open.entryPrice) / open.entryPrice : (open.entryPrice - fill) / open.entryPrice;
    const movePct = Math.round(raw * 100 * 100) / 100;
    const roePct = Math.round(movePct * open.leverage * 100) / 100; // ROI = move × lev (phi 2 chan write note)
    await db.liveBook.update({
      where: { id: open.id },
      data: {
        status: "closed",
        exitPrice: fill,
        exitTime: new Date(),
        exitKind,
        binanceExitOrderId: ord.orderId,
        movePct,
        roePct,
        balanceAfter: bal.ok ? bal.balance : null,
        note: `closed ${exitKind}`,
      },
    });
    console.log(`[live] CLOSE ${side} ${symbol} @ ${fmtPrice(fill)} (${exitKind}) move ${movePct}% balance ${open.balanceBefore ?? "?"}→${bal.balance ?? "?"}`);
    return { ok: true, note: "closed", liveId: open.id };
  } catch (e) {
    return { ok: false, note: `live close error: ${e instanceof Error ? e.message : "unknown"}` };
  }
}

/** RECONCILE — read-only signed GET for the DB↔exchange position check. Only an
 *  allowlist of GET endpoints; never a POST/DELETE (the LIVE_ORDERS guard is
 *  untouched — GET always passes it). Throws "no-key" when no keys configured. */
export type ReadOnlyEndpoint = "/fapi/v2/positionRisk" | "/fapi/v1/openOrders";
export async function signedReadOnly(endpoint: ReadOnlyEndpoint): Promise<{ ok: boolean; status: number; body: unknown }> {
  if (endpoint !== "/fapi/v2/positionRisk" && endpoint !== "/fapi/v1/openOrders") throw new Error(`read-only endpoint not allowed: ${String(endpoint)}`);
  return signed("GET", endpoint);
}

/** LIVE in progress has vi the san nao not — dung to canh bao when turn-off con trade. */
export async function liveOpenCount(): Promise<number> {
  try {
    return await db.liveBook.count({ where: { status: "open" } });
  } catch {
    return 0;
  }
}

// ─── Doc trang thai tu Binance Futures (CHI DOC) ─────────────────────────────
// Moi so PnL/ROI live fetch tu san: REALIZED_PNL + COMMISSION + FUNDING_FEE + Δunrealized.
// TRANSFER (nap/rut) read rieng to not is compute thanh lai.

export interface LiveAccount {
  ok: boolean;
  walletBalance: number | null; // totalWalletBalance: tien ky quy
  marginBalance: number | null; // totalMarginBalance: wallet + unrealized
  unrealizedPnl: number | null; // totalUnrealizedProfit
  note?: string;
}

const numOrNull = (x: unknown): number | null => (x == null || x === "" ? null : Number(x));

export async function liveAccount(): Promise<LiveAccount> {
  try {
    const r = await signed("GET", "/fapi/v2/account");
    if (!r.ok) return { ok: false, walletBalance: null, marginBalance: null, unrealizedPnl: null, note: `account HTTP ${r.status}` };
    const a = r.body as { totalWalletBalance?: string; totalMarginBalance?: string; totalUnrealizedProfit?: string };
    return {
      ok: true,
      walletBalance: numOrNull(a.totalWalletBalance),
      marginBalance: numOrNull(a.totalMarginBalance),
      unrealizedPnl: numOrNull(a.totalUnrealizedProfit),
    };
  } catch (e) {
    return { ok: false, walletBalance: null, marginBalance: null, unrealizedPnl: null, note: e instanceof Error ? e.message : "error" };
  }
}

export interface LiveIncome {
  ok: boolean;
  realized: number;
  commission: number;
  funding: number;
  transfer: number;
  fills: number; // so fill has realized = 0
  wins: number;  // so fill has realized > 0
  note?: string;
}

/** Lat toan bo income of mot incomeType tu moc sinceMs. Trang 1000 dong; con tro = time cuoi + 1. */
async function pageIncome(incomeType: string, sinceMs: number): Promise<Array<{ income: string; time: number }>> {
  const out: Array<{ income: string; time: number }> = [];
  let cursor = sinceMs;
  for (let page = 0; page < 100; page++) {
    const r = await signed("GET", "/fapi/v1/income", { incomeType, startTime: String(cursor), limit: "1000" });
    if (!r.ok) throw new Error(`income ${incomeType} HTTP ${r.status}`);
    const list = (r.body ?? []) as Array<{ income: string; time: number }>;
    out.push(...list);
    if (list.length < 1000) break;
    cursor = list[list.length - 1].time + 1;
  }
  return out;
}

export async function liveIncomeSince(sinceMs: number): Promise<LiveIncome> {
  try {
    const [rp, cm, fd, tr] = await Promise.all([
      pageIncome("REALIZED_PNL", sinceMs),
      pageIncome("COMMISSION", sinceMs),
      pageIncome("FUNDING_FEE", sinceMs),
      pageIncome("TRANSFER", sinceMs),
    ]);
    const sum = (rows: Array<{ income: string }>) => rows.reduce((a, x) => a + Number(x.income), 0);
    const nz = rp.filter((x) => Number(x.income) !== 0);
    return {
      ok: true,
      realized: sum(rp),
      commission: sum(cm),
      funding: sum(fd),
      transfer: sum(tr),
      fills: nz.length,
      wins: nz.filter((x) => Number(x.income) > 0).length,
    };
  } catch (e) {
    return { ok: false, realized: 0, commission: 0, funding: 0, transfer: 0, fills: 0, wins: 0, note: e instanceof Error ? e.message : "error" };
  }
}

// ─── Moc START live (mot cho duy most tao moc) ──────────────────────────────
// Goi after when liveStart thanh cong, and tu POST /api/capital {action:"reset-live"}.
export async function resetLiveBaseline(): Promise<{ ok: boolean; startWallet: number | null; note?: string }> {
  const acc = await liveAccount();
  if (!acc.ok || acc.walletBalance == null) {
    return { ok: false, startWallet: null, note: acc.note ?? "could not read balance when setting START mark" };
  }
  const note = JSON.stringify({ u: acc.unrealizedPnl, src: "start" });
  await db.dryRunState.upsert({
    where: { id: "live" },
    create: { id: "live", capital: acc.walletBalance, resetAt: new Date(), note },
    update: { capital: acc.walletBalance, resetAt: new Date(), note },
  });
  return { ok: true, startWallet: acc.walletBalance };
}
