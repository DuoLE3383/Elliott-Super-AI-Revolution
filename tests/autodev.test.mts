// Tests for autodev pure logic — bug dedupe, stack parser, proposal validator,
// version bump, JSON extraction, loopback twin, manual bug intake (0.6.6)
// Run: npx -y tsx tests/autodev.test.mts
import {
  applyEdits,
  assertNoSensitivePaths,
  AutodevDeniedError,
  autodevBranchName,
  autodevStatus,
  githubCompareUrl,
  isAutodevBranch,
  normalizeRepoPath,
  openPullRequest,
  parseGithubRepo,
  proposeViaPullRequest,
  sensitivePathReason,
  bugSigOf,
  bugTitleOf,
  extractJsonObject,
  nextVersion,
  parseStackFrames,
  parseStackFiles,
  pathAllowed,
  reportManualBug,
  reopenBugOnRecurrence,
  sourceContext,
  validateProposal,
  type AutodevProposal,
} from "../src/lib/autodev";
import { loopbackTwinBase } from "../src/lib/llm-pool";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

let passed = 0;
let failed = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? "PASS" : "FAIL"} ${name}`);
  if (ok) passed++;
  else {
    failed++;
    console.error(`    expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function checkTrue(name: string, cond: boolean, extra = ""): void {
  console.log(`  ${cond ? "PASS" : "FAIL"} ${name}`);
  if (cond) passed++;
  else {
    failed++;
    console.error(`    ${extra}`);
  }
}

console.log("— bug sig/title —");
const s1 = bugSigOf("TypeError: cannot read props\n    at foo (/opt/elliott/src/lib/engine.ts:1698:15)");
const s2 = bugSigOf("TypeError: cannot read props\n    at foo (/opt/elliott/src/lib/engine.ts:99:1)");
check("same error different line → same sig", s1, s2);
check("different error → different sig", s1 !== bugSigOf("TypeError: other thing\n    at foo (/opt/elliott/src/lib/engine.ts:1698:15)"), true);
check("title truncates to 160", bugTitleOf("x".repeat(300)).length, 160);
check("title keeps first line only", bugTitleOf("boom\r\nsecond"), "boom");
const ignoredBug = { sig: "ignored", title: "failure", sample: "failure", count: 3, firstAt: 1, lastAt: 2, status: "ignored" as const, attempts: 1 };
check("ignored bug reopens when it recurs", reopenBugOnRecurrence(ignoredBug), true);
check("reopened bug resets attempts", { status: ignoredBug.status, attempts: ignoredBug.attempts }, { status: "new", attempts: 0 });

console.log("— stack parser —");
const repo = "/opt/elliott";
const files = parseStackFiles(
  "Error: boom\n    at bar (/opt/elliott/src/lib/engine.ts:123:9)\n    at baz (/opt/elliott/src/lib/autotrade.ts:44:5)\n    at node:internal/x:1:1",
  repo,
);
check("extracts repo src files in order", files, ["src/lib/engine.ts", "src/lib/autotrade.ts"]);
check("non-repo stack → empty", parseStackFiles("Error\n    at x (/var/log/other.ts:1:1)", repo), []);
check(
  "extracts source stack frame lines",
  parseStackFrames("Error\n    at bar (/opt/elliott/src/lib/engine.ts:123:9)", repo),
  [{ path: "src/lib/engine.ts", line: 123 }],
);
const source = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join("\n");
const context = sourceContext(source, [250]);
checkTrue("source context includes the failing line", context.includes("250: line 250"));
checkTrue("source context excludes unrelated file start", !context.includes("1: line 1"));

console.log("— path allowlist —");
checkTrue("src file allowed", pathAllowed("src/lib/llm.ts"));
checkTrue("tests allowed", pathAllowed("tests/foo.test.mts"));
checkTrue(".env denied", !pathAllowed(".env"));
checkTrue("deploy denied", !pathAllowed("deploy/update.sh"));
checkTrue("prisma denied", !pathAllowed("prisma/schema.prisma"));
checkTrue("autodev itself denied", !pathAllowed("src/lib/autodev.ts"));
checkTrue("instrumentation denied", !pathAllowed("src/instrumentation.ts"));
checkTrue("staking (money) denied", !pathAllowed("src/lib/staking.ts"));
checkTrue("random root file denied", !pathAllowed("package.json"));

console.log("— proposal validator —");
const tmp2 = mkdtempSync(join(tmpdir(), "autodev-test2-"));
mkdirSync(join(tmp2, "src"), { recursive: true });
writeFileSync(join(tmp2, "src", "a.ts"), "const a = 1;\nconst b = 2;\n");

const good: AutodevProposal = {
  analysis: "fix off-by-one",
  risk: "low",
  bump: "patch",
  releaseNote: "fix off-by-one in counter",
  edits: [{ path: "src/a.ts", search: "const a = 1;", replace: "const a = 2;" }],
};
check("valid proposal passes", validateProposal(good, tmp2).ok, true);

check("search not found rejected", validateProposal({ ...good, edits: [{ path: "a.ts", search: "NOT THERE", replace: "x" }] }, tmp2).ok, false);
check("ambiguous search rejected", validateProposal({ ...good, edits: [{ path: "a.ts", search: "const", replace: "let" }] }, tmp2).ok, false);
check("no-op edit rejected", validateProposal({ ...good, edits: [{ path: "a.ts", search: "const a = 1;", replace: "const a = 1;" }] }, tmp2).ok, false);
check("missing file rejected", validateProposal({ ...good, edits: [{ path: "nope.ts", search: "x", replace: "y" }] }, tmp2).ok, false);
check("high-risk code patch still passes structural validation", validateProposal({ ...good, risk: "high" }, tmp2).ok, true);
check("high-risk proposal without edits rejected", validateProposal({ ...good, risk: "high", edits: [] }, tmp2).ok, false);
check("too many edits rejected", validateProposal({ ...good, edits: Array.from({ length: 7 }, (_, i) => ({ path: `f${i}.ts`, search: "x", replace: "y" })) }, tmp2).ok, false);

const applied = applyEdits(good, tmp2);
check("applyEdits returns touched", applied, ["src/a.ts"]);
check("applyEdits writes file", readFileSync(join(tmp2, "src", "a.ts"), "utf8"), "const a = 2;\nconst b = 2;\n");
rmSync(tmp2, { recursive: true, force: true });

console.log("— sensitive-path denylist —");
const denied = [
  ".env", ".env.local", "config/.env.production", "certs/server.pem", "db/binance-keys.json", "data/api-keys.json",
  "src/lib/binance-live.ts", "src/lib/live-orders-guard.ts", "src/lib/exchanges/bybit.ts", "src/proxy.ts",
  "src/app/api/auth/login/route.ts", "prisma/schema.prisma", "package.json", "package-lock.json", "bun.lock",
  ".github/workflows/ci.yml", ".githooks/pre-commit", "scripts/live-tsmom.mjs", "next.config.ts", "src/instrumentation.ts",
  "src/lib/hard-limits.ts", "src/lib/auth-config.ts",
  "./src/proxy.ts", "/src/proxy.ts", "src\\proxy.ts", "src/lib/../proxy.ts", "SRC/Proxy.ts", "../outside.ts",
];
for (const p of denied) {
  checkTrue(`denylisted: ${p}`, sensitivePathReason(p) !== null, `reason=${sensitivePathReason(p)}`);
  checkTrue(`not allowed: ${p}`, !pathAllowed(p));
}
check("ordinary src file not denylisted", sensitivePathReason("src/lib/engine.ts"), null);
check("path normalization", normalizeRepoPath("./src//lib/../lib/x.ts"), "src/lib/x.ts");
check("traversal → null", normalizeRepoPath("src/../../etc/passwd"), null);

const tmp3 = mkdtempSync(join(tmpdir(), "autodev-test3-"));
mkdirSync(join(tmp3, "src", "lib"), { recursive: true });
writeFileSync(join(tmp3, "src", "lib", "ok.ts"), "export const ok = 1;\n");
writeFileSync(join(tmp3, "src", "proxy.ts"), "export const p = 1;\n");
const mixed: AutodevProposal = {
  analysis: "x", risk: "low", bump: "patch", releaseNote: "x",
  edits: [
    { path: "src/lib/ok.ts", search: "ok = 1", replace: "ok = 2" },
    { path: "src/proxy.ts", search: "p = 1", replace: "p = 2" },
  ],
};
const v3 = validateProposal(mixed, tmp3);
checkTrue("validator rejects a set containing a denylisted path", !v3.ok && v3.errors.some((e) => e.includes("denylisted")), v3.errors.join("; "));
let threw: unknown = null;
const origWarn = console.warn;
console.warn = () => {};
try { applyEdits(mixed, tmp3); } catch (e) { threw = e; } finally { console.warn = origWarn; }
checkTrue("applyEdits throws AutodevDeniedError", threw instanceof AutodevDeniedError);
check("whole change set rejected: allowed file untouched", readFileSync(join(tmp3, "src", "lib", "ok.ts"), "utf8"), "export const ok = 1;\n");
check("denylisted file untouched", readFileSync(join(tmp3, "src", "proxy.ts"), "utf8"), "export const p = 1;\n");
threw = null;
console.warn = () => {};
try { assertNoSensitivePaths(["src/lib/ok.ts"]); } catch (e) { threw = e; } finally { console.warn = origWarn; }
check("clean set passes assertNoSensitivePaths", threw, null);
rmSync(tmp3, { recursive: true, force: true });

console.log("— branch + pull request path —");
const bname = autodevBranchName(new Date("2026-12-18T10:15:30.123Z"));
check("branch name", bname, "autodev/20261218-101530");
checkTrue("branch name matches autodev pattern", isAutodevBranch(bname));
checkTrue("main is not an autodev branch", !isAutodevBranch("main"));
check("parse ssh remote", parseGithubRepo("git@github.com:Owner/Repo-Name.git"), { owner: "Owner", repo: "Repo-Name" });
check("parse https remote", parseGithubRepo("https://github.com/owner/repo"), { owner: "owner", repo: "repo" });
check("parse https remote with creds", parseGithubRepo("https://x-access-token:abc@github.com/owner/repo.git"), { owner: "owner", repo: "repo" });
check("non-github remote → null", parseGithubRepo("git@gitlab.com:o/r.git"), null);
check("compare url", githubCompareUrl("o", "r", "main", bname), "https://github.com/o/r/compare/main...autodev%2F20261218-101530?expand=1");

const calls: { url: string; init: RequestInit }[] = [];
const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  calls.push({ url: String(url), init: init ?? {} });
  return new Response(JSON.stringify({ html_url: "https://github.com/o/r/pull/7", number: 7 }), { status: 201 });
}) as typeof fetch;
const FAKE_TOKEN = "test-only-token-not-real";
const origLog = console.log;
console.log = () => {};
const pr = await proposeViaPullRequest({ remoteUrl: "git@github.com:o/r.git", branch: bname, base: "main", title: "autodev: fix x", body: "b", token: FAKE_TOKEN, fetchImpl: fakeFetch });
console.log = origLog;
check("PR opened via API", pr.prUrl, "https://github.com/o/r/pull/7");
check("one API call", calls.length, 1);
check("POST to pulls endpoint", calls[0]?.url, "https://api.github.com/repos/o/r/pulls");
check("method POST", calls[0]?.init.method, "POST");
const sentHeaders = (calls[0]?.init.headers ?? {}) as Record<string, string>;
check("token in Authorization header", sentHeaders.Authorization, `Bearer ${FAKE_TOKEN}`);
checkTrue("token not in URL", !calls[0]?.url.includes(FAKE_TOKEN));
const sentBody = JSON.parse(String(calls[0]?.init.body)) as { head: string; base: string; title: string };
check("PR head/base", { head: sentBody.head, base: sentBody.base }, { head: bname, base: "main" });

calls.length = 0;
console.log = () => {};
const noTok = await proposeViaPullRequest({ remoteUrl: "git@github.com:o/r.git", branch: bname, base: "main", title: "t", body: "b", token: "", fetchImpl: fakeFetch });
console.log = origLog;
check("no token → no API call", calls.length, 0);
check("no token → compare URL logged/returned", { prUrl: noTok.prUrl, compareUrl: noTok.compareUrl }, { prUrl: null, compareUrl: githubCompareUrl("o", "r", "main", bname) });

const failFetch = (async () => new Response(JSON.stringify({ message: "Validation Failed" }), { status: 422 })) as unknown as typeof fetch;
console.warn = () => {};
const failed422 = await proposeViaPullRequest({ remoteUrl: "git@github.com:o/r.git", branch: bname, base: "main", title: "t", body: "b", token: FAKE_TOKEN, fetchImpl: failFetch });
console.warn = origWarn;
checkTrue("API failure → falls back to compare URL", failed422.prUrl === null && failed422.compareUrl !== null && /422/.test(failed422.error ?? ""));
checkTrue("API error never echoes the token", !(failed422.error ?? "").includes(FAKE_TOKEN));

const throwFetch = (async () => { throw new Error("network down"); }) as unknown as typeof fetch;
const netFail = await openPullRequest({ owner: "o", repo: "r", head: bname, base: "main", title: "t", body: "b", token: FAKE_TOKEN, fetchImpl: throwFetch });
checkTrue("network error handled", !netFail.ok && /network down/.test(netFail.error ?? ""));
calls.length = 0;
const fromMain = await openPullRequest({ owner: "o", repo: "r", head: "main", base: "main", title: "t", body: "b", token: FAKE_TOKEN, fetchImpl: fakeFetch });
checkTrue("refuses a PR from a non-autodev branch", !fromMain.ok && calls.length === 0);

// Static regression guards on the cycle itself: no push of main, no self-deploy.
const autodevSrc = readFileSync(new URL("../src/lib/autodev.ts", import.meta.url), "utf8");
checkTrue("never pushes main", !/"push",\s*"origin",\s*"main"/.test(autodevSrc));
checkTrue("no self-deploy script spawn", !/spawn\w*\(/.test(autodevSrc) && !/autodev-update\.sh",/.test(autodevSrc));
checkTrue("no in-tree build during verify", !/bun run build|next build"/.test(autodevSrc));
checkTrue("pushes only refs/heads/<autodev branch>", /refs\/heads\/\$\{branch\}:refs\/heads\/\$\{branch\}/.test(autodevSrc));

console.log("— version bump —");
check("patch bump", nextVersion("0.5.157", "patch"), "0.5.158");
check("minor bump", nextVersion("0.5.157", "minor"), "0.6.0");
check("weird version unchanged", nextVersion("dev", "patch"), "dev");

console.log("— JSON extraction —");
check("plain json", extractJsonObject('{"a":1}'), { a: 1 });
check("fenced json", extractJsonObject('here you go:\n```json\n{"a":{"b":2}}\n```'), { a: { b: 2 } });
check("prose around json", extractJsonObject('analysis: ok\n{"risk":"low","edits":[]}'), { risk: "low", edits: [] });
check("broken json → null", extractJsonObject('{"a":'), null);

console.log("— loopback twin —");
check("127.0.0.8 → localhost", loopbackTwinBase("http://127.0.0.8:8888/v1"), "http://localhost:8888/v1");
// localhost / 127.0.0.1 keep their own host (no dead 127.0.0.8 twin — llm-pool.ts)
check("localhost stays localhost", loopbackTwinBase("http://localhost:8888/v1"), "http://localhost:8888/v1");
check("127.0.0.1 stays 127.0.0.1", loopbackTwinBase("http://127.0.0.1:8080/v1"), "http://127.0.0.1:8080/v1");
check("external host → null", loopbackTwinBase("https://api.z.ai/api/paas/v4"), null);
check("bad url → null", loopbackTwinBase("not a url"), null);

console.log("— manual bug intake + status —");
const repText = "TypeError: boom in engine during scan — manual report for the test suite\n    at foo (/opt/elliott/src/lib/engine.ts:1:1)";
const rep1 = reportManualBug(repText);
checkTrue("manual report accepted", rep1.ok === true && Boolean(rep1.sig) && Boolean(rep1.title));
const rep2 = reportManualBug(repText);
checkTrue("manual report deduped", rep2.ok === true && rep2.deduped === true);
checkTrue("too short rejected", reportManualBug("short").ok === false);
checkTrue("empty rejected", reportManualBug("   ").ok === false);
const st = autodevStatus();
checkTrue("status tracks the reported bug", Array.isArray(st.bugs) && st.bugs.some((b) => b.title.includes("boom in engine")));
checkTrue("manual source flagged", st.bugs.some((b) => b.source === "manual"));
// enabled follows the env kill switch: CI runs with AUTO_DEV=0, local runs usually without it.
const autodevKilledByEnv = /^(0|false|off)$/i.test(process.env.AUTO_DEV ?? "");
checkTrue("status has daily cap", st.maxRunsPerDay === 3 && typeof st.enabled === "boolean" && st.enabled === !autodevKilledByEnv);
checkTrue("status has llm endpoint", typeof st.llm?.url === "string" && st.llm.url.length > 0);
checkTrue("status counts the open manual bug", st.openCount >= 1);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
