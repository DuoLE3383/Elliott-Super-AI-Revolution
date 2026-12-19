// Regression: book A judged stops on the just-opened candle, so it exited far past them.
import assert from "node:assert/strict";
import { closedCandles, stopReached } from "../src/lib/vulcan-guards";

const tf = 900_000;
const kl = [{ t: 0 }, { t: tf }, { t: 2 * tf }];
assert.deepEqual(closedCandles(kl, tf, 2 * tf + 5), [{ t: 0 }, { t: tf }]);
assert.equal(stopReached("LONG", 99, 100), true);
assert.equal(stopReached("LONG", 101, 100), false);
assert.equal(stopReached("SHORT", 101, 100), true);
assert.equal(stopReached("SHORT", 0, 100), false);
console.log("vulcan-guards: 5 checks passed");
