// Tests for autodev pure logic — bug dedupe, stack parser, proposal validator,
// version bump, JSON extraction, loopback twin, manual bug intake (0.6.6)
// Run: npx -y tsx tests/autodev.test.mts
import {
  applyEdits,
  autodevStatus,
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
check("localhost → 127.0.0.8", loopbackTwinBase("http://localhost:8888/v1"), "http://127.0.0.8:8888/v1");
check("127.0.0.1 → 127.0.0.8", loopbackTwinBase("http://127.0.0.1:8080/v1"), "http://127.0.0.8:8080/v1");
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
checkTrue("status has daily cap", st.maxRunsPerDay === 3 && typeof st.enabled === "boolean" && st.enabled);
checkTrue("status has llm endpoint", typeof st.llm?.url === "string" && st.llm.url.length > 0);
checkTrue("status counts the open manual bug", st.openCount >= 1);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
