export const runtime = "nodejs";
// ─── /api/autotrade — dry-run auto-trading position book ─────────────────────
// GET   → { trades, open, capital, stats } — capital = last closed capitalAfter,
//         falling back to the open position's entry capital (never null while a
//         position exists — the digest used to render "? USDT")
// GET ?part=open → { open, capital } NHE cho dai "trade in progress open" dau trang
//         (only 1 hang DB — not keo 200 trade lich su lan bang combo)
// POST  { action: "open", symbol, interval, side, entryPrice, slPct, tpPct,
//         leverage, stakePct, prob, acc, auc, score, capitalBefore }
//         → opens ONE position; rejected while another is open
// PATCH { action: "close", id, exitPrice, exitKind } → settles ROI + capital
// PATCH { action: "reset" }                          → wipe the whole book
// PATCH { action: "reset_capital", capital?, note? }  → LENH CAPITAL RESET (0.2.86):
//         xoa sach book trade + write von new enter vi DryRunState (mot dong id
//         "wallet"). capital thieu → giu von vi current has (lan reset before) or
//         1000. readAutoState roi ve vi when book trong → UI thay tien NGAY, and
//         capitalBefore of trade ke tiep bat dau correct tu con so that.
// PATCH { action: "audit", repair?: bool }           → RA SO DRY-RUN (0.2.87):
//         compute lai ROI moi trade closed theo cong thuc current hanh (phi round-trip
//         + thanh ly −100), thong ke LONG/SHORT tach biet before/after chuan hoa.
//         repair=true → write ROI correct + CHAY LAI CHUOI VON toan book.
// DELETE ?id                                    → remove one row (housekeeping)

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db"
import { getBalance, getWallet, stake as stakeFromWallet, settle as settleToWallet } from "@/lib/staking";
import { isFlashMethod } from "@/lib/unified-balance";
import { fetchBoard24h } from "@/lib/klines-direct";
import { isCorruptDbError, corruptDbHint } from "@/lib/db-hardening";
import { readAutoState, readOpenPosition, readWallet, serialize } from "@/lib/autostate";
import { feeRoi } from "@/lib/autotrade";
import { combineClosePnl } from "@/lib/trade-mgmt";
import { autopsyClosedTrade } from "@/lib/autopsy";
import { auditBook, repairBook, auditEntryClose } from "@/lib/audit-book";
import { closeTradeDirect, engineSnapshot } from "@/lib/engine";
import { venueOpen, resolveVenue } from "@/lib/venue-live";
import { clampLev, clampStake, pval, SL_ROI_MAX } from "@/lib/params";
import { hardSlRoiCap } from "@/lib/hard-limits";
import { tgSendMessage } from "@/lib/telegram-store";
import { getMarkPrice } from "@/lib/mark-price";
import { msgOpen } from "@/lib/tg-msgs";
import { readUnifiedSettled, resetSettledWallet } from "@/lib/unified-balance";

export const dynamic = "force-dynamic";

const num = (v: unknown, lo: number, hi: number, fb: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fb;
  return Math.min(hi, Math.max(lo, n));
};

// 0.2.92 — DB hong (SQLITE_CORRUPT) not con 500 tran: tra 503 + hint day du,
// UI current luon huong dan .recover thay because "failed" vo nghia.
const corruptDbResponse = () =>
  NextResponse.json(
    { ok: false, error: "db_corrupt", message: corruptDbHint() },
    { status: 503 },
  );

export async function GET(req: NextRequest) {
  // ?part=open — dai vi the in progress open poll each 5s; only 1 hang, re cho dien thoai
  if (req.nextUrl.searchParams.get("part") === "open") {
    return NextResponse.json(await readOpenPosition());
  }
  return NextResponse.json(await readAutoState());
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if (body.action !== "open") {
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }
  const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase().slice(0, 20) : "";
  const interval = typeof body.interval === "string" ? body.interval.slice(0, 8) : "";
  const side = body.side === "SHORT" ? "SHORT" : "LONG";
  // MARK: entry must is mark that luc khop, not fetch entryPrice bia tu body/scan.
  // Body entryPrice only is fallback if board hut.
  let entryPrice = await getMarkPrice(symbol);
  if (entryPrice <= 0) {
    entryPrice = num(body.entryPrice, 0, Infinity, 0);
  }
  if (!symbol || !interval || entryPrice <= 0) {
    return NextResponse.json({ error: "symbol, interval, entryPrice required" }, { status: 400 });
  }

  // BRAKE-MAIN — result-feedback brake, main book only (flash excluded).
  // BRAKE_MODE=shadow (default) is log-only; enforce returns 429 when PAUSED.
  {
    const { brakeGate } = await import("@/lib/brake");
    const bk = await brakeGate(typeof body.methodId === "string" ? body.methodId : null);
    if (!bk.allow) return NextResponse.json({ error: "brake_paused", state: bk.state, why: bk.why }, { status: 429 });
    if (bk.state !== "NORMAL") console.log("[brake] " + bk.mode + " " + bk.state + " " + symbol + " " + interval + " stakeMul " + bk.stakeMul + " (" + bk.why + ")");
  }

  // TACH FLASH - a flash position on the same pair must not block a manual open
  const existing = await db.autoTrade.findFirst({ where: { status: { in: ["open", "pending"] }, symbol, interval, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } });
  if (existing) {
    return NextResponse.json({ error: "position_open", open: serialize(existing) }, { status: 409 });
  }

  // SINGLE LEDGER: capital = staking getWallet() - already subtracted open-order stake, already added settled PnL
  const scope = isFlashMethod(typeof body.methodId === "string" ? body.methodId : null) ? "flash" : "main";
  const equityNow = await getWallet(scope);
  // L1 — validate stake tai MOT diem: moi nguong stake di qua clampStake
  // (envelope RISK_MAX_STAKE) thay because ba bo luat lech nhau.
  const stakePctNow = clampStake(num(body.stakePct, 1, 100, 10));
  // HARD-LIMITS — force/manual opens obey the same ceilings as the engine:
  // leverage <= HARD_MAX_LEV (via clampLev), SL clamped so ROI-at-SL stays
  // within the SL ROI cap and liquidation stays >= 2x beyond the SL.
  const levNow = clampLev(num(body.leverage, 1, 125, 5));
  const slMaxNow = Math.min(hardSlRoiCap(pval("SL_ROI_MAX", SL_ROI_MAX)) / levNow, 100 / levNow / 2);
  const slPctNow = Math.min(slMaxNow, num(body.slPct, 0.1, 90, 2));
  // H2 — stake TRUOC create but has HOAN: create fail (SQLite busy, rang buoc)
  // then hoan stake ngay, tien ao not boc hoi cach im lang.
  const stakeAmtNow = await stakeFromWallet(stakePctNow, scope); // mo tru stake ngay (scope flash* -> flash wallet)
  let row: Awaited<ReturnType<typeof db.autoTrade.create>>;
  try {
    row = await db.autoTrade.create({
    data: {
      status: "open", // MARK IMMEDIATE: entryPrice gui up already is mark, SL/TP suy exit tu entry this
      symbol,
      interval,
      side,
      entryPrice,
      slPct: slPctNow,
      tpPct: num(body.tpPct, 0.1, 90, 3),
      leverage: levNow,
      // P5 — fallback stakePct 10% (not 1%): body thieu stakePct (caller old)
      // before here roi ve 1% khien margin gan bang 0, chuoi von gan nhu dung yen.
      // 10% khop AUTO_DEFAULTS.riskPct=3 → hieu dung 10% and cac lua chon panel.
      stakePct: stakePctNow,
      prob: num(body.prob, 0, 1, 0.5),
      acc: num(body.acc, 0, 100, 0),
      auc: num(body.auc, 0, 1, 0.5),
      score: num(body.score, -1000, 1000, 0),
      stakeAmt: stakeAmtNow,
      methodId: typeof body.methodId === "string" && body.methodId ? body.methodId.slice(0, 64) : null,
    },
    });
  } catch (e) {
    // H2 — hoan stake already tru when create fail (settleClose voi PnL 0 = hoan nguyen settleOpen)
    await settleToWallet(stakeAmtNow, 0, scope).catch((re) =>
      console.error(`[autotrade] REFUND FAIL after create error for ${symbol}: ${re instanceof Error ? re.message : re}`),
    );
    throw e;
  }
  const trade = serialize(row);
  // MARK IMMEDIATE: POST open creates OPEN ngay tai mark.
  // Previously this route created the row and returned 201 without any Telegram call,
  // so force-open positions were silent even though the Telegram test send works.
  // Telegram failure must not fail the open: log it and still return 201.
  try {
    const tg = await tgSendMessage(msgOpen(trade, equityNow, undefined, await getBalance(scope)), "HTML", { dedupeKey: `open:${row.id}` });
    if (!tg.ok) console.error(`[autotrade] Telegram OPEN failed for ${row.symbol}: ${tg.detail ?? "unknown"}`);
  } catch (e) {
    console.error(`[autotrade] Telegram OPEN error for ${row.symbol}: ${e instanceof Error ? e.message : "unknown"}`);
  }
  // FORCE-LIVE - mirror a panel force-open to the venue when LIVE is on.
  // The engine mirrors cycleTick/tryFlip opens only; this route path bypassed
  // the mirror, so LIVE mode silently traded dry-run on force entries.
  try {
    const snap = engineSnapshot();
    console.log(`[autotrade] FORCE-LIVE check: live.on=${snap.live?.on} venue=${snap.live?.venue} flash=${isFlashMethod(row.methodId)}`);
    if (snap.live?.on && !isFlashMethod(row.methodId)) {
      const venue = resolveVenue(snap.live.venue) ?? "binance";
      console.log(`[autotrade] FORCE-LIVE firing mirror ${row.symbol} ${row.side} via ${venue}`);
      void venueOpen(venue, row.symbol, row.side === "SHORT" ? "SHORT" : "LONG", row.id, row.leverage ?? 1, row.stakePct ?? 100, `force mirror ${new Date().toISOString()}`).then((r) => {
        if (!r.ok) console.log(`[autotrade] live mirror OPEN (force) was not executed - ${r.note}`);
      }).catch((e) => console.error(`[autotrade] force mirror rejected: ${e instanceof Error ? e.message : String(e)}`));
    }
  } catch (e) { console.error(`[autotrade] FORCE-LIVE block error: ${e instanceof Error ? e.message : String(e)}`); }
  return NextResponse.json({ trade }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  if (body.action === "reset") {
    try {
      // 0.2.93 → H5 fix — wipe/factory xoa DU 4 book (B AutoTrade, A VulcanBook,
      // C WyckoffBook, D LiquidBook): before here only xoa A+B, trade C/D in progress open
      // giu nguyen stakeAmt → Locked lech, vi phong to ao after reset.
      await db.$transaction([db.autoTrade.deleteMany({}), db.vulcanBook.deleteMany({}), db.wyckoffBook.deleteMany({}), db.liquidBook.deleteMany({})]);
    } catch (e) {
      if (isCorruptDbError(e)) return corruptDbResponse();
      throw e;
    }
    return NextResponse.json({ ok: true });
  }

  // ─── CAPITAL RESET DRY-RUN (0.2.86) — trade nguoi dung yeu cau rieng ───
  // Xoa sach book + dat lai von ve con so mong muon (mac dinh giu von vi/lan
  // before or 1000). Capital live in bang DryRunState should after reset UI current
  // ngay, pm2 restart not mat, and trade ke open voi capitalBefore correct.
  if (body.action === "reset_capital") {
    const wallet = await readWallet();
    const cap =
      body.capital == null
        ? wallet.capital ?? 1000
        : num(body.capital, 1, 10_000_000, wallet.capital ?? 1000);
    const resetAt = new Date();
    const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 60) : "api";
    try {
      // 0.2.93 — wipe/factory xoa CA hai book (B: AutoTrade, A: VulcanBook) —
      // nut "Wipe & reset" nghia is ve lai trang tu dau cho toan bo arena
      await db.$transaction([
        db.autoTrade.deleteMany(),
        db.vulcanBook.deleteMany(),
        db.wyckoffBook.deleteMany(),
        db.liquidBook.deleteMany(),
        db.dryRunState.upsert({ where: { id: "wallet" }, create: { id: "wallet", capital: cap, resetAt, note }, update: { capital: cap, resetAt, note } }),
      ]);
      await resetSettledWallet(cap);
    } catch (e) {
      if (isCorruptDbError(e)) return corruptDbResponse();
      throw e;
    }
    console.log(`[autotrade] reset_capital — ledger cleared, capital reset to ${cap} USDT (${note})`);
    const oldCap = wallet.capital ?? 1000;
    try {
      await tgSendMessage(`🔄 <b>CAPITAL RESET</b>\n💰 ${oldCap.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} → <b>${cap.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b> USDT · Arena B restarts from 0\n📝 ${note}`, "HTML");
    } catch { /* telegram loi — reset von van giu nguyen, khong block response */ }
    return NextResponse.json({ ok: true, capital: cap, resetAt: resetAt.toISOString() });
  }

  // ─── RA SO DRY-RUN (0.2.87) — compute lai ROI moi closed trade theo cong thuc
  // current hanh + thong ke LONG/SHORT tach biet. repair=false (mac dinh): only
  // BAO (dry audit). repair=true: write ROI correct + CHAY LAI CHUOI VON toan book —
  // sua mot dong that not tai lap chuoi von is equity still wrong.
  if (body.action === "audit") {
    const allRows = await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } });
    // TACH FLASH - audit/repair chi cham so chinh; flash co so rieng, khong sui.
    const rows = allRows.filter((r: any) => !isFlashMethod(r.methodId));
    const flashSkipped = allRows.length - rows.length;
    const report = auditBook(rows);
    if (body.repair === true) {
      // 0.3.55 — repair re-anchor theo von-luc-open, moc neo = base vi that
      const wallet = await readWallet();
      const plan = repairBook(rows as any, wallet.capital != null && wallet.capital > 0 ? wallet.capital : undefined);
      for (const u of plan.updates) {
        await db.autoTrade.update({
          where: { id: u.id },
          data: {
            ...(u.pnlPct !== undefined ? { pnlPct: u.pnlPct } : {}),


            ...(u.stakePct !== undefined ? { stakePct: u.stakePct } : {}),
          },
        });
      }
      const after = (await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } })).filter((r: any) => !isFlashMethod(r.methodId));
      const reportAfter = auditBook(after);
      console.log(
        `[autotrade] audit+repair — fixed ${plan.pnlFixed} ROI values, restored ${plan.capitalRefixed} capital baselines; ${reportAfter.issues.length} discrepancies remain (rows missing entry/exit can be skipped)`,
      );
      return NextResponse.json({
        ok: true,
        repaired: true,
        pnlFixed: plan.pnlFixed,
        capitalRefixed: plan.capitalRefixed,
        finalCapital: plan.finalCapital,
        opensSkipped: plan.opensSkipped,
        report: reportAfter,
        reportBefore: report,
      });
    }
    return NextResponse.json({ ok: true, repaired: false, flashSkipped, report });
  }

  
  // Entry close audit 0.4.2. Read only. Compares entryPrice against closed candle close at entryTime.
  // Returns close vs ticker label and flags diff over 0.5 pct. No history rewrite.
  if (body.action === "audit-entry-close") {
    const rows = await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } });
    const report = await auditEntryClose(rows as any);
    return NextResponse.json({ ok: true, report });
  }

if (body.action !== "close") {
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const row = await db.autoTrade.findUnique({ where: { id } });
  if (!row || row.status !== "open") {
    return NextResponse.json({ error: "open position not found" }, { status: 404 });
  }

  const exitPrice = num(body.exitPrice, 0, Infinity, 0);
  if (exitPrice <= 0) return NextResponse.json({ error: "exitPrice required" }, { status: 400 });
  const exitKind =
    body.exitKind === "tp" ? "tp" as const : body.exitKind === "sl" ? "sl" as const : body.exitKind === "flip" ? "flip" as const : body.exitKind === "trail" ? "trail" as const : "manual" as const;

  // H2/M2 — mot settlement, MOT cua enter: PATCH close goi thang closeTradeDirect
  // of engine (claim-first + clamp thanh ly C1 + settle). Previous here khoi this
  // nhan ban logic close of engine (ke ca bug C1) and settle/update theo thu tu
  // rieng — hai duong has the close trung mot trade.
  const rawId = String(id ?? "");
  const cleanId = rawId.startsWith("B-") ? rawId.slice(2) : rawId.startsWith("A-") || rawId.startsWith("C-") || rawId.startsWith("D-") ? rawId : rawId;
  const closed = await closeTradeDirect(cleanId, exitPrice, exitKind);
  if (!closed) return NextResponse.json({ error: "already closed" }, { status: 409 });
  void autopsyClosedTrade({ ...closed, status: "closed" } as any);
  return NextResponse.json({ trade: closed });
}

export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  // M8 — xoa trade DANG MO must hoan stake before: tien already is tru luc open,
  // xoa not hoan then stake mat vinh vien khoi vi single-ledger.
  try {
    const row = await db.autoTrade.findUnique({ where: { id } }).catch(() => null);
    if (row && row.status === "open") {
      const stakeAmt = Number((row as any).stakeAmt ?? 0);
      if (stakeAmt > 0) {
        await settleToWallet(stakeAmt, 0, isFlashMethod(row.methodId) ? "flash" : "main").catch((e) =>
          console.error(`[autotrade] DELETE refund failed for ${id} (stake ${stakeAmt}): ${e instanceof Error ? e.message : e}`),
        );
      }
    }
    await db.autoTrade.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
}
