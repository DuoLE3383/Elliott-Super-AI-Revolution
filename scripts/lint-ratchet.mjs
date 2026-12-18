#!/usr/bin/env node
// ─── lint-ratchet — ESLint error budget that may only go DOWN ───────────────
// The repo has a small backlog of pre-existing ESLint errors. CI must not be
// permanently red, but it must also never let NEW errors in. This script lints
// every git-tracked source file and compares the per-file error counts with
// the committed baseline (scripts/lint-baseline.json):
//   • any file with more errors than its baseline (new files: 0) → FAIL
//   • fewer errors than the baseline → PASS, with a hint to lower the baseline
// Usage:
//   node scripts/lint-ratchet.mjs            check (CI)
//   node scripts/lint-ratchet.mjs --update   rewrite the baseline (only after
//                                            fixing errors — never to hide new ones)
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baselinePath = path.join(root, "scripts", "lint-baseline.json");
const update = process.argv.includes("--update");

const files = execFileSync("git", ["ls-files", "-z", "--", "*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.mts", "*.cts"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter(Boolean)
  .filter((f) => existsSync(path.join(root, f)));

let raw;
try {
  raw = execFileSync(path.join(root, "node_modules", ".bin", "eslint"), ["--no-warn-ignored", "-f", "json", ...files], {
    cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
  });
} catch (e) {
  // eslint exits 1 when it finds errors; anything else (2 = crash/config) is fatal
  if (e.status !== 1 || !e.stdout) {
    console.error(`[lint-ratchet] eslint failed to run (exit ${e.status}):\n${e.stderr ?? e.message}`);
    process.exit(2);
  }
  raw = e.stdout;
}

const current = {};
const details = {};
for (const r of JSON.parse(raw)) {
  const errs = r.messages.filter((m) => m.severity === 2);
  if (!errs.length) continue;
  const rel = path.relative(root, r.filePath).split(path.sep).join("/");
  current[rel] = errs.length;
  details[rel] = errs.map((m) => `  ${rel}:${m.line}:${m.column} ${m.ruleId ?? "parse"} — ${String(m.message).split("\n")[0]}`);
}
const total = Object.values(current).reduce((a, b) => a + b, 0);

if (update) {
  const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(baselinePath, `${JSON.stringify({ total, files: sorted }, null, 2)}\n`);
  console.log(`[lint-ratchet] baseline written: ${total} error(s) in ${Object.keys(sorted).length} file(s)`);
  process.exit(0);
}

const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : { total: 0, files: {} };
const regressions = Object.entries(current).filter(([f, n]) => n > (baseline.files?.[f] ?? 0));
if (regressions.length) {
  console.error(`[lint-ratchet] FAIL — new ESLint errors (baseline ${baseline.total}, now ${total}):`);
  for (const [f, n] of regressions) {
    console.error(` ${f}: ${n} error(s), baseline ${baseline.files?.[f] ?? 0}`);
    for (const d of details[f]) console.error(d);
  }
  process.exit(1);
}
const improved = baseline.total - total;
console.log(`[lint-ratchet] OK — ${total} pre-existing error(s), baseline ${baseline.total}${improved > 0 ? ` (${improved} fixed: run 'node scripts/lint-ratchet.mjs --update' to lock in the improvement)` : ""}`);
