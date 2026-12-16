// Copy of web/apps/web/src/lib/mldsa/orders.ts. Keep in sync: scripts/check-mldsa-sync.sh
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { bytesToHex, encodeAbiParameters, hexToBytes, keccak256, parseAbiParameters, toBytes, type Address, type Hex } from 'viem';
import { accountIdFor, looksDegenerate, prepareKeyBlob } from './prepareKey';

/** Digests must stay byte-identical to NullpoolsVault.sol. Cross-checked against the contract in evm/test-js/e2e. */
export const ZERO_ADDRESS: Address = '0x0000000000000000000000000000000000000000';

const WITHDRAW_TYPEHASH = keccak256(
  toBytes(
    'Withdraw(uint256 chainId,address vault,bytes32 account,address token,uint256 amount,address to,uint256 relayerFee,address relayer,uint256 nonce,uint256 deadline)',
  ),
);
const SWAP_TYPEHASH = keccak256(
  toBytes(
    'Swap(uint256 chainId,address vault,bytes32 account,address tokenIn,address tokenOut,uint256 amountIn,uint256 minOut,bytes32 routeHash,uint256 relayerFee,address relayer,uint256 nonce,uint256 deadline)',
  ),
);

export interface WithdrawOrder {
  account: Hex;
  token: Address;
  amount: bigint;
  to: Address;
  relayerFee: bigint;
  relayer: Address;
  nonce: bigint;
  deadline: bigint;
}

export interface SwapOrder {
  account: Hex;
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  minOut: bigint;
  routeHash: Hex;
  relayerFee: bigint;
  relayer: Address;
  nonce: bigint;
  deadline: bigint;
}

export function withdrawDigest(chainId: bigint, vault: Address, o: WithdrawOrder): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, uint256, address, bytes32, address, uint256, address, uint256, address, uint256, uint256'),
      [WITHDRAW_TYPEHASH, chainId, vault, o.account, o.token, o.amount, o.to, o.relayerFee, o.relayer, o.nonce, o.deadline],
    ),
  );
}

export function swapDigest(chainId: bigint, vault: Address, o: SwapOrder): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        'bytes32, uint256, address, bytes32, address, address, uint256, uint256, bytes32, uint256, address, uint256, uint256',
      ),
      [SWAP_TYPEHASH, chainId, vault, o.account, o.tokenIn, o.tokenOut, o.amountIn, o.minOut, o.routeHash, o.relayerFee, o.relayer, o.nonce, o.deadline],
    ),
  );
}

/** keccak256(abi.encode(target, data)), the value the user signs as `routeHash`. */
export function routeHashFor(target: Address, data: Hex): Hex {
  return keccak256(encodeAbiParameters(parseAbiParameters('address, bytes'), [target, data]));
}

export function cancelDigest(chainId: bigint, vault: Address, account: Hex, nonce: bigint): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters('string, uint256, address, bytes32, uint256'), ['NullpoolsCancel', chainId, vault, account, nonce]),
  );
}

export interface ShadowAccount {
  /** keccak256 of the prepared key blob; the account id used in the vault on every chain. */
  accountId: Hex;
  publicKey: Uint8Array;
  /** 20,545-byte blob sent with the first action so a relayer can register the key. */
  keyBlob: Hex;
  sign: (digest: Hex) => Hex;
}

/** Derive the account from a 32-byte seed. The seed is the only secret; back it up. */
export function accountFromSeed(seed: Uint8Array): ShadowAccount {
  if (seed.length !== 32) throw new Error('seed must be 32 bytes');
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  if (looksDegenerate(publicKey)) throw new Error('derived key failed the degenerate-key floor');
  return {
    accountId: accountIdFor(publicKey),
    publicKey,
    keyBlob: bytesToHex(prepareKeyBlob(publicKey)),
    sign: (digest) => bytesToHex(ml_dsa44.sign(hexToBytes(digest), secretKey)),
  };
}

export function randomSeed(): Uint8Array {
  const seed = new Uint8Array(32);
  crypto.getRandomValues(seed);
  return seed;
}
