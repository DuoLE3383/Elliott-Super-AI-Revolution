/**
 * D - LIQUID - Wyckoff Distribution SHORT, runs in parallel with A/B/C.
 * Mirror of Wyckoff C (LONG accumulation) but reversed:
 *   C: Spring/SOS -> LONG | D: Upthrust/Breakdown -> SHORT
 * Only SHORT when RISK_OFF + valid range + Upthrust/Breakdown.
 * Opposite of LONG in C = STAY OUT, not SHORT - D is the SHORT side.
 */
import { detectUpthrust, detectDistribution } from "./wyckoff-engine";
import { identifyTradingRange } from "./wyckoff-gate";
import { fetchKlinesDirect } from "./klines-direct";
import { breadthPct, breadthPctForTf } from "./wyckoff-gate";
import { db } from "./db";
import { tgSendMessage } from "./telegram-store";
import { fmtPrice } from "./i18n";
import { buildTradeHeader } from "./tg-msgs";
import { readUnifiedSettled } from "./unified-balance";
import { stake as stakeFromWallet, settle as settleToWallet } from "./staking";
import { HARD_MAX_STAKE_PCT } from "./hard-limits";
import { liquidationClampPnl } from "./liquidation";
import { bookDOn } from "./books-flags";

// Pair fetch tu pair scan / Universe — KHONG hardcode, KHONG fallback.
// startLiquidEngine(symbols: string[]) nhan symbols tu scheduler, scan fail -> STANDBY.
export function liquidSymbolsFromUniverse(universe: string[]): string[] {
  return [...universe];
}
export const LIQUID_LEV = 3;
export const LIQUID_STAKE_PCT = Math.min(10, HARD_MAX_STAKE_PCT); // HARD-LIMITS: <= 3%

export type LiquidDecision =
  | { action: "SHORT"; reason: string; stopPct: number; tp1Pct: number }
  | { action: "WAIT"; reason: string };

export function decideLiquidShort(
  d: any[],
  breadth: number | null,
  breadthMin: number,
  interval = "1d",
  breadthTf: number | null = null,
  btcUp = false
): LiquidDecision {
  if (breadth === null)
    return { action: "WAIT", reason: "breadth null - no SHORT when khong do duoc thi truong" };
  if (breadth >= breadthMin)
    return { action: "WAIT", reason: `RISK_ON (breadth ${breadth}%) - no SHORT while market recovers` };
  // FIX sang increase: breadth 1d 20% but breadth 1h already >=60 → thi truong in progress hoi intraday → block SHORT above 1h/4h
  if (interval !== "1d" && breadthTf !== null && breadthTf >= breadthMin)
    return { action: "WAIT", reason: `intraday RISK_ON (breadth ${interval} ${breadthTf}%) - no SHORT while ${interval} recovers` };
  // FIX sang increase: BTC 1h in progress increase → block SHORT 1h/4h (SHORT nguoc song)
  if (interval !== "1d" && btcUp)
    return { action: "WAIT", reason: "BTC 1h uptrend (close > MA20) - no SHORT against rising market" };
  // FIX: gia in progress above MA20 of chinh khung that = uptrend khung that → not SHORT
  if (d && d.length >= 20) {
    const closes = d.map((k: any) => Number(k?.close ?? k?.c ?? 0)).filter((x) => Number.isFinite(x) && x > 0);
    if (closes.length >= 20) {
      const ma20 = closes.slice(-20).reduce((s, x) => s + x, 0) / 20;
      const lastC = closes[closes.length - 1];
      if (ma20 > 0 && lastC > ma20)
        return { action: "WAIT", reason: `price ${lastC} > MA20 ${ma20.toFixed(2)} on ${interval} - uptrend, no SHORT` };
    }
  }
  const tfScale = { "1h": { rangeMin: 1.5, rangeMax: 20, driftMax: 10 }, "4h": { rangeMin: 2.5, rangeMax: 20, driftMax: 15 }, "1d": { rangeMin: 3.0, rangeMax: 60, driftMax: 25 } } as Record<string, { rangeMin: number; rangeMax: number; driftMax: number }>;
  const scale = tfScale[interval] ?? tfScale["1d"];
  const range = identifyTradingRange(d, 90, 3, 1, { minW: scale.rangeMin, maxW: scale.rangeMax, driftMax: scale.driftMax });
  if (!range)
    return { action: "WAIT", reason: `no valid trading range (width ${scale.rangeMin}-${scale.rangeMax ?? 60}%, drift <=${scale.driftMax}%, test >=1 each side)` };
  const up = detectUpthrust(d);
  const dist = detectDistribution(d);
  if (!up && !dist)
    return { action: "WAIT", reason: "no Upthrust / Distribution - waiting for distribution confirmation" };
  // CHAT DIST: dist 1 minh (bias + vol kho) chua du - phai dong DUOI resistance moi la breakdown that
  if (!up && dist) {
    const lastC = Number((d[d.length-1] as any)?.close ?? (d[d.length-1] as any)?.c ?? 0);
    const res = (range as any)?.resistance ?? 0;
    if (!res || lastC >= res) return { action: "WAIT", reason: `Distribution chua breakdown - close ${lastC} van >= resistance ${res}` };
  }
  const last: any = d[d.length - 1];
  const entry = Number(last?.close ?? last?.c ?? last?.closePrice ?? 0);
  if (!entry || entry <= 0) return { action: "WAIT", reason: "invalid entry price" };
  const atrPrice = (range.atrPct / 100) * entry;
  const stopPrice = range.resistance + 0.5 * atrPrice;
  let stopPct = ((stopPrice - entry) / entry) * 100;
  if (!Number.isFinite(stopPct)) stopPct = 2.0;
  stopPct = Math.min(Math.max(stopPct, 0.5), 10);
  const tp1Pct = stopPct * 1.4;
  return {
    action: "SHORT",
    reason: up ? `Upthrust: ${up.reason}` : `Distribution: ${dist!.reason}`,
    stopPct,
    tp1Pct,
  };
}




// ─── Scheduler entry — mirror C, but SHORT ───
let _liquidTimer: any = null;
let _liquidStatus = { state: "STANDBY", reason: "not scanned yet", lastScan: "" };
let _lastDOpenAt = 0; // cooldown D: 15 phut / 1 lenh
export function gateLiquidForLong(d: any[], breadth: number | null, interval = "1d", breadthTf: number | null = null, btcUp = false): { pass: boolean; reason: string } {
  const dec = decideLiquidShort(d, breadth, 60, interval, breadthTf, btcUp);
  if (dec.action === "SHORT") return { pass: false, reason: `D Liquid: ${dec.reason} - block LONG` };
  return { pass: true, reason: `D Liquid: ${dec.reason} - pass LONG` };
}

export function liquidEngineStatus() { return { ..._liquidStatus }; }
export async function startLiquidEngine(symbols: string[]) {
  console.log(`[liquid] engine D starting — ${symbols.length} symbol (from Universe rank) 1d, lev 3, stake ${LIQUID_STAKE_PCT}%, SHORT distribution`);
  if (_liquidTimer) return;
  const scanOnce = async () => {
    const list = liquidSymbolsFromUniverse(symbols);
    if (list.length === 0) {
      _liquidStatus = { state: "STANDBY", reason: "Empty Universe - waiting for pair scan", lastScan: new Date().toISOString() };
      return;
    }
    // Close open D orders neu cham TP/SL — neu khong, lenh se treo open mai
    try {
      const opens = await db.liquidBook.findMany({ where: { status: "open" } });
      for (const o of opens) {
        const kd: any[] = await fetchKlinesDirect(o.symbol, "1h", 2);
        const last: any = kd[kd.length - 1];
        const mark = Number(last?.close ?? last?.c ?? last?.closePrice ?? 0);
        if (!mark || !o.entryPrice) continue;
        const movePct = ((mark - o.entryPrice) / o.entryPrice) * 100; // SHORT: move am = loi
        let exitKind: string | null = null;
        if (mark <= o.tpPrice) exitKind = "tp";
        else if (mark >= o.stopPrice) exitKind = "sl";
        // TRAILING D: theo doi day thap nhat (peak), hoi len 2% tu day + dang lai -> chot
        else {
          const peakLow = (o as any).peak && (o as any).peak > 0 ? (o as any).peak : mark;
          const newPeak = Math.min(peakLow, mark);
          if (newPeak !== peakLow) { try { await db.liquidBook.update({ where: { id: o.id }, data: { peak: newPeak } }); } catch {} }
          const profitPct = -movePct * 3;
          if (profitPct > 2 && mark >= newPeak * 1.02) exitKind = "trail";
          // TIME-EXIT: qua 72h khong TP/SL -> dong, khong treo mai
          else if (Date.now() - new Date(o.entryTime).getTime() > 72 * 3600 * 1000) exitKind = "time";
        }
        if (exitKind) {
          // L4 fix — clamp -100% thanh ly: movePct is RAW (SHORT: gia increase = lo),
          // movePct danh dau chieu = -movePct; thanh ly when -movePct <= -100/3.
          const rawPnl = -movePct * 3 - (0.05 * 3 * 2) // feeRoi(3) = 0.05*lev*2, giong B/C
          const liq = liquidationClampPnl("SHORT", -movePct, 3);
          const pnlPct = liq !== null ? liq : Math.max(-100, rawPnl);
          const marginD = Number((o as any).stakeAmt ?? 0);
          // H2/M2 — claim-first: UPDATE WHERE status="open" cham before when settle
          const claim = await db.liquidBook.updateMany({ where: { id: o.id, status: "open" }, data: { status: "closed", exitPrice: mark, exitTime: new Date(), exitKind, exitReason: exitKind === "tp" ? "TP RR 1.4" : exitKind === "trail" ? "Trailing 2% tu day" : exitKind === "time" ? "Time-exit 72h" : "SL", movePct, pnlPct, stakeAmt: marginD } });
          if (claim.count === 0) continue; // already close o nhip different — not settle lan hai
          const capAfterD = await settleToWallet(marginD, pnlPct).catch((e) => { console.error(`[liquid] SETTLE FAIL ${o.symbol} id=${o.id}: ${e instanceof Error ? e.message : e}`); return 0; });
          console.log(`[liquid] CLOSE ${exitKind.toUpperCase()} ${o.symbol} @ ${mark} · pnl ${pnlPct.toFixed(2)}%`);
          // D4 — Telegram CLOSE book D (fire-and-forget) — book D already has chuoi von +
          // phi round-trip, should message du 4 dong nhu A/C
          void tgSendMessage(
            [
              `CLOSE D - ${o.symbol} SHORT`,
              `Exit ${mark} - ${exitKind.toUpperCase()} - So D Liquid`,
              `Move ${movePct.toFixed(2)}% - ROI ${pnlPct.toFixed(2)}%`,
              `Von S=${marginD.toFixed(2)} -> B=${capAfterD.toFixed(2)} (lev x3, stake ${LIQUID_STAKE_PCT}%)`,
            ].join(String.fromCharCode(10)),
            "HTML",
            { dedupeKey: `close:D:${o.id}` },
          ).catch(() => {});
        }
      }
    } catch {}
    if (!bookDOn()) {
      _liquidStatus = { state: "STANDBY", reason: "book D OFF - chi quan ly exit lenh mo", lastScan: new Date().toISOString() };
      return;
    }
    let breadth: number | null = null;
    try { const b: any = await (breadthPct as any)(list); breadth = b?.pct ?? null; } catch { breadth = null; }
    // Breadth intraday + BTC trend — compute 1 lan/scan, dung cho ca 3 khung
    const breadth1h = (await breadthPctForTf(list, "1h").catch(() => null))?.pct ?? null;
    const breadth4h = (await breadthPctForTf(list, "4h").catch(() => null))?.pct ?? null;
    let btcUp = false;
    try {
      const btc = await fetchKlinesDirect("BTCUSDT", "1h", 25);
      const closedBtc = btc.filter((k: any) => k.t + 3_600_000 <= Date.now());
      if (closedBtc.length >= 20) {
        const bc = closedBtc.map((k: any) => Number(k?.close ?? k?.c ?? 0));
        const ma20 = bc.slice(-20).reduce((s: number, x: number) => s + x, 0) / 20;
        btcUp = bc[bc.length - 1] > ma20;
      }
    } catch {}
    let lastReason = "scanning";
    let openedThisScan = 0; // toi da 1 lenh D / scan
    const reasonCount: Record<string, number> = {};
    for (const tf of ["1h", "4h", "1d"]) for (const sym of list) {
      try {
        const d = await fetchKlinesDirect(sym, tf, 250); // D quet after: detector can 201/220 nen
        if (!d || d.length < 220) continue; // du nen cho ca 2 detector
        const tfBreadth = tf === "1h" ? breadth1h : tf === "4h" ? breadth4h : null;
        const dec = decideLiquidShort(d, breadth, 60, tf, tfBreadth, btcUp);
        lastReason = `${sym}: ${dec.reason}`;
        const key = dec.reason.split(" — ")[0].slice(0, 40);
        reasonCount[key] = (reasonCount[key] ?? 0) + 1;
        if (dec.action === "SHORT" && openedThisScan >= 1) { console.log(`[liquid] SKIP ${sym} - da mo 1 lenh D in scan nay`); }
        else if (dec.action === "SHORT" && Date.now() - _lastDOpenAt < 15 * 60 * 1000) { console.log(`[liquid] SKIP ${sym} - D cooldown 15p`); }
        else if (dec.action === "SHORT") {
          const last: any = d[d.length - 1];
          const entry = Number(last?.close ?? last?.c ?? last?.closePrice ?? 0);
          if (entry > 0) {
            const existing = await db.liquidBook.findFirst({ where: { symbol: sym, status: "open" } });
            if (!existing) {
              const stopPrice = entry * (1 + dec.stopPct / 100);
              const tpPrice = entry * (1 - (dec.stopPct * 1.4) / 100);
              const { getWallet } = await import("./staking"); const equityD = await getWallet(); const S = await stakeFromWallet(LIQUID_STAKE_PCT); _lastDOpenAt = Date.now(); openedThisScan++;
              // H2 — create fail then hoan stake D
              try {
                await db.liquidBook.create({ data: { symbol: sym, side: "SHORT", stakeAmt: S, trigger: ("[" + tf + "] " + dec.reason).slice(0, 80), score: 0, breadth, entryPrice: entry, status: "open", stopPrice, tpPrice } });
              } catch (e) {
                await settleToWallet(S, 0).catch((re) => console.error(`[liquid] REFUND FAIL ${sym} S=${S}: ${re instanceof Error ? re.message : re}`));
                throw e;
              }
              console.log(`[liquid] OPEN SHORT ${sym} [${tf}] @ ${entry} · SL ${stopPrice.toFixed(2)} · TP ${tpPrice.toFixed(2)} · ${dec.reason}`);
    const unifiedBalD = await readUnifiedSettled().then((u) => u.balance).catch(() => undefined);
    void tgSendMessage(
      [
      ...buildTradeHeader("📡", "OPEN", { symbol: sym, interval: tf, side: "SHORT", book: "D" }),
      `🎯 Entry <b>${fmtPrice(Number(entry))}</b>`,
      `🛑 Stop Loss <b>${fmtPrice(Number(stopPrice))}</b> (+${dec.stopPct.toFixed(2)}% price)`,
      `🏁 Take Profit <b>${fmtPrice(Number(tpPrice))}</b> (−${(dec.stopPct * 1.4).toFixed(2)}% price)`,
      "",
      `⚖️ Leverage ×3 · Stake 10% of Balance`,
      "",
      ...(unifiedBalD != null ? [`💰 Total: <b>${unifiedBalD.toFixed(2)}</b> USDT`] : []),
      ].join("\n"),
      "HTML",
      { dedupeKey: `open:D:${sym}:${tf}:${entry}` },
    ).catch(() => {});
            } else {
              console.log(`[liquid] SKIP ${sym} - already has open order`);
            }
          }
          if (openedThisScan >= 1) break;
        }
      } catch { continue; }
    }
    _liquidStatus = { state: "SCANNING", reason: lastReason, lastScan: new Date().toISOString() };
    // Log gon: only tong + 3 nhom chinh, not spam full reasons (30+ dong price > MA20)
    const intradayBlocked = (reasonCount["intraday RISK_ON (breadth 1h 95%) - no S"] ?? 0) + (reasonCount["intraday RISK_ON (breadth 4h 85%) - no S"] ?? 0);
    const topReasons = Object.entries(reasonCount).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}:${v}`).join(" | ");
    console.log(`[liquid] scan done · breadth 1d ${breadth ?? "?"}% / 1h ${breadth1h ?? "?"}% / 4h ${breadth4h ?? "?"}% · intraday-blocked ${intradayBlocked} · top: ${topReasons}`);
  };
  await scanOnce().catch((e) => { console.log(`[liquid] scan error: ${String((e as any)?.message ?? e)}`); _liquidStatus = { state: "STANDBY", reason: "scan error - retry in 15m", lastScan: new Date().toISOString() }; });
  // Scan 15m bam moc klines (900_000ms) nhu Vulcan — 1h/4h only change when klines close, quet each phut is thua 15 lan
  const arm = (): void => {
    const now = Date.now();
    const next = Math.ceil(now / 900_000) * 900_000 + 15_000;
    _liquidTimer = setTimeout(() => { scanOnce().catch(() => {}); arm(); }, next - now);
    (_liquidTimer as any)?.unref?.();
  };
  arm();
}