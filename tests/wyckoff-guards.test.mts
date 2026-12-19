// Regression: book C reopened MRVLUSDT 7 times at 174.08 and closed it at once.
import assert from "node:assert/strict";
import { wyckoffEntryBlock } from "../src/lib/wyckoff-guards";

const ok = { price: 175, stop: 160, signalCloseMs: 2000, lastExitMs: 0 };
assert.equal(wyckoffEntryBlock(ok), null);
assert.equal(wyckoffEntryBlock({ ...ok, price: 0 }), "no live price");
assert.equal(wyckoffEntryBlock({ ...ok, stop: 228.591 }), "exit stop already at or above price");
assert.equal(wyckoffEntryBlock({ ...ok, lastExitMs: 3000 }), "same signal candle as the last exit");
assert.equal(wyckoffEntryBlock({ ...ok, lastExitMs: 1000 }), null);
console.log("wyckoff-guards: 5 checks passed");
