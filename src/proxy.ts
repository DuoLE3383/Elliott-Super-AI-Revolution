import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, AUTH_NOT_CONFIGURED, authConfig, verifySession } from "./lib/auth-config";

// Login gate — bao toan bo web. FAIL CLOSED: neu AUTH_PASSWORD trong, hoac
// AUTH_SECRET thieu / ngan hon 32 ky tu / trung AUTH_PASSWORD → KHOA app
// (pages → /login?error=auth_not_configured, /api/* → 503). Session = cookie
// HttpOnly "ell_session" = "<exp>.<HMAC-SHA256(exp, AUTH_SECRET)>" — chi ky
// bang AUTH_SECRET, khong bao gio suy ra tu AUTH_PASSWORD.

/** WATCHDOG-LOOPBACK — the local watchdog / engine probes these read-only
 *  endpoints on loopback without a session cookie. */
function loopbackExempt(req: NextRequest, pathname: string): boolean {
  // Loopback = Host header is loopback AND no proxy/CDN forwarding header.
  // Caddy (header_up) and Cloudflare always add X-Forwarded-For / X-Real-IP /
  // Forwarded / CF-Connecting-IP to external requests; internal fetch() from
  // the engine/watchdog never does. X-Forwarded-For / X-Real-IP values are NOT
  // trusted to identify localhost (client-spoofable) — only their absence counts.
  const host = req.headers.get("host") || "";
  const loopback = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
  const forwarded =
    req.headers.get("x-forwarded-for") ||
    req.headers.get("x-real-ip") ||
    req.headers.get("forwarded") ||
    req.headers.get("cf-connecting-ip") ||
    "";
  if (!loopback || forwarded) return false;
  return (
    pathname === "/api/engine" ||
    pathname === "/api/llm/test" ||
    (req.method === "GET" && (pathname === "/api/audit-ledger" || pathname === "/api/audit-replay"))
  );
}

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const cfg = authConfig();

  if (cfg.ok) {
    const token = req.cookies.get(AUTH_COOKIE)?.value ?? "";
    if (token && (await verifySession(token, cfg.secret))) return NextResponse.next();
  }

  // /api/autodev/* and every other route have NO header-based exception.
  if (pathname.startsWith("/api/")) {
    if (loopbackExempt(req, pathname)) return NextResponse.next();
    if (!cfg.ok) {
      return NextResponse.json(
        { error: AUTH_NOT_CONFIGURED, message: "Authentication is not configured on the server (set AUTH_PASSWORD and a 32+ char AUTH_SECRET)." },
        { status: 503 },
      );
    }
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  const params = new URLSearchParams({ next: pathname + search });
  if (!cfg.ok) params.set("error", AUTH_NOT_CONFIGURED);
  url.search = `?${params.toString()}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|login|api/auth/login|api/auth/logout).*)"],
};
