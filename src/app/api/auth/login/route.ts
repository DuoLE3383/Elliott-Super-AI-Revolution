import { NextRequest, NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "crypto";
import { AUTH_COOKIE, AUTH_NOT_CONFIGURED, authConfig, clientIpOf, signSession } from "@/lib/auth-config";

export const dynamic = "force-dynamic";

const COOKIE = AUTH_COOKIE;

// ── RATE LIMIT — chặn vét mật khẩu (brute force) ─────────────────────────────
// 8 lần SAI / 5 phút / IP → 429 kèm Retry-After (in-memory, dependency-free).
// Đăng nhập đúng không tốn lượt và xóa sạch lượt sai của IP đó. pm2 restart
// xóa bảng — chấp nhận được cho lớp chống brute-force cơ bản; nếu sau này
// cần bền hơn thì gắn Redis.
const WINDOW_MS = 5 * 60_000;
const MAX_FAILS = 8;
const fails = new Map<string, number[]>(); // ip → các mốc thời điểm sai

// Behind Cloudflare: prefer cf-connecting-ip (set by the CF edge), then
// x-real-ip, then the first x-forwarded-for hop.
function clientIp(req: NextRequest): string {
  return clientIpOf(req.headers);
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
  // FAIL CLOSED — no login at all unless AUTH_PASSWORD + a 32+ char AUTH_SECRET are set.
  const cfg = authConfig();
  if (!cfg.ok) {
    console.error(`[auth] login refused — ${cfg.reason}`);
    return NextResponse.json(
      { ok: false, error: AUTH_NOT_CONFIGURED, message: "Authentication is not configured on the server (set AUTH_PASSWORD and a 32+ char AUTH_SECRET in .env)." },
      { status: 503 },
    );
  }
  const password = cfg.password;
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
  // Signed ONLY with AUTH_SECRET (never derived from the password).
  const token = await signSession(Date.now() + days * 86_400_000, cfg.secret);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: days * 86_400,
  });
  return res;
}
