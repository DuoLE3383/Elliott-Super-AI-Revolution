#!/usr/bin/env python3
# patch_deskorder.py - /api/desk/order: nut order tren /desk vao ENGINE THAT
# (book B / AutoTrade, methodId "desk"). Forward vao /api/autotrade POST
# action=open: entry = mark price, stake qua clampStake, cung ledger/audit
# -> du dieu kien bat live nhu autotrade (LiveBook dryRunTradeId).
# Vi "desk" 100k trong DryRunState chi la display, khong fund lenh.
# Idempotent: chay nhieu lan khong loi.
import os, sys

ROUTE_PATH = os.path.join("src", "app", "api", "desk", "order", "route.ts")

ROUTE = r'''// ─── /api/desk/order — nút order trên /desk vào ENGINE THẬT (book B / AutoTrade) ───
// POST { symbol, side, sizeUsd?, interval?, slPct?, tpPct?, riskPct? }
// Forward vào /api/autotrade POST action=open: entry = mark price thật,
// stake qua clampStake, methodId "desk" → trade sống trong cùng ledger/audit
// với mọi lệnh autotrade → đủ điều kiện bật live qua LiveBook (dryRunTradeId)
// y hệt đường autotrade. Ví "desk" 100k chỉ là display, không fund lệnh.
import { NextRequest, NextResponse } from "next/server";
import { POST as autotradePOST } from "../../autotrade/route";
import { getWallet } from "@/lib/staking";
import { clampStake } from "@/lib/params";

export const dynamic = "force-dynamic";

async function atrSlTp(symbol: string, interval: string): Promise<{ slPct: number; tpPct: number } | null> {
  try {
    const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=100`, { cache: "no-store" });
    const kl = (await r.json()) as unknown[][];
    if (!Array.isArray(kl) || kl.length < 20) return null;
    let atr = 0;
    for (let i = 1; i < kl.length; i++) {
      const h = Number(kl[i][2]), l = Number(kl[i][3]), pc = Number(kl[i - 1][4]);
      atr += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    }
    atr /= kl.length - 1;
    const last = Number(kl[kl.length - 1][4]);
    if (!last || !atr) return null;
    const atrPct = (atr / last) * 100;
    return { slPct: atrPct, tpPct: atrPct * 1.5 };
  } catch { return null; }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try { body = (await req.json()) as Record<string, unknown>; } catch {}
  const symbol = String(body.symbol ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);
  const side = String(body.side ?? "").toUpperCase() === "SHORT" ? "SHORT" : "LONG";
  const interval = String(body.interval ?? "5m").slice(0, 8);
  if (!symbol) return NextResponse.json({ error: "symbol required" }, { status: 400 });

  const sizeUsd = Number(body.sizeUsd ?? NaN);
  const uiRisk = Number(body.riskPct ?? body.stakePct ?? NaN);
  let stakePct = Number.isFinite(uiRisk) && uiRisk > 0 ? uiRisk : 0;
  if (!stakePct && Number.isFinite(sizeUsd) && sizeUsd > 0) {
    const equity = await getWallet().catch(() => 0);
    if (equity > 0) stakePct = (sizeUsd / equity) * 100;
  }
  if (!stakePct) stakePct = 2;

  const dyn = await atrSlTp(symbol, interval);
  const slPct = Number(body.slPct ?? dyn?.slPct ?? 1.0);
  const tpPct = Number(body.tpPct ?? dyn?.tpPct ?? slPct * 1.5);

  const inner = new NextRequest("http://localhost/api/autotrade", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "open", symbol, interval, side, slPct, tpPct,
      leverage: 10, stakePct: clampStake(stakePct),
      methodId: "desk", source: "desk", book: "B", forced: true,
    }),
  });
  const res = await autotradePOST(inner);
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return NextResponse.json({ ok: res.ok, ...j }, { status: res.status });
}
'''

def main():
    if os.path.exists(ROUTE_PATH) and "dryRunTradeId" in open(ROUTE_PATH, encoding="utf-8").read():
        print("da ton tai (desk/order/route.ts) - bo qua.")
        print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")
        return
    os.makedirs(os.path.dirname(ROUTE_PATH), exist_ok=True)
    open(ROUTE_PATH, "w", encoding="utf-8").write(ROUTE)
    print(f"+ tao route: {ROUTE_PATH}")
    print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
