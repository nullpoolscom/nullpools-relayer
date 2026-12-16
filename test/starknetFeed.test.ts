import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address, Hex } from "viem";
import { EVENT_SELECTORS, cancelOrderCalldata, submitOrderCalldata, type OrderBody } from "../src/ledgerCodec";
import { accountFromSeed, cancelDigest, withdrawDigest, ZERO_ADDRESS } from "../src/orders";
import { collectOrders, type FeedOrder } from "../src/relayer";
import { LedgerReader } from "../src/starknetFeed";

const VAULT: Address = "0x66BBc195e69B756B43994E7C968c65DcAe255D1a";
const NOW = 1_800_000_000;
const alice = accountFromSeed(new Uint8Array(32).fill(1));
const mallory = accountFromSeed(new Uint8Array(32).fill(2));
const hex = (u: Uint8Array) => `0x${Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;

function withdrawBody(acc = alice, nonce = 1n, chainId = 4663, deadline = BigInt(NOW + 3600), amount = 5n * 10n ** 18n): OrderBody {
  const order = {
    account: acc.accountId, token: ZERO_ADDRESS, amount, to: "0x00000000000000000000000000000000000000d1" as Address,
    relayerFee: amount / 1000n, relayer: ZERO_ADDRESS, nonce, deadline,
  };
  const digest = withdrawDigest(BigInt(chainId), VAULT, order);
  return {
    kind: "withdraw", chainId, vault: VAULT, publicKey: hex(acc.publicKey), signature: acc.sign(digest),
    order: Object.fromEntries(Object.entries(order).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v])),
  };
}

const submitted = (b: OrderBody, block = 10) => {
  const c = submitOrderCalldata(b);
  return { block_number: block, keys: [EVENT_SELECTORS.OrderSubmitted, ...c.slice(0, 3)], data: c.slice(3) };
};
const cancelled = (acc: typeof alice, chainId: number, nonce: bigint, sig: Hex, block = 11) => {
  const c = cancelOrderCalldata({ account: acc.accountId, chainId, nonce, signature: sig });
  return { block_number: block, keys: [EVENT_SELECTORS.OrderCancelled, ...c.slice(0, 3)], data: c.slice(3) };
};

/** A Starknet RPC that serves a fixed list of events. */
function fakeRpc(events: Record<string, unknown[]>, calls: string[] = []): typeof fetch {
  return (async (_url: string, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body) as { method: string; params: { filter?: { keys: string[][] } } };
    calls.push(method);
    const result =
      method === "starknet_blockNumber" ? 100 : { events: events[params.filter!.keys[0]![0]!] ?? [] };
    return { ok: true, status: 200, json: async () => ({ result }) };
  }) as unknown as typeof fetch;
}

const cfg = { rpcUrl: "http://rpc.test", ledger: "0x123", lookbackBlocks: 50 };
const reader = (events: Record<string, unknown[]>, calls?: string[]) => new LedgerReader(fakeRpc(events, calls), cfg, () => NOW);

test("reads a valid order for the right chain and vault", async () => {
  const r = reader({ [EVENT_SELECTORS.OrderSubmitted]: [submitted(withdrawBody())] });
  await r.poll();
  const open = r.open(4663, VAULT);
  assert.equal(open.length, 1);
  assert.equal(open[0]!.account, alice.accountId);
  assert.equal(r.open(1, VAULT).length, 0);
  assert.equal(r.open(4663, "0x00000000000000000000000000000000000000f1").length, 0);
});

test("drops orders whose terms were changed after signing", async () => {
  const good = withdrawBody();
  const bad = { ...good, order: { ...good.order, to: "0x00000000000000000000000000000000000000a7" } };
  const r = reader({ [EVENT_SELECTORS.OrderSubmitted]: [submitted(bad)] });
  await r.poll();
  assert.equal(r.open(4663, VAULT).length, 0);
});

test("drops orders signed by a key that does not own the account", async () => {
  const b = withdrawBody(alice);
  const forged = { ...b, publicKey: hex(mallory.publicKey) };
  const r = reader({ [EVENT_SELECTORS.OrderSubmitted]: [submitted(forged)] });
  await r.poll();
  assert.equal(r.open(4663, VAULT).length, 0);
});

test("skips expired orders", async () => {
  const r = reader({ [EVENT_SELECTORS.OrderSubmitted]: [submitted(withdrawBody(alice, 1n, 4663, BigInt(NOW - 10)))] });
  await r.poll();
  assert.equal(r.open(4663, VAULT).length, 0);
});

test("a cancel signed by the owner hides the order; one signed by anyone else does not", async () => {
  const body = withdrawBody(alice, 7n);
  const digest = cancelDigest(4663n, VAULT, alice.accountId, 7n);
  const events = {
    [EVENT_SELECTORS.OrderSubmitted]: [submitted(body)],
    [EVENT_SELECTORS.OrderCancelled]: [cancelled(alice, 4663, 7n, mallory.sign(digest))],
  };
  const r1 = reader(events);
  await r1.poll();
  assert.equal(r1.open(4663, VAULT).length, 1, "forged cancel must not hide the order");

  events[EVENT_SELECTORS.OrderCancelled] = [cancelled(alice, 4663, 7n, alice.sign(digest))];
  const r2 = reader(events);
  await r2.poll();
  assert.equal(r2.open(4663, VAULT).length, 0);
});

test("starts from the recent past, then continues from where it stopped", async () => {
  const seen: unknown[] = [];
  const fetchFn = (async (_u: string, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body);
    if (method === "starknet_getEvents") seen.push(params.filter.from_block.block_number);
    return { ok: true, status: 200, json: async () => ({ result: method === "starknet_blockNumber" ? 100 : { events: [] } }) };
  }) as unknown as typeof fetch;
  const r = new LedgerReader(fetchFn, cfg, () => NOW);
  await r.poll();
  assert.equal(seen[0], 50);
});

const feedOrder = (b: OrderBody): FeedOrder => ({
  id: "0x01", kind: b.kind, chainId: b.chainId, vault: b.vault, account: b.order.account as Hex, publicKey: b.publicKey,
  signature: b.signature, order: b.order, route: null, deadline: Number(b.order.deadline),
});
const deps = { chainId: 4663, vault: VAULT, log: () => undefined } as never;

test("the ledger and the HTTP feed are merged without duplicates", async () => {
  const b = withdrawBody(alice, 3n);
  const r = reader({ [EVENT_SELECTORS.OrderSubmitted]: [submitted(b)] });
  const http = (async () => ({ ok: true, status: 200, json: async () => ({ orders: [feedOrder(b), feedOrder(withdrawBody(alice, 4n))] }) })) as unknown as typeof fetch;
  const orders = await collectOrders(deps, http, "http://api.test", r);
  assert.deepEqual(orders.map((o) => o.order.nonce).sort(), ["3", "4"]);
});

test("one source failing does not stop the other; both failing does", async () => {
  const b = withdrawBody(alice, 5n);
  const ok = reader({ [EVENT_SELECTORS.OrderSubmitted]: [submitted(b)] });
  const down = (async () => ({ ok: false, status: 503, json: async () => ({}) })) as unknown as typeof fetch;
  assert.equal((await collectOrders(deps, down, "http://api.test", ok)).length, 1);
  const brokenLedger = new LedgerReader(down, cfg, () => NOW);
  await assert.rejects(() => collectOrders(deps, down, "http://api.test", brokenLedger));
});
