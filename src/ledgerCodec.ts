// Copy of web/apps/web/src/lib/starknet/ledgerCodec.ts. Keep in sync: scripts/check-mldsa-sync.sh
import { bytesToHex, getAddress, hexToBytes, keccak256, toBytes, type Address, type Hex } from 'viem';

/**
 * Wire format of the Starknet ledger (see starknet-ledger/src/ledger.cairo). Pure functions, no network.
 * Cairo serializes a ByteArray as: number of full 31-byte words, the words, the pending word, its length.
 */
const MASK_250 = (1n << 250n) - 1n;
const MASK_128 = (1n << 128n) - 1n;
const WORD = 31;

export const felt = (v: bigint): string => `0x${v.toString(16)}`;

/** Starknet selector: keccak256 of the name, truncated to 250 bits. */
export const selectorOf = (name: string): string => felt(BigInt(keccak256(toBytes(name))) & MASK_250);

export const u256Felts = (v: bigint): string[] => [felt(v & MASK_128), felt(v >> 128n)];
const u256Of = (low: string, high: string): bigint => BigInt(low) | (BigInt(high) << 128n);

const bigOf = (bytes: Uint8Array): bigint => (bytes.length === 0 ? 0n : BigInt(bytesToHex(bytes)));

export function byteArrayFelts(bytes: Uint8Array): string[] {
  const full = Math.floor(bytes.length / WORD);
  const out = [felt(BigInt(full))];
  for (let i = 0; i < full; i++) out.push(felt(bigOf(bytes.subarray(i * WORD, (i + 1) * WORD))));
  const pending = bytes.subarray(full * WORD);
  out.push(felt(bigOf(pending)), felt(BigInt(pending.length)));
  return out;
}

const be = (value: bigint, length: number): Uint8Array => {
  const out = new Uint8Array(length);
  let v = value;
  for (let i = length - 1; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  if (v !== 0n) throw new Error('byte array word does not fit');
  return out;
};

export function parseByteArray(felts: readonly string[], at: number): { bytes: Uint8Array; next: number } {
  const need = (i: number): string => {
    const f = felts[i];
    if (f === undefined) throw new Error('event data is too short');
    return f;
  };
  const count = Number(BigInt(need(at)));
  if (!Number.isSafeInteger(count) || count < 0 || count > 4096) throw new Error('byte array is too long');
  const parts: Uint8Array[] = [];
  for (let i = 0; i < count; i++) parts.push(be(BigInt(need(at + 1 + i)), WORD));
  const pendingLen = Number(BigInt(need(at + 2 + count)));
  if (pendingLen >= WORD) throw new Error('bad pending word length');
  parts.push(be(BigInt(need(at + 1 + count)), pendingLen));
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  return { bytes, next: at + 3 + count };
}

/** The same object the HTTP feed accepts (see toFeedBody). */
export type OrderKind = 'withdraw' | 'swap' | 'poolSwap' | 'createMarket' | 'addLiquidity' | 'removeLiquidity' | 'claimFees';

export interface OrderBody {
  kind: OrderKind;
  chainId: number;
  vault: Address;
  publicKey: Hex;
  signature: Hex;
  order: Record<string, string>;
  route?: { target: Address; data: Hex };
}

/** Must match the KIND_* constants in starknet-ledger/src/ledger.cairo. */
const KIND_CODE: Record<OrderKind, bigint> = { withdraw: 0n, swap: 1n, poolSwap: 2n, createMarket: 3n, addLiquidity: 4n, removeLiquidity: 5n, claimFees: 6n };
const KIND_BY_CODE: OrderKind[] = ['withdraw', 'swap', 'poolSwap', 'createMarket', 'addLiquidity', 'removeLiquidity', 'claimFees'];
const utf8 = (s: string) => new TextEncoder().encode(s);

/** Calldata for `submit_order`. Throws when the order would not fit in one Starknet event. */
export function submitOrderCalldata(b: OrderBody): string[] {
  const order = utf8(JSON.stringify(b.order));
  const route = b.route ? new Uint8Array([...hexToBytes(b.route.target), ...hexToBytes(b.route.data)]) : new Uint8Array();
  if (order.length > 900) throw new Error('The order is too large for the ledger.');
  if (route.length > 3000) throw new Error('The swap route is too large for the ledger. Use the relayer feed instead.');
  return [
    ...u256Felts(BigInt(b.order.account!)),
    felt(BigInt(b.chainId)),
    felt(BigInt(b.vault)),
    felt(KIND_CODE[b.kind]),
    ...u256Felts(BigInt(b.order.nonce!)),
    felt(BigInt(b.order.deadline!)),
    ...byteArrayFelts(order),
    ...byteArrayFelts(route),
    ...byteArrayFelts(hexToBytes(b.publicKey)),
    ...byteArrayFelts(hexToBytes(b.signature)),
  ];
}

export function cancelOrderCalldata(p: { account: Hex; chainId: number; nonce: bigint; signature: Hex }): string[] {
  return [...u256Felts(BigInt(p.account)), felt(BigInt(p.chainId)), ...u256Felts(p.nonce), ...byteArrayFelts(hexToBytes(p.signature))];
}

export interface RawEvent {
  keys: readonly string[];
  data: readonly string[];
}

export const EVENT_SELECTORS = {
  OrderSubmitted: selectorOf('OrderSubmitted'),
  OrderCancelled: selectorOf('OrderCancelled'),
  AccountRegistered: selectorOf('AccountRegistered'),
} as const;

const idHex = (v: bigint): Hex => `0x${v.toString(16).padStart(64, '0')}`;
const addressOf = (f: string): Address => getAddress(`0x${BigInt(f).toString(16).padStart(40, '0')}`);

function expectKeys(e: RawEvent, selector: string): void {
  const first = e.keys[0];
  if (first === undefined || BigInt(first) !== BigInt(selector)) throw new Error('not the expected event');
}

export interface LedgerOrder {
  /** Unique per order: the hash of its signature. */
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

export function parseOrderSubmitted(e: RawEvent): LedgerOrder {
  expectKeys(e, EVENT_SELECTORS.OrderSubmitted);
  const [, accLow, accHigh, chain] = e.keys;
  const d = e.data;
  if (accLow === undefined || accHigh === undefined || chain === undefined || d.length < 5) throw new Error('malformed OrderSubmitted event');
  const kindCode = Number(BigInt(d[1]!));
  const kind = KIND_BY_CODE[kindCode];
  if (kind === undefined) throw new Error('unknown order kind');
  let at = 5; // vault, kind, nonce(2), deadline
  const orderBytes = parseByteArray(d, at); at = orderBytes.next;
  const routeBytes = parseByteArray(d, at); at = routeBytes.next;
  const pk = parseByteArray(d, at); at = pk.next;
  const sig = parseByteArray(d, at);
  const order = JSON.parse(new TextDecoder().decode(orderBytes.bytes)) as Record<string, string>;
  const r = routeBytes.bytes;
  const signature = bytesToHex(sig.bytes);
  return {
    id: keccak256(signature),
    kind,
    chainId: Number(BigInt(chain)),
    vault: addressOf(d[0]!),
    account: idHex(u256Of(accLow, accHigh)),
    publicKey: bytesToHex(pk.bytes),
    signature,
    order,
    route: r.length > 20 ? { target: getAddress(bytesToHex(r.subarray(0, 20))), data: bytesToHex(r.subarray(20)) } : null,
    deadline: Number(BigInt(d[4]!)),
  };
}

export interface LedgerCancel {
  account: Hex;
  chainId: number;
  nonce: bigint;
  signature: Hex;
}

export function parseOrderCancelled(e: RawEvent): LedgerCancel {
  expectKeys(e, EVENT_SELECTORS.OrderCancelled);
  const [, accLow, accHigh, chain] = e.keys;
  if (accLow === undefined || accHigh === undefined || chain === undefined || e.data.length < 5) throw new Error('malformed OrderCancelled event');
  return {
    account: idHex(u256Of(accLow, accHigh)),
    chainId: Number(BigInt(chain)),
    nonce: u256Of(e.data[0]!, e.data[1]!),
    signature: bytesToHex(parseByteArray(e.data, 2).bytes),
  };
}
