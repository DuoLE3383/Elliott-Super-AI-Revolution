import { NextRequest, NextResponse } from "next/server";

// Login gate - bao toan bo web khi chua public. Bat khi .env co AUTH_PASSWORD
// (khong set = mo nhu cu). Session = cookie HMAC(exp), khong dependency.

const COOKIE = "ell_session";

async function hmacHex(expStr: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(expStr));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function proxy(req: NextRequest) {
  const password = process.env.AUTH_PASSWORD;
  if (!password) return NextResponse.next();
  const secret = process.env.AUTH_SECRET || password;

  const token = req.cookies.get(COOKIE)?.value ?? "";
  const dot = token.indexOf(".");
  let ok = false;
  if (dot > 0) {
    const expStr = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const exp = Number(expStr);
    if (Number.isFinite(exp) && exp > Date.now() && sig) {
      ok = (await hmacHex(expStr, secret)) === sig;
    }
  }
  if (ok) return NextResponse.next();

  const { pathname, search } = req.nextUrl;
  if (pathname === "/api/autodev/status") return NextResponse.next();
  // Local-only: allow autodev/report from localhost for manual testing (external still blocked by auth)
  if (pathname === "/api/autodev/report") {
    const fwd = req.headers.get("x-forwarded-for") || "";
    const ip = req.headers.get("x-real-ip") || fwd.split(",")[0]?.trim() || "";
    // Next.js dev/prod behind pm2: localhost has no forwarded IP or is 127.0.0.1 / ::1
    if (!ip || ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1") return NextResponse.next();
  }
  if (pathname.startsWith("/api/")) {
    // WATCHDOG-LOOPBACK — the local watchdog probes /api/engine,
    // /api/llm/test, GET /api/audit-ledger + GET /api/audit-replay (read-only loopback) without a session cookie. Exempt those two ONLY for
    // loopback hosts so the public tunnel stays fully gated (401 there).
    // FIX 09/12: loopback chỉ xét Host header là THIẾU — qua Caddy :81
    // (header_up Host {host} passthrough) kẻ ngoài chỉ cần gửi
    // "Host: localhost" là lách auth được. Thêm điều kiện KHÔNG có
    // X-Forwarded-For / X-Real-IP / Forwarded: Caddy LUÔN gắn các header
    // này cho request ngoài (Caddyfile header_up), còn fetch() nội bộ từ
    // engine/watchdog không bao giờ gắn → exemption chỉ còn đúng luồng local.
    const host = req.headers.get("host") || "";
    const loopback = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
    const forwarded =
      req.headers.get("x-forwarded-for") ||
      req.headers.get("x-real-ip") ||
      req.headers.get("forwarded") ||
      "";
    if (loopback && !forwarded && (pathname === "/api/engine" || pathname === "/api/llm/test" || (req.method === "GET" && (pathname === "/api/audit-ledger" || pathname === "/api/audit-replay")))) {
      return NextResponse.next();
    }
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|login|api/auth/login|api/auth/logout).*)"],
};
