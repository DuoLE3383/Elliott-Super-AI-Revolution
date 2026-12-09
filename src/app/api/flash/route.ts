export const runtime = "nodejs";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { flashBoot, flashState, setFlashState } from "@/lib/flashEngine";

export async function GET() {
  const st = flashState();
  const open = await db.autoTrade.findMany({ where: { methodId: "flash", status: "open" } });
  const recent = await db.autoTrade.findMany({ where: { methodId: "flash", status: "closed" }, orderBy: { exitTime: "desc" }, take: 20 });
  const hist = await db.autoTrade.findMany({ where: { methodId: "flash", status: "closed" }, orderBy: { exitTime: "desc" }, take: 200 });
  const exp = recent.length ? recent.reduce((s, t) => s + (t.pnlPct ?? 0), 0) / recent.length : null;
  return NextResponse.json({ ...st, openFull: open, recentClosedRows: hist, open: open.length, openRows: open.map((t) => ({ symbol: t.symbol, interval: t.interval, side: t.side, pnlMove: t.exitPrice })), recentClosed: recent.length, recent20Expectancy: exp });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as any;
  const st = setFlashState(!!b.on);
  flashBoot();
  return NextResponse.json({ ok: true, ...st });
}
