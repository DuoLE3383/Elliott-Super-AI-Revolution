// Proxy auth gate — offline test. Run: npx -y tsx tests/proxy-auth.test.mts
//  • no cookie → every API 401, even with spoofed localhost headers
//  • FAIL CLOSED: missing password / missing or short secret → locked (API 503, pages → /login?error=auth_not_configured)
//  • valid cookie signed with AUTH_SECRET → allowed; wrong/expired/password-signed → rejected
//  • watchdog loopback probe (Host localhost, no forwarding headers) keeps working
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

const PASSWORD = "test-only-password";
const SECRET = "test-only-secret-0123456789abcdef-0123"; // >= 32 chars
function setEnv(password: string | undefined, secret: string | undefined): void {
  if (password === undefined) delete process.env.AUTH_PASSWORD;
  else process.env.AUTH_PASSWORD = password;
  if (secret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = secret;
}
setEnv(PASSWORD, SECRET);
const { proxy } = await import("../src/proxy");
const { AUTH_COOKIE, authConfig, clientIpOf, signSession } = await import("../src/lib/auth-config");

async function sign(exp: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(exp))).toString("hex");
}
const req = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest("https://app.example" + path, { method: init.method ?? "GET", headers: init.headers ?? {} });
const withCookie = (path: string, token: string, method = "POST") =>
  proxy(req(path, { method, headers: { cookie: `${AUTH_COOKIE}=${token}` } }));

// 1) no cookie -> every API 401, incl. spoofed localhost headers
const spoofs: Record<string, string>[] = [
  {},
  { "x-forwarded-for": "127.0.0.1" },
  { "x-forwarded-for": "127.0.0.1, 9.9.9.9" },
  { "x-forwarded-for": "::1" },
  { "x-real-ip": "127.0.0.1" },
  { host: "localhost:3001", "x-forwarded-for": "127.0.0.1" },
  { host: "localhost:3001", "cf-connecting-ip": "1.2.3.4" },
];
for (const path of ["/api/autodev/report", "/api/autodev/status", "/api/params", "/api/engine"])
  for (const headers of spoofs)
    for (const method of ["GET", "POST"]) {
      const res = await proxy(req(path, { method, headers }));
      assert.equal(res.status, 401, `${method} ${path} ${JSON.stringify(headers)}`);
    }

// 2) valid cookie (signed with AUTH_SECRET) allowed; bad ones rejected
const exp = String(Date.now() + 60_000);
assert.equal((await withCookie("/api/autodev/report", `${exp}.${await sign(exp, SECRET)}`)).status, 200, "valid cookie → allowed");
assert.equal((await withCookie("/api/autodev/report", await signSession(Date.now() + 60_000, SECRET))).status, 200, "signSession cookie → allowed");
assert.equal((await withCookie("/api/autodev/report", `${exp}.${"0".repeat(64)}`)).status, 401, "bad signature → 401");
assert.equal((await withCookie("/api/autodev/report", `${exp}.${await sign(exp, PASSWORD)}`)).status, 401, "cookie signed with password → 401");
const past = String(Date.now() - 1_000);
assert.equal((await withCookie("/api/autodev/report", `${past}.${await sign(past, SECRET)}`)).status, 401, "expired cookie → 401");
assert.equal((await withCookie("/api/autodev/report", "garbage")).status, 401, "garbage cookie → 401");
const pageNoCookie = await proxy(req("/auto"));
assert.equal(pageNoCookie.status, 307, "page without cookie → redirect");
assert.match(pageNoCookie.headers.get("location") ?? "", /\/login\?next=%2Fauto$/);
assert.equal((await withCookie("/auto", `${exp}.${await sign(exp, SECRET)}`, "GET")).status, 200, "page with valid cookie → allowed");

// 3) watchdog loopback probe still works (no cookie, Host localhost, no forwarding headers)
assert.equal((await proxy(req("/api/engine", { headers: { host: "localhost:3001" } }))).status, 200, "watchdog GET /api/engine on loopback");
assert.equal((await proxy(req("/api/audit-ledger", { headers: { host: "127.0.0.1:3001" } }))).status, 200, "GET /api/audit-ledger on loopback");
assert.equal((await proxy(req("/api/audit-ledger", { method: "POST", headers: { host: "127.0.0.1:3001" } }))).status, 401, "POST /api/audit-ledger not exempt");
assert.equal((await proxy(req("/api/params", { headers: { host: "localhost:3001" } }))).status, 401, "other API not exempt on loopback");

// 4) FAIL CLOSED — locked configurations
const validToken = `${exp}.${await sign(exp, SECRET)}`;
const locked: [string, string | undefined, string | undefined][] = [
  ["missing password", undefined, SECRET],
  ["empty password", "", SECRET],
  ["whitespace password", "   ", SECRET],
  ["missing secret", PASSWORD, undefined],
  ["empty secret", PASSWORD, ""],
  ["short secret", PASSWORD, "short-secret-31-chars-xxxxxxxxx"],
  ["secret equal to password", SECRET, SECRET],
];
for (const [name, pw, sec] of locked) {
  setEnv(pw, sec);
  assert.equal(authConfig().ok, false, `${name}: authConfig not ok`);
  const api = await proxy(req("/api/params"));
  assert.equal(api.status, 503, `${name}: API → 503`);
  assert.equal(((await api.json()) as { error?: string }).error, "auth_not_configured", `${name}: API error code`);
  // even a cookie that would be valid under SECRET must not open a locked app
  assert.equal((await withCookie("/api/params", validToken)).status, 503, `${name}: cookie cannot bypass lock`);
  const page = await proxy(req("/auto"));
  assert.equal(page.status, 307, `${name}: page → redirect`);
  const loc = new URL(page.headers.get("location") ?? "", "https://app.example");
  assert.equal(loc.pathname, "/login", `${name}: redirect to /login`);
  assert.equal(loc.searchParams.get("error"), "auth_not_configured", `${name}: clear message flag`);
  assert.equal((await proxy(req("/api/engine", { headers: { host: "localhost:3001" } }))).status, 200, `${name}: watchdog loopback probe still OK`);
}
assert.equal("short-secret-31-chars-xxxxxxxxx".length, 31);

// 5) configured again → valid cookie works
setEnv(PASSWORD, SECRET);
assert.equal(authConfig().ok, true);
assert.equal((await withCookie("/api/params", validToken)).status, 200, "reconfigured: valid cookie allowed");

// 6) login rate-limit IP prefers cf-connecting-ip
const h = (o: Record<string, string>) => new Headers(o);
assert.equal(clientIpOf(h({ "cf-connecting-ip": "1.1.1.1", "x-real-ip": "2.2.2.2", "x-forwarded-for": "3.3.3.3" })), "1.1.1.1");
assert.equal(clientIpOf(h({ "x-real-ip": "2.2.2.2", "x-forwarded-for": "3.3.3.3" })), "2.2.2.2");
assert.equal(clientIpOf(h({ "x-forwarded-for": "3.3.3.3, 4.4.4.4" })), "3.3.3.3");
assert.equal(clientIpOf(h({})), "local");

console.log("proxy-auth: OK");
