import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveChains } from "../src/chains";

test("resolves ids and chain ids, dedupes, applies RPC overrides", () => {
  const out = resolveChains("base, 1,BASE", { RPC_URL_8453: "https://example.test" });
  assert.deepEqual(out.map((c) => c.chainId), [8453, 1]);
  assert.equal(out[0]!.rpcUrl, "https://example.test");
});
test("rejects unknown and empty", () => {
  assert.throws(() => resolveChains("nope"), /Unknown chain/);
  assert.throws(() => resolveChains(" , "), /empty/);
});

test("the chain list has no duplicate ids or chain ids and only public https endpoints", async () => {
  const { relayerChains } = await import("../src/chains");
  assert.ok(relayerChains.length >= 39);
  assert.equal(new Set(relayerChains.map((c) => c.id)).size, relayerChains.length);
  assert.equal(new Set(relayerChains.map((c) => c.chainId)).size, relayerChains.length);
  for (const c of relayerChains) assert.match(c.rpcUrl, /^https:\/\/[^?]*$/, c.id);
});
