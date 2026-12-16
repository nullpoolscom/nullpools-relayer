import { bytesToHex, hexToBytes, type Account, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import type { OrderKind } from "./ledgerCodec";
import { prepareKeyBlob } from "./prepareKey";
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
  /** Fee must cover estimated gas cost times this factor (basis points, 11000 = 110%). */
  nativeFeeCoverBps: bigint;
  /** Minimum fee (raw units) per ERC-20. Tokens not listed are skipped: the relayer cannot price them. */
  tokenMinFee: Record<string, bigint>;
  /** Do not submit when the spare deadline is shorter than this many seconds. */
  minSecondsLeft: number;
}

export const defaultPolicy: RelayerPolicy = { nativeFeeCoverBps: 11_000n, tokenMinFee: {}, minSecondsLeft: 20 };

export interface Deps {
  pub: PublicClient;
  wallet: WalletClient;
  account: Account;
  vault: Address;
  chainId: number;
  policy: RelayerPolicy;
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
    if (min === undefined) return skip(o.id, "fee token not priced by this relayer");
    if (fee < min) return skip(o.id, "fee below this relayer's minimum for the token");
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

export async function runOnce(d: Deps, fetchFn: typeof fetch, apiUrl: string, ledger?: OrderSource): Promise<Outcome[]> {
  const orders = await collectOrders(d, fetchFn, apiUrl, ledger);
  const out: Outcome[] = [];
  for (const o of orders) {
    try {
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
