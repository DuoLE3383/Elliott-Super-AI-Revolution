import { db } from "../src/lib/db";

type V = "VERIFIED" | "REFUTED" | "CONDITIONAL" | "UNKNOWN";

const rep = (await db.diveReport.findMany({ where: { source: "stats-dive", ok: true }, orderBy: { createdAt: "desc" }, take: 1 }))[0];
if (!rep) { console.log("Khong co DiveReport (source=stats-dive, ok=true) — chay stats-dive truoc."); process.exit(1); }
console.log(`Dive: ${rep.model} @ ${rep.createdAt instanceof Date ? rep.createdAt.toISOString() : rep.createdAt}\n`);

const text: string = rep.text ?? "";
const lines = text.split("\n");

// 1) tim heading "Actions" bat ky dinh dang: **Actions**, ### 4. Actions, 4) Actions...
let idx = -1;
for (let i = lines.length - 1; i >= 0; i--) {
  const l = lines[i];
  if (/actions/i.test(l) && !l.includes("|") && l.trim().length < 60) { idx = i; break; }
}
const isBullet = (l: string) => /^\s*([-*•]|\d+[.)])\s/.test(l) || /KNOB\s*=/i.test(l);
let actions: string[] = [];
if (idx >= 0) {
  actions = lines.slice(idx + 1).map((l) => l.trim())
    .filter((l) => l && isBullet(l) && l.length > 15 && !/actions/i.test(l))
    .map((l) => l.replace(/^[-*•]\s*/, "").replace(/^\d+[.)]\s*/, "").replace(/\*\*/g, "").trim());
}
// 2) fallback: bat ky dau trong text — bullet co dau | (dang "* **combo | ... | minScore | ...**")
if (!actions.length) {
  actions = lines.map((l) => l.trim())
    .filter((l) => /^\s*[-*•]\s*\*{0,2}[A-Za-z]/.test(l) && l.includes("|"))
    .map((l) => l.replace(/^[-*•]\s*/, "").replace(/\*\*/g, "").trim());
}
if (!actions.length) {
  console.log("Khong parse duoc Actions. 30 dong cuoi cua DiveReport de debug:");
  console.log(lines.slice(-30).join("\n"));
  console.log("\nLuu y: dive chay qua local 7B co the bi stripActions() cat — dung dive OpenRouter.");
  process.exit(0);
}

const closed = (await db.autoTrade.findMany()).filter((t: any) => t.exitPrice != null);
const n = closed.length;
const avgPnl = (arr: any[]) => arr.length ? arr.reduce((s, t) => s + (t.pnlPct ?? 0), 0) / arr.length : NaN;
const overall = avgPnl(closed);

function checkMinScore(): [V, string] {
  const b = (lo: number, hi?: number) => closed.filter((t: any) => t.score != null && t.score >= lo && (hi == null || t.score < hi));
  const mid = b(60, 70), hi = b(70);
  if (mid.length < 5 || hi.length < 5) return ["UNKNOWN", `n qua nho (60-69: ${mid.length}, 70+: ${hi.length})`];
  const a1 = avgPnl(mid), a2 = avgPnl(hi);
  return a2 >= a1
    ? ["VERIFIED", `slope duong: 60-69 = ${a1.toFixed(2)}% (n=${mid.length}) <= 70+ = ${a2.toFixed(2)}% (n=${hi.length})`]
    : ["REFUTED", `slope am/phang: 60-69 = ${a1.toFixed(2)}% (n=${mid.length}) > 70+ = ${a2.toFixed(2)}% (n=${hi.length}) — khong co edge tang theo score`];
}

function checkDisableTf(line: string): [V, string] {
  const m = line.match(/\b(1m|3m|5m|15m|30m|1h|2h|4h|6h|12h|1d)\b/);
  if (!m) return ["UNKNOWN", "khong xac dinh TF trong action"];
  const tf = m[1];
  const arr = closed.filter((t: any) => t.interval === tf);
  if (arr.length < 5) return ["UNKNOWN", `n(${tf}) = ${arr.length} < 5`];
  const a = avgPnl(arr);
  return a >= overall
    ? ["REFUTED", `TF ${tf}: avgPnl ${a.toFixed(2)}% (n=${arr.length}) >= overall ${overall.toFixed(2)}% — day la bucket tot, khong tat`]
    : ["VERIFIED", `TF ${tf}: avgPnl ${a.toFixed(2)}% (n=${arr.length}) < overall ${overall.toFixed(2)}%`];
}

function checkMinAuc(): [V, string] {
  if (n < 60) return ["REFUTED", `n=${n} < 60 — pha thu mau, thu hep intake lam cham n (chong chi dinh theo chinh verdict cua dive)`];
  return ["UNKNOWN", `n=${n} >= 60 — do slope auc tren Suggestion truoc khi quyet`];
}

async function checkMinProb(): Promise<[V, string]> {
  const sugg = await db.suggestion.findMany({ where: { resolvedAt: { not: null } } });
  const g = (lo: number, hi?: number) => sugg.filter((s: any) => s.prob >= lo && (hi == null || s.prob < hi));
  const below = g(0.55, 0.6), above = g(0.6, 0.7);
  if (below.length < 500 || above.length < 500) return ["UNKNOWN", `n qua nho (${below.length}/${above.length})`];
  const a1 = avgPnl(below), a2 = avgPnl(above);
  return a2 > a1 + 5
    ? ["VERIFIED", `prob cliff: 0.55-0.59 = ${a1.toFixed(2)}% (n=${below.length}) -> 0.60-0.69 = ${a2.toFixed(2)}% (n=${above.length})`]
    : ["UNKNOWN", `cliff khong ro: ${a1.toFixed(2)}% vs ${a2.toFixed(2)}%`];
}

function checkRisk(): [V, string] {
  return overall > 0 && n < 60
    ? ["CONDITIONAL", `expectancy +${overall.toFixed(2)}%, n=${n} — giam nhe duoc phep (khong anh huong toc do thu mau), magnitude la tuy y`]
    : ["UNKNOWN", `expectancy ${overall.toFixed(2)}%, n=${n}`];
}

function checkWaitN(): [V, string] {
  return [n >= 60 ? "VERIFIED" : "CONDITIONAL", `n=${n} (moc so sanh: 60)`];
}

async function classify(line: string): Promise<[V, string]> {
  const low = line.toLowerCase();
  const knob = line.match(/KNOB\s*=\s*(\w+)/i)?.[1]?.toLowerCase();
  if (knob === "minscore") return checkMinScore();
  if (knob === "disabletf") return checkDisableTf(line);
  if (knob === "minauc") return checkMinAuc();
  if (knob === "minprob") return checkMinProb();
  if (knob === "riskpct") return checkRisk();
  if (knob === "waitn") return checkWaitN();
  if (low.includes("minscore")) return checkMinScore();
  if (/(disable|temporarily|tat)\b/.test(low) || /\btf\b/.test(low) || /timeframe/.test(low)) return checkDisableTf(line);
  if (low.includes("minauc")) return checkMinAuc();
  if (low.includes("minprob")) return checkMinProb();
  if (low.includes("riskpct") || low.includes("stake")) return checkRisk();
  if (/wait|floors|n\s*>=/.test(low)) return checkWaitN();
  return ["UNKNOWN", "chua co check tu dong cho knob nay — them check vao verify-actions.mts"];
}

let pass = 0, fail = 0, manual = 0;
for (const [i, line] of actions.entries()) {
  const [v, why] = await classify(line);
  if (v === "VERIFIED") pass++; else if (v === "REFUTED") fail++; else manual++;
  console.log(`#${i + 1} [${v}] ${line}`);
  console.log(`   -> ${why}\n`);
}
console.log(`=== THUC THI: ${pass} · TU CHOI: ${fail} · XEM TAY: ${manual} · (n=${n}, overall avgPnl ${overall.toFixed(2)}%) ===`);
console.log("Nguyen tac: REFUTED khong duoc thuc hien du LLM noi the nao. UNKNOWN phai co check thu cong truoc khi lam.");
process.exit(0);
