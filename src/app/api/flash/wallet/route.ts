// ─── /api/flash/wallet — ví FLASH riêng (scope "flash" của unified ledger) ───
// GET  : snapshot flash wallet (settled/locked/available) + order stats methodId
//        flash* đã đóng (closed / wins / winRate / netPnlPct).
// POST : TÁCH flash wallet khỏi dry-run chính — CHẠY 1 LẦN ngay sau deploy, idempotent:
//          • tạo row DryRunState "flash" (anchor 1000, note flash-start)
//          • tạo "flash-settled" = 1000 + Σ delta lệnh flash* đã đóng − stake đang mở
//          • rebase "wallet-settled" (main) −flashDelta → phần delta lệnh flash
//            chuyển đúng chủ: main_mới + flash = main_cũ + 1000 (vốn flash mới).
//        Gọi POST TRƯỚC khi mở lệnh flash* đầu tiên để chuỗi vốn sạch.
import { NextResponse } from "next/server";
import { getWalletSnapshot, readUnifiedSettled, splitFlashLedger } from "@/lib/unified-balance";

export const dynamic = "force-dynamic";

export async function GET() {
  const wallet = await getWalletSnapshot("flash").catch(() => null);
  const stats = await readUnifiedSettled("flash").catch(() => null);
  return NextResponse.json({
    ok: Boolean(wallet),
    wallet,
    stats: stats
      ? { closed: stats.closed, wins: stats.wins, winRate: stats.winRate, netPnlPct: stats.netPnlPct }
      : null,
  });
}

export async function POST() {
  try {
    return NextResponse.json(await splitFlashLedger());
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "split failed" },
      { status: 500 },
    );
  }
}
