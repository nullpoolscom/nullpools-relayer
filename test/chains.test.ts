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
