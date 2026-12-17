import assert from "node:assert/strict";
import { test } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { buildHeartbeat, heartbeatMessage } from "../src/heartbeat";
import { otherReadyRelayers, shouldWait, type Fallback } from "../src/relayer";

const f = (waitSeconds: number): Fallback => ({ waitSeconds, firstSeen: new Map() });
const SELF = "0x00000000000000000000000000000000000000aa" as const;

test("mode off: never waits", () => assert.equal(shouldWait(f(0), 3, 0, 1), false));
test("nobody else is ready: act at once", () => assert.equal(shouldWait(f(45), 0, 1000, 1000), false));
test("someone else is ready: wait, then take over after the delay", () => {
  assert.equal(shouldWait(f(45), 2, 1000, 1000 + 44_000), true);
  assert.equal(shouldWait(f(45), 2, 1000, 1000 + 45_000), false);
});
test("ready list unreadable: wait, then take over", () => {
  assert.equal(shouldWait(f(45), null, 0, 10_000), true);
  assert.equal(shouldWait(f(45), null, 0, 46_000), false);
});

test("counts other relayers only, never itself", async () => {
  const fake = (async () => new Response(JSON.stringify({ relayers: [{ address: SELF }, { address: "0x00000000000000000000000000000000000000bb" }] }))) as typeof fetch;
  assert.equal(await otherReadyRelayers(fake, "https://x.test/api", 1, SELF), 1);
  const down = (async () => new Response("no", { status: 500 })) as typeof fetch;
  assert.equal(await otherReadyRelayers(down, "https://x.test/api", 1, SELF), null);
});

test("heartbeat text matches the API and is signed over sorted chain ids", async () => {
  const acct = privateKeyToAccount(`0x${"11".repeat(32)}`);
  assert.equal(
    heartbeatMessage("0xAbC0000000000000000000000000000000000001", [1, 4663], 1800000000),
    "Nullpools relayer heartbeat\naddress: 0xabc0000000000000000000000000000000000001\nchains: 1,4663\ntime: 1800000000",
  );
  const hb = await buildHeartbeat(acct, [4663, 1, 1], 1_800_000_000_000);
  assert.deepEqual(hb.chainIds, [1, 4663]);
  assert.equal(hb.timestamp, 1_800_000_000);
  assert.match(hb.signature, /^0x[0-9a-f]{130}$/);
});
