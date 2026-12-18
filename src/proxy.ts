import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, AUTH_NOT_CONFIGURED, PROBE_HEADER, authConfig, probeToken, safeEqual, verifySession } from "./lib/auth-config";

// Login gate — bao toan bo web. FAIL CLOSED: neu AUTH_PASSWORD trong, hoac
// AUTH_SECRET thieu / ngan hon 32 ky tu / trung AUTH_PASSWORD → KHOA app
// (pages → /login?error=auth_not_configured, /api/* → 503). Session = cookie
// HttpOnly "ell_session" = "<exp>.<HMAC-SHA256(exp, AUTH_SECRET)>" — chi ky
// bang AUTH_SECRET, khong bao gio suy ra tu AUTH_PASSWORD.

/** WATCHDOG-PROBE — the local watchdog reads these engine endpoints without a
 *  session cookie by sending PROBE_HEADER = HMAC("elliott-internal-probe",
 *  AUTH_SECRET). The old "loopback Host + no forwarding header" rule never
 *  matched in production: the Next server itself sets x-forwarded-for from the
 *  socket on every request (next/dist/server/base-server.js), and Host/IP
 *  headers are client-controlled anyway. Read-only methods only. */
const PROBE_PATHS = new Set(["/api/engine", "/api/audit-ledger", "/api/audit-replay"]);
async function probeExempt(req: NextRequest, pathname: string, secret: string): Promise<boolean> {
  if (req.method !== "GET" || !PROBE_PATHS.has(pathname)) return false;
  const sent = req.headers.get(PROBE_HEADER) ?? "";
  if (!/^[0-9a-f]{64}$/.test(sent)) return false;
  return safeEqual(await probeToken(secret), sent);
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
    if (cfg.ok && (await probeExempt(req, pathname, cfg.secret))) return NextResponse.next();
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
