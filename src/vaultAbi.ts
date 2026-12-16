import { parseAbi } from "viem";

export const vaultAbi = parseAbi([
  "struct Withdraw { bytes32 account; address token; uint256 amount; address to; uint256 relayerFee; address relayer; uint256 nonce; uint256 deadline; }",
  "struct Swap { bytes32 account; address tokenIn; address tokenOut; uint256 amountIn; uint256 minOut; bytes32 routeHash; uint256 relayerFee; address relayer; uint256 nonce; uint256 deadline; }",
  "function withdraw(Withdraw order, bytes keyBlob, bytes signature)",
  "function swap(Swap order, address target, bytes data, bytes keyBlob, bytes signature)",
  "function keyOf(bytes32 account) view returns (address)",
  "function nonceUsed(bytes32 account, uint256 nonce) view returns (bool)",
]);
