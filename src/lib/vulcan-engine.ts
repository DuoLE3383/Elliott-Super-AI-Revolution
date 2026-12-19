// ─── VULCAN ENGINE (0.2.93) — book dry-run CHIEN LUOC A, tach biet hoan toan ───
// So A (DonchianBreakout port — ./vulcan) live in bang VulcanBook RIENG,
// KHONG dung bang AutoTrade (book B — Elliott) and engine.ts. Ly do tach bang:
// mot error logic ben A not bao gio lam vo chuoi von of B, and /arena read
// is ca hai book to so head-to-head.
//
// Luong von book A: chuoi tuyen compute nhu book B (capitalAfter ke thua) — mot vi
// the open TOAN CUC tai each thoi diem (don gian, ra book is bang audit-book).
// Capital xuat phat = von vi DryRunState after lan reset gan most (same moc voi B
// to so sanh cong bang), fallback 1000.
//
// Nhip: bam moc klines 15m close (moc :00/:15/:30/:45 + 15s cho kline chot),
// quet lan luot VULCAN_SYMBOLS; open/tkong mot vi the theo decideVulcanLive().
// pm2 restart an toan: stop/peak/trailArmed luu in dong DB, tick ke tiep
// tu nhan lai vi the do tu klines new.

import { db } from "./db";
import { tgSendMessage } from "./telegram-store";
import { fmtPrice } from "./i18n";
import { buildTradeHeader } from "./tg-msgs";
import { readUnifiedSettled } from "./unified-balance";
import { stake as stakeFromWallet, settle as settleToWallet, getWallet } from "./staking";
import { HARD_MAX_STAKE_PCT, hardLev } from "./hard-limits";
import { liquidationClampPnl } from "./liquidation";
import { fetchKlinesDirect } from "./klines-direct";
import { markPriceOf } from "./engine-prices";
import { closedCandles, stopReached } from "./vulcan-guards";
import { feeRoi, pval, VUL_ATR_STOP_MULT, VUL_VOL_FACTOR } from "./params";
import { readWallet } from "./autostate";
import { bookAOn } from "./books-flags";
import {
  VULCAN_DEFAULTS,
  computeIndicators,
  entrySignalAt,
  type Candle,
  type VulcanParams,
} from "./vulcan";

// Pair fetch tu pair scan / Universe — KHONG hardcode, KHONG fallback.
// startVulcanEngine(symbols: string[]) nhan symbols tu scheduler, scan fail -> STANDBY.
export function vulcanSymbolsFromUniverse(universe: string[], topN = 5): string[] {
  return universe.slice(0, topN);
}
export const VULCAN_STAKE_PCT = Math.min(10, HARD_MAX_STAKE_PCT); // HARD-LIMITS: <= 3% equity book A
export const VULCAN_LEV = hardLev(VULCAN_DEFAULTS.leverage); // 5 — correct chien luoc goc, <= HARD_MAX_LEV

/** 0.3.0 — tham so book A read runtime (tune-2 "nang cap cap 2"): correct 2 num RR
 *  (atrStopMult — do rong stop) + quality floor (volFactor — san dong tien);
 *  phan con lai giu VULCAN_DEFAULTS nguyen ven nhu chien luoc goc. Override
 *  runtime qua setOverride → hieu luc NEN 15m KE TIEP (stop new ap cho trade
 *  new — trade in progress open giu stop luc open, correct nghia "not change than phan"). */
function vulcanLiveParams(): VulcanParams {
  return {
    ...VULCAN_DEFAULTS,
    atrStopMult: pval("VUL_ATR_STOP_MULT", VUL_ATR_STOP_MULT),
    volFactor: pval("VUL_VOL_FACTOR", VUL_VOL_FACTOR),
    trailArmRoi: pval("VUL_TRAIL_ARM_ROI", 4),
    trailGapRoi: pval("VUL_TRAIL_GAP_ROI", 2),
    trailLockRoi: pval("VUL_TRAIL_LOCK_ROI", 2),
  };
}

export interface VulcanOpenState {
  side: "LONG" | "SHORT";
  entry: number;
  entryTime: number; // ms — entryTime of dong DB
  barsHeld: number; // so klines 15m already troi qua ke tu klines enter trade
  stopPrice: number;
  peak: number;
  trailArmed: boolean;
}

export type VulcanAction =
  | { kind: "hold" }
  | { kind: "open"; side: "LONG" | "SHORT"; entry: number; stopPrice: number; atr: number }
  | { kind: "close"; price: number; exitKind: string };

/** Trailing has the siet stop/dinh — tra kem to engine write DB cho tick after. */
export interface VulcanLiveState {
  stopPrice: number;
  peak: number;
  trailArmed: boolean;
}

export interface VulcanDecision {
  action: VulcanAction;
  state?: VulcanLiveState;
}

/**
 * Quyet dinh cho MOT symbol tai klines close cuoi same (nowIdx = cuoi mang).
 * Thu tu thoat khop backtest: 1) stop cham (gap → khop open), 2) trailing
 * siet stop, 3) ROI ladder theo phut nam giu, 4) tin hieu thoat mid/RSI
 * (only after minHoldBars klines). Not has vi the → xem tin hieu enter (klines cuoi).
 */
export function decideVulcanLive(candles: Candle[], open: VulcanOpenState | null, p: VulcanParams): VulcanDecision {
  const ind = computeIndicators(candles, p);
  const i = candles.length - 1;
  const bar = candles[i];
  if (i < p.donPeriod + 1) return { action: { kind: "hold" } };

  if (open) {
    const state: VulcanLiveState = { stopPrice: open.stopPrice, peak: open.peak, trailArmed: open.trailArmed };
    // 1) stop theo gia (stop already is trailing siet tu cac tick before)
    if (open.side === "LONG" && bar.l <= state.stopPrice)
      { const isTrailL = state.stopPrice > (open?.entry ?? 0); return { action: { kind: "close", price: Math.min(bar.o, state.stopPrice), exitKind: isTrailL ? "trail" : "sl" }, state }; }
    if (open.side === "SHORT" && bar.h >= state.stopPrice)
      { const isTrailS = state.stopPrice < (open?.entry ?? 0); return { action: { kind: "close", price: Math.max(bar.o, state.stopPrice), exitKind: isTrailS ? "trail" : "sl" }, state }; }

    const movePct = open.side === "LONG" ? ((bar.c - open.entry) / open.entry) * 100 : ((open.entry - bar.c) / open.entry) * 100;
    const heldMin = (bar.t - open.entryTime) / 60000;

    // 2) trailing — cap nhat dinh bang klines current, siet stop cho cac tick after
    if (open.side === "LONG" && bar.h > state.peak) state.peak = bar.h;
    if (open.side === "SHORT" && (state.peak === 0 || bar.l < state.peak)) state.peak = bar.l;
    // TRAIL PARAMS - khong de so cung: arm / gap / lock lay tu p (Panel / env)
    const peakMovePct = open.side === "LONG"
      ? ((state.peak - open.entry) / open.entry) * 100
      : ((open.entry - state.peak) / open.entry) * 100;
    const peakRoi = peakMovePct * VULCAN_LEV;
    // UNIFIED TRAIL ROI duy most: ROI>=4 => stop = ROI-1 (so A tp1Roi=null => luon -1, bam toi TP)
    if (!state.trailArmed && peakRoi >= 4) state.trailArmed = true;
    if (state.trailArmed) {
      const stopRoi = peakRoi - 1;
      const stopMovePct = stopRoi / VULCAN_LEV;
      const ts = open.side === "LONG"
        ? open.entry * (1 + stopMovePct / 100)
        : open.entry * (1 - stopMovePct / 100);
      if (open.side === "LONG" && ts > state.stopPrice) state.stopPrice = ts;
      if (open.side === "SHORT" && ts < state.stopPrice) state.stopPrice = ts;
    }

    // 3) ROI ladder theo % gia + phut nam giu
    for (let k = p.roiLadder.length - 1; k >= 0; k--) {
      if (heldMin >= p.roiLadder[k].afterMin && movePct >= p.roiLadder[k].movePct)
        return { action: { kind: "close", price: bar.c, exitKind: `roi_${p.roiLadder[k].movePct}pct` }, state };
    }

    // 4) tin hieu thoat (mid/RSI) — after minHoldBars klines
    if (open.barsHeld >= p.minHoldBars) {
      if (open.side === "LONG" && (bar.c < ind.donMid[i] || ind.rsi[i] > p.rsiOverbought))
        return { action: { kind: "close", price: bar.c, exitKind: ind.rsi[i] > p.rsiOverbought ? "rsi_exit" : "mid_exit" }, state };
      if (open.side === "SHORT" && (bar.c > ind.donMid[i] || ind.rsi[i] < p.rsiOversold))
        return { action: { kind: "close", price: bar.c, exitKind: ind.rsi[i] < p.rsiOversold ? "rsi_exit" : "mid_exit" }, state };
    }
    const changed =
      state.stopPrice !== open.stopPrice || state.peak !== open.peak || state.trailArmed !== open.trailArmed;
    return { action: { kind: "hold" }, state: changed ? state : undefined };
  }

  const sig = entrySignalAt(candles, ind, i, p);
  if (!sig) return { action: { kind: "hold" } };
  const entry = bar.c;
  const atr = ind.atr[i];
  let distPct = atr > 0 ? ((p.atrStopMult * atr) / entry) * 100 : p.maxStopDistPct;
  if (distPct > p.maxStopDistPct) distPct = p.maxStopDistPct;
  const stopPrice = sig === "LONG" ? entry * (1 - distPct / 100) : entry * (1 + distPct / 100);
  return { action: { kind: "open", side: sig, entry, stopPrice, atr } };
}

// ── So & chuoi von ───────────────────────────────────────────────────────────

// SINGLE LEDGER: von dau cho lenh moi = wallet-settled (so cai duy nhat), khong dung chuoi capitalAfter rieng cua A nua.
// capitalBefore chi de exit so, real capital always from wallet-settled - lockedMargin o engine B / getLockedMargin.
async function vulcanChainHead(): Promise<number> {
  return await getWallet();
}

async function vulcanSymbolTick(symbol: string, lastCandleT: Map<string, number>): Promise<void> {
  const kl = closedCandles(await fetchKlinesDirect(symbol, "15m", 130), 900_000, Date.now());
  if (kl.length < 40) return; // not yet du klines cho Donchian 20 + startup
  const lastT = kl[kl.length - 1].t;
  const newCandle = lastCandleT.get(symbol) !== lastT;

  const openRow = await db.vulcanBook.findFirst({ where: { status: "open" } }); // mot vi the toan cuc book A
  const isOpenForSymbol = openRow?.symbol === symbol;
  // the stop is watched on the live price every tick; candles drive signals and trailing
  const live = openRow && isOpenForSymbol ? await markPriceOf(symbol) : 0;
  const stopNow = !!openRow && isOpenForSymbol && stopReached(openRow.side === "SHORT" ? "SHORT" : "LONG", live, openRow.stopPrice);
  // a candle that closed before the entry says nothing about this position
  const usable = newCandle && !(openRow && isOpenForSymbol && lastT + 900_000 <= openRow.entryTime.getTime());
  if (!stopNow && !usable) return;
  if (usable) lastCandleT.set(symbol, lastT);
  const now = Date.now();

  const open: VulcanOpenState | null =
    openRow && isOpenForSymbol
      ? {
          side: openRow.side === "SHORT" ? "SHORT" : "LONG",
          entry: openRow.entryPrice,
          entryTime: openRow.entryTime.getTime(),
          barsHeld: Math.max(0, Math.floor((lastT - openRow.entryTime.getTime()) / 900_000)),
          stopPrice: openRow.stopPrice,
          peak: openRow.peak,
          trailArmed: openRow.trailArmed,
        }
      : null;

  const decision: ReturnType<typeof decideVulcanLive> = stopNow && open
    ? {
        action: {
          kind: "close",
          price: live,
          exitKind: (open.side === "LONG" ? open.stopPrice > open.entry : open.stopPrice < open.entry) ? "trail" : "sl",
        },
      }
    : decideVulcanLive(kl as Candle[], open, vulcanLiveParams());
  const action = decision.action;

  if (action.kind === "close" && openRow && open) {
    const raw =
      open.side === "LONG" ? (action.price - open.entry) / open.entry : (open.entry - action.price) / open.entry;
    const movePct = Math.round(raw * 100 * 100) / 100;
    // L4 fix — clamp -100% thanh ly giong book B: movePct already danh dau chieu, gap gia
    // exceed 100/lev is thanh ly, ROI not the sau hon -100%.
    const rawRoe = Math.round((movePct * VULCAN_LEV - feeRoi(VULCAN_LEV)) * 100) / 100;
    const liq = liquidationClampPnl(open.side === "SHORT" ? "SHORT" : "LONG", movePct, VULCAN_LEV);
    const roePct = liq !== null ? liq : Math.max(-100, rawRoe);
    const stakeAmt = (openRow as any).stakeAmt ?? 0;
    // H2/M2 — claim-first: UPDATE WHERE status="open" cham before, path nao change
    // is status new is settle (chong close trung between watcher and cycle).
    const claim = await db.vulcanBook.updateMany({
      where: { id: openRow.id, status: "open" },
      data: { status: "closed", exitPrice: action.price, exitTime: new Date(now), exitKind: action.exitKind, movePct, roePct, stakeAmt },
    });
    if (claim.count === 0) return; // already close o nhip different — not settle lan hai
    const walletBefore = await getWallet().catch(() => 0);
    const after = await settleToWallet(stakeAmt, roePct).catch((e) => { console.error(`[vulcan] SETTLE FAIL ${symbol} id=${openRow.id}: ${e instanceof Error ? e.message : e}`); return 0; });
    // stake/unstake only: do NOT write capitalBefore/After, settled via settleToWallet()
    // settle qua staking.ts
    const pnlAmt = Math.round(stakeAmt * roePct / 100 * 100) / 100;
    const showKind = action.exitKind === 'trail' && roePct < 0 ? 'TRAIL_LOSS' : action.exitKind.toUpperCase();
    console.log(`[vulcan] CLOSE ${open.side} ${symbol} @ ${action.price} (${showKind}) move ${movePct}% ROI ${roePct}% stake ${stakeAmt} wallet ${walletBefore} -> ${after} pnl ${pnlAmt}`);
    // D4 — Telegram CLOSE book A (fire-and-forget — error mang not block settlement)
    void tgSendMessage(
      [
        `CLOSE A - ${open.side} ${symbol}`,
        `Exit ${action.price} - ${showKind} - So A Vulcan`,
        `Move ${movePct}% - ROI ${roePct}% - PnL ${pnlAmt}`,
        `Stake ${stakeAmt} | Wallet ${walletBefore} -> ${after} (lev x${VULCAN_LEV}, stake ${VULCAN_STAKE_PCT}%)`,
      ].join(String.fromCharCode(10)),
      "HTML",
      { dedupeKey: `close:A:${openRow.id}` },
    ).catch(() => {});
    return;
  }

  if (action.kind === "open" && !openRow) {
    // co book A tat → only quan ly exit, not open trade new (toggle chien luoc /auto)
    if (!bookAOn()) return;
    // SINGLE LEDGER: tru stake THAT truoc create - chainHead cu bo
    // H2 — create fail then hoan stake (settleClose voi PnL 0)
    const head = await getWallet().catch(() => 0);
    const S = await stakeFromWallet(VULCAN_STAKE_PCT);
    let created: any;
    try {
      created = await db.vulcanBook.create({
      data: {
        symbol,
        side: action.side,
        entryPrice: action.entry,
        entryTime: new Date(now),
        status: "open",
        stopPrice: action.stopPrice,
        peak: action.side === "LONG" ? kl[kl.length - 1].h : kl[kl.length - 1].l,
        trailArmed: false,
        stakeAmt: S,
      },
      });
    } catch (e) {
      await settleToWallet(S, 0).catch((re) => console.error(`[vulcan] REFUND FAIL ${symbol} S=${S}: ${re instanceof Error ? re.message : re}`));
      throw e;
    }
    console.log(`[vulcan] OPEN ${action.side} ${symbol} @ ${action.entry} stop ${action.stopPrice.toFixed(2)} (ATR×${vulcanLiveParams().atrStopMult}) von ${head} id=${created.id}`);
    const unifiedBalA = await readUnifiedSettled().then((u) => u.balance).catch(() => undefined);
    void tgSendMessage(
      [
      ...buildTradeHeader("📡", "OPEN", { symbol, interval: "15m", side: action.side, book: "A" }),
      `🎯 Entry <b>${fmtPrice(Number(action.entry))}</b>`,
      `🛑 Stop Loss <b>${fmtPrice(Number(action.stopPrice))}</b> · Trailing — Donchian (no fixed TP)`,
      "",
      `⚖️ Leverage ×5 · Stake 10% of Balance`,
      "",
      ...(unifiedBalA != null ? [`💰 Total: <b>${unifiedBalA.toFixed(2)}</b> USDT`] : []),
      ].join("\n"),
      "HTML",
      { dedupeKey: `open:A:${created.id}` },
    ).catch(() => {});
    return;
  }

  // hold — but if trailing vua siet stop then cap nhat DB cho tick after
  if (openRow && isOpenForSymbol && open && decision.state && decision.state.stopPrice !== open.stopPrice) {
    await db.vulcanBook.update({
      where: { id: openRow.id },
      data: { stopPrice: decision.state.stopPrice, peak: decision.state.peak, trailArmed: decision.state.trailArmed },
    });
  }
}

let started = false;

/** Khoi dong nhip book A — goi MOT lan luc boot (engine.ts). VULCAN_A=0 to tat. */
export function startVulcanEngine(symbols: string[] = []): void {
  if (!symbols.length) { console.warn('[vulcan] Universe empty — STANDBY, no hardcoded pair fallback'); return; }
  const VULCAN_SYMBOLS = symbols;
  if (started || process.env.VULCAN_A === "0") return;
  started = true;
  const lastCandleT = new Map<string, number>();
  const tickAll = async (): Promise<void> => {
    for (const sym of VULCAN_SYMBOLS) {
      try {
        await vulcanSymbolTick(sym, lastCandleT);
      } catch (e) {
        console.error(`[vulcan] ${sym}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  // boot: after 40s chay mot luot (nhan lai vi the do after restart), roi bam moc 15m
  const boot = setTimeout(() => {
    void tickAll();
    const arm = (): void => {
      const now = Date.now();
      const next = Math.ceil(now / 900_000) * 900_000 + 15_000;
      const t = setTimeout(() => {
        void tickAll().then(arm);
      }, next - now);
      t.unref?.();
    };
    arm();
  }, 40_000);
  boot.unref?.();
  console.warn(`[vulcan] engine A starting — ${symbols.length} symbol (from Universe rank) 15m, lev ${VULCAN_LEV}, stake ${VULCAN_STAKE_PCT}%, book VulcanBook`);
}
