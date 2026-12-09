export const runtime = "nodejs";
import { NextRequest, NextResponse } from "next/server";
import { addAll, clearVenue, getStatus, parseVenue, setScanVenue, setTopN } from "@/lib/venue-whitelist";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ ok: true, ...getStatus() });
}

export async function POST(req: NextRequest) {
  const b: any = await req.json().catch(() => ({}));
  const venue = parseVenue(b.venue);
  try {
    if (b.action === "addAll") {
      const n = await addAll(venue);
      return NextResponse.json({ ok: true, count: n, ...getStatus() });
    }
    if (b.action === "setScanVenue") {
      setScanVenue(venue);
      return NextResponse.json({ ok: true, ...getStatus() });
    }
    if (b.action === "setTopN") {
      setTopN(Number(b.n) || 100);
      return NextResponse.json({ ok: true, ...getStatus() });
    }
    if (b.action === "clear") {
      clearVenue(venue);
      return NextResponse.json({ ok: true, ...getStatus() });
    }
    return NextResponse.json({ ok: false, error: "action: addAll | setScanVenue | setTopN | clear" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "error" }, { status: 502 });
  }
}
