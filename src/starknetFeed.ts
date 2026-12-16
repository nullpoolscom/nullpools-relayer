// Reads signed orders from the Starknet ledger through a public RPC. Needs no Starknet wallet and no gas.
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { hexToBytes, type Address, type Hex } from "viem";
import { EVENT_SELECTORS, parseOrderCancelled, parseOrderSubmitted, type LedgerCancel, type LedgerOrder, type RawEvent } from "./ledgerCodec";
import {
  addLiquidityDigest, cancelDigest, claimFeesDigest, createMarketDigest, poolSwapDigest, removeLiquidityDigest, swapDigest, withdrawDigest,
} from "./orders";
import { accountIdFor, looksDegenerate } from "./prepareKey";
import type { FeedOrder } from "./relayer";

export interface LedgerConfig {
  rpcUrl: string;
  /** Ledger contract address on Starknet. */
  ledger: string;
  /** How far back to read on start, in blocks. Orders live at most a week. */
  lookbackBlocks: number;
}

interface ChainEvent extends RawEvent {
  block_number?: number;
}

async function rpc<T>(fetchFn: typeof fetch, url: string, method: string, params: unknown): Promise<T> {
  const res = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!res.ok) throw new Error(`Starknet RPC returned ${res.status}`);
  const body = (await res.json()) as { result?: T; error?: { message?: string } };
  if (body.error || body.result === undefined) throw new Error(`Starknet RPC error: ${body.error?.message ?? "empty result"}`);
  return body.result;
}


/** Checks what the vault will check, so junk posted to the ledger never costs the relayer a simulation. */
export function verifyLedgerOrder(o: LedgerOrder): boolean {
  try {
    const pk = hexToBytes(o.publicKey);
    if (looksDegenerate(pk) || accountIdFor(pk).toLowerCase() !== o.account.toLowerCase()) return false;
    const chainId = BigInt(o.chainId);
    const x = o.order;
    const b = (k: string) => BigInt(x[k]!);
    const tail = { relayerFee: b("relayerFee"), relayer: x.relayer as Address, nonce: b("nonce"), deadline: b("deadline") };
    const side = x.feeSide === undefined ? 0 : Number(b("feeSide"));
    const pair = { token0: x.token0 as Address, token1: x.token1 as Address };
    let digest: Hex;
    switch (o.kind) {
      case "withdraw":
        digest = withdrawDigest(chainId, o.vault, { account: o.account, token: x.token as Address, amount: b("amount"), to: x.to as Address, ...tail });
        break;
      case "swap":
        digest = swapDigest(chainId, o.vault, {
          account: o.account, tokenIn: x.tokenIn as Address, tokenOut: x.tokenOut as Address, amountIn: b("amountIn"),
          minOut: b("minOut"), routeHash: x.routeHash as Hex, ...tail,
        });
        break;
      case "poolSwap":
        digest = poolSwapDigest(chainId, o.vault, { account: o.account, tokenIn: x.tokenIn as Address, tokenOut: x.tokenOut as Address, amountIn: b("amountIn"), minOut: b("minOut"), ...tail });
        break;
      case "createMarket":
        digest = createMarketDigest(chainId, o.vault, { account: o.account, ...pair, amount0: b("amount0"), amount1: b("amount1"), feeSide: side, ...tail });
        break;
      case "addLiquidity":
        digest = addLiquidityDigest(chainId, o.vault, { account: o.account, ...pair, amount0Max: b("amount0Max"), amount1Max: b("amount1Max"), minShares: b("minShares"), feeSide: side, ...tail });
        break;
      case "removeLiquidity":
        digest = removeLiquidityDigest(chainId, o.vault, { account: o.account, ...pair, shares: b("shares"), min0: b("min0"), min1: b("min1"), feeSide: side, ...tail });
        break;
      case "claimFees":
        digest = claimFeesDigest(chainId, o.vault, { account: o.account, ...pair, feeSide: side, ...tail });
        break;
    }
    return ml_dsa44.verify(hexToBytes(o.signature), hexToBytes(digest), pk);
  } catch {
    return false;
  }
}

export function verifyLedgerCancel(c: LedgerCancel, order: LedgerOrder): boolean {
  try {
    const digest = cancelDigest(BigInt(order.chainId), order.vault, order.account, c.nonce);
    return ml_dsa44.verify(hexToBytes(c.signature), hexToBytes(digest), hexToBytes(order.publicKey));
  } catch {
    return false;
  }
}

export class LedgerReader {
  private cursor: number | null = null;
  private orders = new Map<Hex, LedgerOrder>();
  private cancelled = new Set<Hex>();
  private inflight: Promise<void> | null = null;

  constructor(private readonly fetchFn: typeof fetch, private readonly cfg: LedgerConfig, private readonly nowS: () => number = () => Math.floor(Date.now() / 1000)) {}

  private async events(selector: string, from: number): Promise<ChainEvent[]> {
    const out: ChainEvent[] = [];
    let token: string | undefined;
    do {
      const r = await rpc<{ events: ChainEvent[]; continuation_token?: string }>(this.fetchFn, this.cfg.rpcUrl, "starknet_getEvents", {
        filter: { from_block: { block_number: from }, to_block: "latest", address: this.cfg.ledger, keys: [[selector]], chunk_size: 100, ...(token ? { continuation_token: token } : {}) },
      });
      out.push(...r.events);
      token = r.continuation_token;
    } while (token && out.length < 5000);
    return out;
  }

  private async refresh(): Promise<void> {
    if (this.cursor === null) {
      const head = await rpc<number>(this.fetchFn, this.cfg.rpcUrl, "starknet_blockNumber", {});
      this.cursor = Math.max(0, head - this.cfg.lookbackBlocks);
    }
    const from = this.cursor;
    const [submitted, cancels] = await Promise.all([this.events(EVENT_SELECTORS.OrderSubmitted, from), this.events(EVENT_SELECTORS.OrderCancelled, from)]);
    let top = from;
    for (const e of submitted) {
      top = Math.max(top, e.block_number ?? 0);
      try {
        const o = parseOrderSubmitted(e);
        if (!this.orders.has(o.id) && verifyLedgerOrder(o)) this.orders.set(o.id, o);
      } catch { /* malformed event: ignore */ }
    }
    for (const e of cancels) {
      top = Math.max(top, e.block_number ?? 0);
      try {
        const c = parseOrderCancelled(e);
        for (const o of this.orders.values()) {
          if (o.account === c.account && o.chainId === c.chainId && BigInt(o.order.nonce!) === c.nonce && verifyLedgerCancel(c, o)) this.cancelled.add(o.id);
        }
      } catch { /* malformed event: ignore */ }
    }
    this.cursor = top;
    const now = this.nowS();
    for (const [id, o] of this.orders) if (o.deadline < now - 60) { this.orders.delete(id); this.cancelled.delete(id); }
  }

  /** One refresh at a time, shared by every chain loop. */
  poll(): Promise<void> {
    this.inflight ??= this.refresh().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  /** Verified, uncancelled, unexpired orders for one chain and vault, best fee first. */
  open(chainId: number, vault: Address): FeedOrder[] {
    const now = this.nowS();
    return [...this.orders.values()]
      .filter((o) => o.chainId === chainId && o.vault.toLowerCase() === vault.toLowerCase() && !this.cancelled.has(o.id) && o.deadline > now)
      .sort((a, b) => Number(BigInt(b.order.relayerFee!) - BigInt(a.order.relayerFee!)))
      .map(({ id, kind, chainId: c, vault: v, account, publicKey, signature, order, route, deadline }) => ({ id, kind, chainId: c, vault: v, account, publicKey, signature, order, route, deadline }));
  }
}

