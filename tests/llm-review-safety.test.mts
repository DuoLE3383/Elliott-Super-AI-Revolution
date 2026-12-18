import http from "node:http";
import {
  llmReview,
  resetLlmVerdictCacheForTest,
  setupPrompt,
  type LlmSetup,
} from "../src/lib/llm";
import { resetLlmPoolForTest } from "../src/lib/llm-pool";

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean): void {
  if (condition) {
    passed++;
    console.log(`  PASS ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}`);
  }
}

const setup: LlmSetup = {
  symbol: "RENDERUSDT",
  interval: "1d",
  side: "SHORT",
  entryPrice: 1.25,
  prob: 0.7,
  confidence: 0.4,
  auc: 0.8,
  acc: 70,
  slPct: 0.5,
  tpPct: 1,
  leverage: 5,
  stakePct: 3,
  horizon: 1,
  samples: 100,
  score: 60,
  atrPct: 0.8,
  noisePct: 1.4,
  regime: "chop",
  cGate: "no_signal",
  dcaOpen: false,
  klinesStatus: "fresh",
};

const prompt = setupPrompt({ ...setup, poolProvider: "zai:glm-4.5-flash" });
check("prompt includes model and market context", prompt.includes("entry=1.25") && prompt.includes("atr=0.80%") && prompt.includes("noise=1.40%") && prompt.includes("regime=chop"));
check("prompt includes gate, DCA, klines and pool context", prompt.includes("C=no_signal") && prompt.includes("dcaOpen=false") && prompt.includes("klines=fresh") && prompt.includes("pool=zai:glm-4.5-flash"));

resetLlmVerdictCacheForTest();
const blockedSl = await llmReview("http://127.0.0.1:1", "flash", { ...setup, slNeededPct: 0.8, slParamPct: 0.5 });
check("SL wider than parameter returns NO-GO without provider call", blockedSl?.verdict === "skip" && blockedSl.reasons[0].includes("0.80% > param 0.50%"));
const blockedFailOpen = await llmReview("http://127.0.0.1:1", "flash", { ...setup, cGate: "failOpen" });
check("C failOpen is blocked", blockedFailOpen?.verdict === "skip" && blockedFailOpen.reasons[0].includes("C failOpen"));
const blockedStale = await llmReview("http://127.0.0.1:1", "flash", { ...setup, klinesStatus: "stale" });
check("stale klines are blocked", blockedStale?.verdict === "skip" && blockedStale.reasons[0].includes("wait"));
const blockedDca = await llmReview("http://127.0.0.1:1", "flash", { ...setup, dcaOpen: true });
check("open DCA is blocked", blockedDca?.verdict === "skip" && blockedDca.reasons[0].includes("DCA already open"));

const envKeys = ["OPENROUTER_API_KEY", "LLM_API_KEY", "GROQ_API", "GROQ_API_KEY", "ZAI_API", "ZAI_API_KEY", "Z_AI_API_KEY", "GEMINI_API", "GEMINI_API_KEY", "CF_ACCOUNT_ID", "CF_API_TOKEN", "MODELSCOPE_API_KEY"];
const savedEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
for (const key of envKeys) delete process.env[key];
let calls = 0;
let lastUser = "";
let responseStatus = 200;
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk: Buffer) => { body += chunk; });
  req.on("end", () => {
    calls++;
    const request = JSON.parse(body) as { messages?: { role: string; content: string }[] };
    lastUser = request.messages?.find((message) => message.role === "user")?.content ?? "";
    res.writeHead(responseStatus, { "Content-Type": "application/json" });
    res.end(responseStatus === 200
      ? JSON.stringify({ choices: [{ message: { content: '{"verdict":"go","confidence":0.8,"reasons":["score=60 passes"]}' } }] })
      : JSON.stringify({ error: "provider unavailable" }));
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address() as { port: number };
const url = `http://127.0.0.1:${address.port}/v1`;
try {
  resetLlmPoolForTest();
  resetLlmVerdictCacheForTest();
  const result = await llmReview(url, "test-flash", setup);
  check("healthy provider returns a verdict", result?.verdict === "go");
  check("production prompt carries the real provider context", lastUser.includes("klines=fresh") && lastUser.includes("C=no_signal"));
  const cached = await llmReview(url, "test-flash", setup);
  check("verdict is served from cache on the second identical review", cached?.verdict === "go" && cached.ms === 0 && calls === 1);
  resetLlmPoolForTest();
  resetLlmVerdictCacheForTest();
  responseStatus = 503;
  const unavailable = await llmReview(url, "test-flash", { ...setup, symbol: "POOLDEADUSDT" });
  check("exhausted pool returns no verdict instead of fail-open", unavailable === null);
} finally {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
