import { bytesToHex, hexToBytes, type Account, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import type { OrderKind } from "./ledgerCodec";
import { prepareKeyBlob } from "./prepareKey";
import type { PriceSource } from "./prices";
import { vaultAbi } from "./vaultAbi";

const NATIVE: Address = "0x0000000000000000000000000000000000000000";
const EMPTY: Hex = "0x";

/** An order as served by GET /orders. All numbers are decimal strings. */
export interface FeedOrder {
  id: Hex;
  kind: OrderKind;
  chainId: number;
  vault: Address;
  account: Hex;
  publicKey: Hex;
  signature: Hex;
  order: Record<string, string>;
  route: { target: Address; data: Hex } | null;
  deadline: number;
}

export interface RelayerPolicy {
  /** Fee must cover the gas cost (estimate plus a 20% margin) times this factor in basis points (10000 = 100%). The app's fee already adds its own 20%. */
  nativeFeeCoverBps: bigint;
  /** Fixed minimum fee (raw units) per ERC-20. Overrides market pricing for that token. */
  tokenMinFee: Record<string, bigint>;
  /** Take an order whose fee token has no market price. The relayer cannot check that the fee covers gas, so the operator carries that risk. */
  acceptUnpricedTokens: boolean;
  /** Do not submit when the spare deadline is shorter than this many seconds. */
  minSecondsLeft: number;
}

export const defaultPolicy: RelayerPolicy = { nativeFeeCoverBps: 10_000n, tokenMinFee: {}, acceptUnpricedTokens: false, minSecondsLeft: 20 };

export interface Deps {
  pub: PublicClient;
  wallet: WalletClient;
  account: Account;
  vault: Address;
  chainId: number;
  policy: RelayerPolicy;
  /** Market prices for ERC-20 fee tokens. Without it only tokens listed in tokenMinFee are taken. */
  prices?: PriceSource;
  now: () => number;
  log: (msg: string) => void;
}

export type Outcome =
  | { id: Hex; status: "sent"; txHash: Hex }
  | { id: Hex; status: "skipped"; reason: string };

/** Token the relayer fee is paid in. Pool orders name the side with `feeSide`. */
const feeToken = (o: FeedOrder): Address => {
  switch (o.kind) {
    case "withdraw": return o.order.token as Address;
    case "swap":
    case "poolSwap": return o.order.tokenIn as Address;
    default: return (Number(o.order.feeSide) === 0 ? o.order.token0 : o.order.token1) as Address;
  }
};

/** Vault function for each order kind. Swap carries a route; the rest take (order, keyBlob, signature). */
const FUNCTION_OF: Record<Exclude<OrderKind, "swap">, string> = {
  withdraw: "withdraw", poolSwap: "swapPool", createMarket: "createMarket", addLiquidity: "addLiquidity",
  removeLiquidity: "removeLiquidity", claimFees: "claimFees",
};

/** The fee, in raw units of a token, that covers `costWei` of gas at the given USD prices, times cover/10000. Rounded up. */
export function requiredTokenFee(costWei: bigint, nativeUsd: number, tokenUsd: number, tokenDecimals: number, coverBps: bigint): bigint {
  const ratio = BigInt(Math.round((nativeUsd / tokenUsd) * 1e9)); // native coins per token coin, scaled 1e9
  const num = costWei * ratio * 10n ** BigInt(tokenDecimals) * coverBps;
  const den = 10n ** 18n * 10n ** 9n * 10_000n;
  return (num + den - 1n) / den;
}

const skip = (id: Hex, reason: string): Outcome => ({ id, status: "skipped", reason });

/** Simulates then submits one order. Never throws on a bad order: it reports why it was skipped. */
export async function relayOne(d: Deps, o: FeedOrder): Promise<Outcome> {
  if (o.chainId !== d.chainId) return skip(o.id, "other chain");
  if (o.vault.toLowerCase() !== d.vault.toLowerCase()) return skip(o.id, "other vault");
  if (o.deadline - Math.floor(d.now() / 1000) < d.policy.minSecondsLeft) return skip(o.id, "about to expire");
  const restricted = o.order.relayer as Address;
  if (restricted !== NATIVE && restricted.toLowerCase() !== d.account.address.toLowerCase()) return skip(o.id, "reserved for another relayer");

  const account = o.account;
  const nonce = BigInt(o.order.nonce!);
  if (await d.pub.readContract({ address: d.vault, abi: vaultAbi, functionName: "nonceUsed", args: [account, nonce] })) {
    return skip(o.id, "already executed or cancelled");
  }

  const registered = await d.pub.readContract({ address: d.vault, abi: vaultAbi, functionName: "keyOf", args: [account] });
  const keyBlob: Hex = registered === NATIVE ? bytesToHex(prepareKeyBlob(hexToBytes(o.publicKey))) : EMPTY;

  const fee = BigInt(o.order.relayerFee!);
  const base = { address: d.vault, abi: vaultAbi, account: d.account } as const;
  const order = Object.fromEntries(
    Object.entries(o.order).map(([k, v]) => [k, /^\d+$/.test(v) && k !== "account" ? BigInt(v) : v]),
  );

  const request: Record<string, unknown> =
    o.kind === "swap"
      ? ({ ...base, functionName: "swap", args: [order, o.route!.target, o.route!.data, keyBlob, o.signature] })
      : ({ ...base, functionName: FUNCTION_OF[o.kind], args: [order, keyBlob, o.signature] });

  let gas: bigint;
  try {
    gas = await d.pub.estimateContractGas(request as never);
  } catch (e) {
    return skip(o.id, `simulation reverted: ${(e as Error).message.split("\n")[0]}`);
  }
  const gasLimit = (gas * 12n) / 10n;
  const gasPrice = await d.pub.getGasPrice();
  const cost = gasLimit * gasPrice;

  const token = feeToken(o);
  if (token === NATIVE) {
    if (fee * 10_000n < cost * d.policy.nativeFeeCoverBps) return skip(o.id, "fee does not cover gas");
  } else {
    const min = d.policy.tokenMinFee[token.toLowerCase()];
    if (min !== undefined) {
      if (fee < min) return skip(o.id, "fee below this relayer's minimum for the token");
    } else {
      if (!d.prices) return skip(o.id, "fee token not priced by this relayer");
      const [p, n] = await Promise.all([d.prices.usd(token), d.prices.nativeUsd()]);
      // A failed price call says nothing about the token: skip this round and the order is looked at again on the next poll.
      if (p.status === "error" || n.status === "error") return skip(o.id, "price service not answering, will retry");
      if (p.status === "notfound") {
        if (!d.policy.acceptUnpricedTokens) return skip(o.id, "fee token has no market price");
      } else {
        if (n.status !== "ok") return skip(o.id, "native coin has no market price on this chain");
        const need = requiredTokenFee(cost, n.usd, p.usd, await d.prices.decimals(token), d.policy.nativeFeeCoverBps);
        if (fee < need) return skip(o.id, "fee does not cover gas");
      }
    }
  }

  const txHash = await d.wallet.writeContract({ ...request, gas: gasLimit, chain: null } as never);
  d.log(`relayed ${o.kind} ${o.id} -> ${txHash}`);
  return { id: o.id, status: "sent", txHash };
}

export async function fetchOrders(fetchFn: typeof fetch, apiUrl: string, chainId: number, vault: Address): Promise<FeedOrder[]> {
  const res = await fetchFn(`${apiUrl.replace(/\/$/, "")}/orders?chainId=${chainId}&vault=${vault}&limit=100`);
  if (!res.ok) throw new Error(`feed returned ${res.status}`);
  return ((await res.json()) as { orders: FeedOrder[] }).orders;
}

export async function reportTx(fetchFn: typeof fetch, apiUrl: string, id: Hex, txHash: Hex): Promise<void> {
  await fetchFn(`${apiUrl.replace(/\/$/, "")}/orders/${id}/tx`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ txHash }),
  }).catch(() => undefined); // a hint only; the chain is the source of truth
}

/** One polling pass. Orders are handled sequentially so the relayer's nonce never races. */
/** Where orders can also come from: the Starknet ledger. */
export interface OrderSource {
  poll(): Promise<void>;
  open(chainId: number, vault: Address): FeedOrder[];
}

const orderKey = (o: FeedOrder) => `${o.account.toLowerCase()}:${o.order.nonce}`;

/** Orders from the ledger and the HTTP feed, one per account and nonce. Fails only when every source fails. */
export async function collectOrders(d: Deps, fetchFn: typeof fetch, apiUrl: string, ledger?: OrderSource): Promise<FeedOrder[]> {
  const byKey = new Map<string, FeedOrder>();
  const errors: Error[] = [];
  const sources = ledger ? 2 : 1;
  if (ledger) {
    try {
      await ledger.poll();
      for (const o of ledger.open(d.chainId, d.vault)) byKey.set(orderKey(o), o);
    } catch (e) {
      errors.push(e as Error);
    }
  }
  try {
    for (const o of await fetchOrders(fetchFn, apiUrl, d.chainId, d.vault)) if (!byKey.has(orderKey(o))) byKey.set(orderKey(o), o);
  } catch (e) {
    errors.push(e as Error);
  }
  if (errors.length === sources) throw errors[0]!;
  if (errors.length) d.log?.(`one order source failed: ${errors[0]!.message.split("\n")[0]}`);
  return [...byKey.values()];
}

/** Fallback mode: leave an order alone for a while when another relayer is online, so the default relayer only works when needed. */
export interface Fallback {
  /** Seconds to wait on an order while another relayer is ready on this chain. 0 turns the mode off. */
  waitSeconds: number;
  /** When this relayer first saw each order (ms). Owned by the caller, pruned by runOnce. */
  firstSeen: Map<string, number>;
}

/** True when the order should still wait. othersReady is null when the ready list could not be read; then we wait to be safe. */
export function shouldWait(f: Fallback, othersReady: number | null, firstSeenMs: number, nowMs: number): boolean {
  if (f.waitSeconds <= 0) return false;
  if (othersReady === 0) return false;
  return nowMs - firstSeenMs < f.waitSeconds * 1000;
}

/** How many relayers other than `self` are ready on this chain, or null when the API cannot be read. */
export async function otherReadyRelayers(fetchFn: typeof fetch, apiUrl: string, chainId: number, self: Address): Promise<number | null> {
  try {
    const res = await fetchFn(`${apiUrl.replace(/\/$/, "")}/relayers?chainId=${chainId}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { relayers?: Array<{ address: string }> };
    return (body.relayers ?? []).filter((r) => r.address.toLowerCase() !== self.toLowerCase()).length;
  } catch {
    return null;
  }
}

export async function runOnce(d: Deps, fetchFn: typeof fetch, apiUrl: string, ledger?: OrderSource, fallback?: Fallback): Promise<Outcome[]> {
  const orders = await collectOrders(d, fetchFn, apiUrl, ledger);
  const out: Outcome[] = [];
  let others: number | null = 0;
  if (fallback && fallback.waitSeconds > 0) {
    const nowMs = d.now();
    const live = new Set<string>(orders.map((o) => o.id));
    for (const id of fallback.firstSeen.keys()) if (!live.has(id)) fallback.firstSeen.delete(id);
    for (const o of orders) if (!fallback.firstSeen.has(o.id)) fallback.firstSeen.set(o.id, nowMs);
    if (orders.length) others = await otherReadyRelayers(fetchFn, apiUrl, d.chainId, d.account.address);
  }
  for (const o of orders) {
    try {
      if (fallback && shouldWait(fallback, others, fallback.firstSeen.get(o.id) ?? d.now(), d.now())) {
        out.push(skip(o.id, "waiting for another relayer"));
        continue;
      }
      const r = await relayOne(d, o);
      // Only the HTTP feed knows this id; ledger-only orders answer 404, which is fine.
      if (r.status === "sent") await reportTx(fetchFn, apiUrl, o.id, r.txHash).catch(() => undefined);
      out.push(r);
    } catch (e) {
      out.push(skip(o.id, `error: ${(e as Error).message.split("\n")[0]}`));
    }
  }
  return out;
}
