// Offline test — READ-ONLY DB ↔ Binance position reconciliation (pure core).
// Run: npx -y tsx tests/reconcile.test.mts
import {
  ALERT_COOLDOWN_MS,
  decideAlert,
  diffCount,
  diffPositions,
  diffSignature,
  exchangeSide,
  lastReconcileView,
  newAlertState,
  reconcileMessage,
  setLastReconcile,
  undoAlert,
  type ReconcileResult,
} from "../src/lib/reconcile";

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

// ── exchangeSide ──
check("flat position ignored", exchangeSide({ symbol: "BTCUSDT", positionAmt: "0.000" }) === null);
check("garbage amt ignored", exchangeSide({ symbol: "BTCUSDT", positionAmt: "abc" }) === null);
check("one-way positive = LONG", exchangeSide({ symbol: "btcusdt", positionAmt: "0.5", positionSide: "BOTH" })?.side === "LONG");
check("one-way negative = SHORT, abs qty", (() => { const x = exchangeSide({ symbol: "ETHUSDT", positionAmt: "-2", positionSide: "BOTH" }); return x?.side === "SHORT" && x.qty === 2 && x.symbol === "ETHUSDT"; })());
check("hedge positionSide wins", exchangeSide({ symbol: "ETHUSDT", positionAmt: "-2", positionSide: "SHORT" })?.side === "SHORT");

// ── empty / in sync ──
{
  const d = diffPositions([], [{ symbol: "BTCUSDT", positionAmt: "0" }], []);
  check("empty both → no diff", diffCount(d) === 0 && diffSignature(d) === "");
}
{
  const d = diffPositions(
    [{ symbol: "DOTUSDT", side: "LONG", qty: 10 }],
    [{ symbol: "DOTUSDT", positionAmt: "10.2", positionSide: "BOTH" }],
    [{ symbol: "DOTUSDT" }],
  );
  check("matching pos within 5% + its SL order → in sync", diffCount(d) === 0);
}

// ── categories ──
{
  const d = diffPositions([{ symbol: "DOTUSDT", side: "LONG", qty: 10 }], [], []);
  check("onlyInDb", d.onlyInDb.length === 1 && d.onlyInDb[0].symbol === "DOTUSDT" && d.onlyInDb[0].side === "LONG" && diffCount(d) === 1);
}
{
  const d = diffPositions([], [{ symbol: "SOLUSDT", positionAmt: "-3", positionSide: "BOTH" }], []);
  check("onlyOnExchange", d.onlyOnExchange.length === 1 && d.onlyOnExchange[0].side === "SHORT" && diffCount(d) === 1);
}
{
  const d = diffPositions([{ symbol: "ADAUSDT", side: "LONG", qty: 100 }], [{ symbol: "ADAUSDT", positionAmt: "-100" }], []);
  check("sideMismatch (not double-counted)", d.sideMismatch.length === 1 && d.sideMismatch[0].dbSide === "LONG" && d.sideMismatch[0].exSide === "SHORT" && d.onlyInDb.length === 0 && d.onlyOnExchange.length === 0);
}
{
  const d = diffPositions([{ symbol: "XRPUSDT", side: "SHORT", qty: 100 }], [{ symbol: "XRPUSDT", positionAmt: "-90" }], []);
  check("qtyMismatch >5%", d.qtyMismatch.length === 1 && d.qtyMismatch[0].symbol === "XRPUSDT" && diffCount(d) === 1);
}
{
  const d = diffPositions([{ symbol: "XRPUSDT", side: "SHORT", qty: 100 }], [{ symbol: "XRPUSDT", positionAmt: "-95.5" }], []);
  check("qty diff 4.5% tolerated", diffCount(d) === 0);
}
{
  const d = diffPositions(
    [{ symbol: "XRPUSDT", side: "SHORT", qty: 50 }, { symbol: "XRPUSDT", side: "SHORT", qty: 50 }],
    [{ symbol: "XRPUSDT", positionAmt: "-100" }],
    [],
  );
  check("multiple DB rows same symbol+side are summed", diffCount(d) === 0);
}
{
  const d = diffPositions([], [], [{ symbol: "LINKUSDT" }, { symbol: "LINKUSDT" }, { symbol: "AVAXUSDT" }]);
  check("orphan orders deduped + sorted", d.orphanOrders.join(",") === "AVAXUSDT,LINKUSDT");
}
{
  const d = diffPositions([{ symbol: "BTCUSDT", side: "weird", qty: 1 }], [], []);
  check("invalid DB side ignored", diffCount(d) === 0);
}
{
  const d = diffPositions(
    [{ symbol: "ETHUSDT", side: "LONG", qty: 1 }],
    [{ symbol: "ETHUSDT", positionAmt: "1", positionSide: "LONG" }, { symbol: "ETHUSDT", positionAmt: "-1", positionSide: "SHORT" }],
    [],
  );
  check("hedge mode: extra SHORT leg is onlyOnExchange", d.onlyOnExchange.length === 1 && d.onlyOnExchange[0].side === "SHORT" && d.sideMismatch.length === 0);
}
{
  const a = diffPositions([{ symbol: "B", side: "LONG", qty: 1 }, { symbol: "A", side: "LONG", qty: 1 }], [], []);
  const b = diffPositions([{ symbol: "A", side: "LONG", qty: 1 }, { symbol: "B", side: "LONG", qty: 1 }], [], []);
  check("signature order-independent", diffSignature(a) === diffSignature(b) && diffSignature(a) !== "");
}

// ── message: no amounts ──
const divR = (d = diffPositions([{ symbol: "DOTUSDT", side: "LONG", qty: 123.456 }], [{ symbol: "SOLUSDT", positionAmt: "-7.89" }], [{ symbol: "LINKUSDT" }])): ReconcileResult => ({
  at: 0,
  status: "diverged",
  counts: null,
  diff: d,
});
{
  const m = reconcileMessage(divR());
  check("message prefix", m.startsWith("⚖️ Đối chiếu vị thế"));
  check("message lists onlyInDb", m.includes("DB có / sàn không: DOTUSDT LONG"));
  check("message lists onlyOnExchange", m.includes("Sàn có / DB không: SOLUSDT SHORT"));
  check("message lists orphan orders", m.includes("LINKUSDT"));
  check("message has no quantities", !m.includes("123") && !m.includes("7.89") && !/USDT\s*\d/.test(m.replace(/\d+%/g, "")));
  const ok = reconcileMessage({ at: 0, status: "in-sync", counts: null, diff: null });
  check("recovery message", ok.startsWith("⚖️ Đối chiếu vị thế") && ok.includes("KHỚP"));
}

// ── alert decision ──
const syncR: ReconcileResult = { at: 0, status: "in-sync", counts: null, diff: diffPositions([], [], []) };
{
  const st = newAlertState();
  check("boot in-sync → silent", decideAlert(st, syncR, 0).send === false);
  check("still in-sync → silent", decideAlert(st, syncR, 1000).send === false);
  check("in-sync → diverged → alert", decideAlert(st, divR(), 2000).send === true);
  check("same diff again → silent", decideAlert(st, divR(), 3000).send === false);
  const changed = divR(diffPositions([{ symbol: "DOTUSDT", side: "LONG", qty: 1 }], [], []));
  check("diff content changed → alert", decideAlert(st, changed, 4000).send === true);
  const rec = decideAlert(st, syncR, 5000);
  check("diverged → in-sync → recovery alert", rec.send === true && rec.recovered === true);
  check("flap back to an identical diff within cooldown → silent", decideAlert(st, changed, 6000).send === false);
  check("suppressed change is not recorded as communicated", st.lastSig === "");
  const before = st.lastSig;
  check("no-key never alerts nor changes state", decideAlert(st, { at: 0, status: "no-key", counts: null, diff: null }, 7000).send === false && st.lastSig === before);
  check("error never alerts nor changes state", decideAlert(st, { at: 0, status: "error", counts: null, diff: null }, 8000).send === false && st.lastSig === before);
  check("identical diff after cooldown → alert again", decideAlert(st, changed, 4000 + ALERT_COOLDOWN_MS + 1).send === true);
}
{
  // regression: diverged A → recovered → A again within cooldown must NOT leave the
  // channel showing "in sync" forever — it is sent once the cooldown passes.
  const st = newAlertState();
  const A = divR();
  check("stale: A alerted", decideAlert(st, A, 0).send === true);
  check("stale: recovery alerted", decideAlert(st, syncR, 1000).send === true);
  check("stale: A again within cooldown → held", decideAlert(st, A, 2000).send === false);
  check("stale: A persists, still within cooldown → held", decideAlert(st, A, 3000).send === false);
  check("stale: A persists past cooldown → alerted", decideAlert(st, A, ALERT_COOLDOWN_MS + 1).send === true);
  check("stale: then silent", decideAlert(st, A, ALERT_COOLDOWN_MS + 2).send === false);
}
{
  const st = newAlertState();
  const d1 = decideAlert(st, divR(), 0);
  check("boot diverged → alert", d1.send === true);
  undoAlert(st, d1); // telegram failed
  check("undo restores state", st.lastSig === null && st.sentAt[d1.sig] === undefined);
  check("failed send retried next run", decideAlert(st, divR(), 1000).send === true);
}

// ── snapshot view ──
check("view null before first run", lastReconcileView() === null);
setLastReconcile({ ...divR(), counts: { dbOpen: 1, exchangeOpen: 1, openOrders: 1, onlyInDb: 1, onlyOnExchange: 1, sideMismatch: 0, qtyMismatch: 0, orphanOrders: 1 } });
{
  const v = lastReconcileView() as Record<string, unknown> | null;
  check("view exposes only at/status/counts", v != null && Object.keys(v).sort().join(",") === "at,counts,status" && v.status === "diverged");
}

console.log(`\nreconcile: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
