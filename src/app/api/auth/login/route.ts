import { NextRequest, NextResponse } from "next/server";
import { createHash, createHmac, timingSafeEqual } from "crypto";

export const dynamic = "force-dynamic";

const COOKIE = "ell_session";

// ── RATE LIMIT — chặn vét mật khẩu (brute force) ─────────────────────────────
// 8 lần SAI / 5 phút / IP → 429 kèm Retry-After (in-memory, dependency-free).
// Đăng nhập đúng không tốn lượt và xóa sạch lượt sai của IP đó. pm2 restart
// xóa bảng — chấp nhận được cho lớp chống brute-force cơ bản; nếu sau này
// cần bền hơn thì gắn Redis.
const WINDOW_MS = 5 * 60_000;
const MAX_FAILS = 8;
const fails = new Map<string, number[]>(); // ip → các mốc thời điểm sai

function clientIp(req: NextRequest): string {
  const fwd = (req.headers.get("x-forwarded-for") || "").split(",")[0]?.trim();
  return req.headers.get("x-real-ip") || fwd || "local";
}

function tooManyFails(ip: string): boolean {
  const now = Date.now();
  const arr = (fails.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  fails.set(ip, arr);
  return arr.length >= MAX_FAILS;
}

function noteFail(ip: string): void {
  const arr = fails.get(ip) ?? [];
  arr.push(Date.now());
  fails.set(ip, arr);
  if (fails.size > 10_000) {
    // dọn thỉnh thoảng — tránh phình map khi bị scan từ nhiều IP
    const now = Date.now();
    for (const [k, v] of fails) {
      if (!v.some((t) => now - t < WINDOW_MS)) fails.delete(k);
    }
  }
}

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
  const ip = clientIp(req);
  if (tooManyFails(ip)) {
    return NextResponse.json(
      { ok: false, error: "Quá nhiều lần thử sai — chờ 5 phút rồi thử lại" },
      { status: 429, headers: { "Retry-After": "300" } },
    );
  }
  const given = String(body.password ?? "");
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(password).digest();
  if (!timingSafeEqual(a, b)) {
    noteFail(ip);
    return NextResponse.json({ ok: false, error: "Sai mat khau" }, { status: 401 });
  }
  fails.delete(ip); // đúng mật khẩu — mở khóa luôn IP này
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
