import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address, Hex } from "viem";
import { defaultPolicy, relayOne, type Deps, type FeedOrder } from "../src/relayer";
import type { PriceSource, Quote } from "../src/prices";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const TOKEN = "0x00000000000000000000000000000000000000aa" as Address;
const VAULT = "0x00000000000000000000000000000000000000bb" as Address;
const ME = "0x00000000000000000000000000000000000000cc" as Address;

const order = (fee: string): FeedOrder => ({
  id: "0x01" as Hex, kind: "withdraw", chainId: 1, vault: VAULT, account: "0x02" as Hex, publicKey: "0x03" as Hex, signature: "0x04" as Hex,
  order: { relayer: ZERO, nonce: "1", relayerFee: fee, token: TOKEN, amount: "1000000000", to: ME, deadline: "9999999999" },
  route: null, deadline: 9_999_999_999,
});

function deps(prices: PriceSource | undefined, accept = false): Deps {
  const pub = {
    readContract: async ({ functionName }: { functionName: string }) => (functionName === "nonceUsed" ? false : ME), // keyOf: already registered
    estimateContractGas: async () => 1_000_000n,
    getGasPrice: async () => 10n ** 9n, // 1 gwei: 1.2M gas = 0.0012 ETH
  };
  return {
    pub: pub as never, wallet: { writeContract: async () => "0xabc" } as never, account: { address: ME } as never,
    vault: VAULT, chainId: 1, policy: { ...defaultPolicy, acceptUnpricedTokens: accept }, prices, now: () => 0, log: () => undefined,
  };
}
const book = (token: Quote, native: Quote): PriceSource => ({ usd: async () => token, nativeUsd: async () => native, decimals: async () => 6 });

// 0.0012 ETH of gas at $2000 = $2.40 = 2_400_000 units of a $1 token with 6 decimals
test("takes an order whose token fee covers the gas", async () => {
  const r = await relayOne(deps(book({ status: "ok", usd: 1 }, { status: "ok", usd: 2000 })), order("2400000"));
  assert.equal(r.status, "sent");
});
test("skips an order whose token fee is too low", async () => {
  const r = await relayOne(deps(book({ status: "ok", usd: 1 }, { status: "ok", usd: 2000 })), order("2399999"));
  assert.deepEqual([r.status, (r as { reason: string }).reason], ["skipped", "fee does not cover gas"]);
});
test("a price service failure skips the round and never reads as no price", async () => {
  const r = await relayOne(deps(book({ status: "error" }, { status: "ok", usd: 2000 }), true), order("1"));
  assert.match((r as { reason: string }).reason, /will retry/);
});
test("a token with no market price is taken only when the operator allows it", async () => {
  const none = book({ status: "notfound" }, { status: "ok", usd: 2000 });
  assert.match((await relayOne(deps(none), order("1")) as { reason: string }).reason, /no market price/);
  assert.equal((await relayOne(deps(none, true), order("1"))).status, "sent");
});
