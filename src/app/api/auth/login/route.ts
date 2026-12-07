import { NextRequest, NextResponse } from "next/server";
import { createHash, createHmac, timingSafeEqual } from "crypto";

export const dynamic = "force-dynamic";

const COOKIE = "ell_session";

export async function POST(req: NextRequest) {
  const password = process.env.AUTH_PASSWORD;
  if (!password) {
    return NextResponse.json(
      { ok: false, error: "AUTH_PASSWORD chua cau hinh trong .env" },
      { status: 500 },
    );
  }
  let body: { password?: unknown } = {};
  try {
    body = (await req.json()) as { password?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  const given = String(body.password ?? "");
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(password).digest();
  if (!timingSafeEqual(a, b)) {
    return NextResponse.json({ ok: false, error: "Sai mat khau" }, { status: 401 });
  }
  const days = Math.max(1, Number(process.env.AUTH_TTL_DAYS || 7));
  const exp = String(Date.now() + days * 86_400_000);
  const secret = process.env.AUTH_SECRET || password;
  const sig = createHmac("sha256", secret).update(exp).digest("hex");
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, `${exp}.${sig}`, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: days * 86_400,
  });
  return res;
}
