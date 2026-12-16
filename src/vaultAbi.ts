import { parseAbi } from "viem";

export const vaultAbi = parseAbi([
  "struct Withdraw { bytes32 account; address token; uint256 amount; address to; uint256 relayerFee; address relayer; uint256 nonce; uint256 deadline; }",
  "struct Swap { bytes32 account; address tokenIn; address tokenOut; uint256 amountIn; uint256 minOut; bytes32 routeHash; uint256 relayerFee; address relayer; uint256 nonce; uint256 deadline; }",
  "struct CreateMarket { bytes32 account; address token0; address token1; uint256 amount0; uint256 amount1; uint8 feeSide; uint256 relayerFee; address relayer; uint256 nonce; uint256 deadline; }",
  "struct AddLiquidity { bytes32 account; address token0; address token1; uint256 amount0Max; uint256 amount1Max; uint256 minShares; uint8 feeSide; uint256 relayerFee; address relayer; uint256 nonce; uint256 deadline; }",
  "struct RemoveLiquidity { bytes32 account; address token0; address token1; uint256 shares; uint256 min0; uint256 min1; uint8 feeSide; uint256 relayerFee; address relayer; uint256 nonce; uint256 deadline; }",
  "struct PoolSwap { bytes32 account; address tokenIn; address tokenOut; uint256 amountIn; uint256 minOut; uint256 relayerFee; address relayer; uint256 nonce; uint256 deadline; }",
  "struct ClaimFees { bytes32 account; address token0; address token1; uint8 feeSide; uint256 relayerFee; address relayer; uint256 nonce; uint256 deadline; }",
  "function withdraw(Withdraw order, bytes keyBlob, bytes signature)",
  "function createMarket(CreateMarket order, bytes keyBlob, bytes signature)",
  "function addLiquidity(AddLiquidity order, bytes keyBlob, bytes signature)",
  "function removeLiquidity(RemoveLiquidity order, bytes keyBlob, bytes signature)",
  "function swapPool(PoolSwap order, bytes keyBlob, bytes signature)",
  "function claimFees(ClaimFees order, bytes keyBlob, bytes signature)",
  "function claimTreasury(address token)",
  "function treasuryOwed(address token) view returns (uint256)",
  "function TREASURY() view returns (address)",
  "function swap(Swap order, address target, bytes data, bytes keyBlob, bytes signature)",
  "function keyOf(bytes32 account) view returns (address)",
  "function nonceUsed(bytes32 account, uint256 nonce) view returns (bool)",
]);
