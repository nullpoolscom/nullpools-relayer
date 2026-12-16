/** Chains the relayer can serve. All RPCs are public endpoints; override per chain with RPC_URL_<chainId>. */
export interface RelayerChain {
  id: string;
  name: string;
  chainId: number;
  rpcUrl: string;
}

export const relayerChains: readonly RelayerChain[] = [
  { id: "robinhood", name: "Robinhood Chain", chainId: 4663, rpcUrl: "https://rpc.mainnet.chain.robinhood.com" },
  { id: "ethereum", name: "Ethereum", chainId: 1, rpcUrl: "https://ethereum-rpc.publicnode.com" },
  { id: "hyperevm", name: "HyperEVM", chainId: 999, rpcUrl: "https://rpc.hyperliquid.xyz/evm" },
  { id: "elysium", name: "Elysium", chainId: 99901, rpcUrl: "https://rpc.elysium.kinetiq.xyz" },
  { id: "bnb", name: "BNB Chain", chainId: 56, rpcUrl: "https://bsc-rpc.publicnode.com" },
  { id: "base", name: "Base", chainId: 8453, rpcUrl: "https://base-rpc.publicnode.com" },
  { id: "polygon", name: "Polygon", chainId: 137, rpcUrl: "https://polygon-bor-rpc.publicnode.com" },
];

/** Resolves "CHAINS=base,1,polygon" (ids, names or chain ids) to chain entries; throws on unknown values. */
export function resolveChains(spec: string, env: Record<string, string | undefined> = {}): RelayerChain[] {
  const out: RelayerChain[] = [];
  for (const raw of spec.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    const found = relayerChains.find((c) => c.id === raw || String(c.chainId) === raw);
    if (!found) throw new Error(`Unknown chain "${raw}". Known: ${relayerChains.map((c) => c.id).join(", ")}`);
    if (!out.some((c) => c.chainId === found.chainId)) {
      out.push({ ...found, rpcUrl: env[`RPC_URL_${found.chainId}`] || found.rpcUrl });
    }
  }
  if (!out.length) throw new Error("CHAINS is empty");
  return out;
}
