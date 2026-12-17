import assert from "node:assert/strict";
import { test } from "node:test";
import { priceFromPairs } from "../src/prices";
import { requiredTokenFee } from "../src/relayer";

test("fee in a token covers the gas cost at market prices", () => {
  // 0.001 ETH of gas, ETH $2000, token $1 with 6 decimals: $2 = 2_000_000 units
  assert.equal(requiredTokenFee(10n ** 15n, 2000, 1, 6, 10_000n), 2_000_000n);
  // 18-decimal token worth $0.5: $2 = 4 tokens
  assert.equal(requiredTokenFee(10n ** 15n, 2000, 0.5, 18, 10_000n), 4n * 10n ** 18n);
  // cover factor scales it
  assert.equal(requiredTokenFee(10n ** 15n, 2000, 1, 6, 11_000n), 2_200_000n);
});

test("only a pair with enough liquidity gives a price", () => {
  const t = "0x00000000000000000000000000000000000000aa";
  const thin = [{ baseToken: { address: t }, priceUsd: "9", liquidity: { usd: 800 } }];
  assert.equal(priceFromPairs(thin, t), null);
  const deep = [...thin, { baseToken: { address: t }, priceUsd: "2", liquidity: { usd: 9000 } }];
  assert.equal(priceFromPairs(deep, t), 2);
});
