// ─── auth-config — fail-closed auth configuration (edge + node safe) ─────────
//
// Used by src/proxy.ts (edge) and /api/auth/login (node). No node-only imports.
//
// FAIL CLOSED: if AUTH_PASSWORD is missing/empty, or AUTH_SECRET is missing,
// shorter than AUTH_SECRET_MIN_LEN, or equal to AUTH_PASSWORD, the app is
// LOCKED (pages → /login?error=auth_not_configured, /api/* → 503). The session
// cookie is signed ONLY with AUTH_SECRET — never derived from AUTH_PASSWORD.

export const AUTH_COOKIE = "ell_session";
export const AUTH_SECRET_MIN_LEN = 32;
export const AUTH_NOT_CONFIGURED = "auth_not_configured";

export type AuthConfig =
  | { ok: true; password: string; secret: string }
  | { ok: false; reason: string };

export function authConfig(env: Record<string, string | undefined> = process.env): AuthConfig {
  const password = env.AUTH_PASSWORD ?? "";
  const secret = env.AUTH_SECRET ?? "";
  if (!password.trim()) return { ok: false, reason: "AUTH_PASSWORD is not set" };
  if (!secret.trim()) return { ok: false, reason: "AUTH_SECRET is not set" };
  if (secret.length < AUTH_SECRET_MIN_LEN) return { ok: false, reason: `AUTH_SECRET is shorter than ${AUTH_SECRET_MIN_LEN} characters` };
  if (secret === password) return { ok: false, reason: "AUTH_SECRET must differ from AUTH_PASSWORD" };
  return { ok: true, password, secret };
}

/** Constant-time string compare (same length required). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** HMAC-SHA256 hex via WebCrypto (available in edge and node >= 19). */
export async function hmacHex(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Session token = "<expMs>.<hex HMAC(expMs, AUTH_SECRET)>". */
export async function signSession(expMs: number, secret: string): Promise<string> {
  const exp = String(Math.floor(expMs));
  return `${exp}.${await hmacHex(exp, secret)}`;
}

export async function verifySession(token: string, secret: string, now = Date.now()): Promise<boolean> {
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const expStr = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^\d+$/.test(expStr) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= now) return false;
  return safeEqual(await hmacHex(expStr, secret), sig);
}

/** Internal probe header (watchdog → read-only engine endpoints). Value =
 *  hex HMAC("elliott-internal-probe", AUTH_SECRET); only processes that can read
 *  the server .env can compute it. A loopback/Host check cannot be used: the
 *  Next server itself sets x-forwarded-for from the socket on every request. */
export const PROBE_HEADER = "x-elliott-probe";
export const PROBE_MESSAGE = "elliott-internal-probe";
export function probeToken(secret: string): Promise<string> {
  return hmacHex(PROBE_MESSAGE, secret);
}

/** Client IP for rate limiting. Behind Cloudflare the edge sets cf-connecting-ip
 *  (overwriting any client value), so it is preferred; then x-real-ip, then the
 *  first x-forwarded-for hop. */
export function clientIpOf(headers: { get(name: string): string | null }): string {
  const cf = (headers.get("cf-connecting-ip") || "").trim();
  if (cf) return cf;
  const real = (headers.get("x-real-ip") || "").trim();
  if (real) return real;
  const fwd = (headers.get("x-forwarded-for") || "").split(",")[0]?.trim();
  return fwd || "local";
}
