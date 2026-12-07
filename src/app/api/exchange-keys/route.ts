// /api/exchange-keys - connect layer MEXC/OKX/BYBIT
import { NextRequest, NextResponse } from "next/server";
import { clearExchangeKeys, exchangeStatus, saveExchangeKeys, testExchangeKeys, type ExchangeName } from "@/lib/exchange-keys";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const EXS: ReadonlySet<string> = new Set(["mexc", "okx", "bybit"]);

export async function GET() {
  return NextResponse.json(
    { mexc: exchangeStatus("mexc"), okx: exchangeStatus("okx"), bybit: exchangeStatus("bybit") },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try { body = (await req.json()) as Record<string, unknown>; }
  catch { return NextResponse.json({ ok: false, error: "invalid json" }, { status: 400 }); }
  const ex = String(body.exchange ?? "");
  if (!EXS.has(ex)) return NextResponse.json({ ok: false, error: "exchange phai la mexc | okx | bybit" }, { status: 400 });
  const name = ex as ExchangeName;
  const action = String(body.action ?? "");
  try {
    if (action === "save") {
      const r = saveExchangeKeys(name, String(body.apiKey ?? ""), String(body.apiSecret ?? ""), body.passphrase != null ? String(body.passphrase) : undefined);
      return NextResponse.json(r.ok ? { ok: true, status: exchangeStatus(name) } : r, { status: r.ok ? 200 : 400 });
    }
    if (action === "test") {
      const r = await testExchangeKeys(name);
      return NextResponse.json({ ok: r.ok, note: r.note, status: r.status });
    }
    if (action === "clear") {
      clearExchangeKeys(name);
      return NextResponse.json({ ok: true, status: exchangeStatus(name) });
    }
    return NextResponse.json({ ok: false, error: "action phai la save | test | clear" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message.slice(0, 160) : "unknown" }, { status: 500 });
  }
}
