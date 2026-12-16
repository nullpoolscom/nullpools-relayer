import { readFileSync } from "node:fs";

/** Chains the relayer can serve. All RPCs are public endpoints; override per chain with RPC_URL_<chainId>. */
export interface RelayerChain {
  id: string;
  name: string;
  chainId: number;
  rpcUrl: string;
}

interface RegistryEntry { id: string; name: string; chainId: number; rpc: string }

// The same chain list the web app uses (chains.json, public RPC endpoints only). Override one with RPC_URL_<chainId>.
const registry = JSON.parse(readFileSync(new URL("./chains.json", import.meta.url), "utf8")) as RegistryEntry[];

export const relayerChains: readonly RelayerChain[] = registry.map((c) => ({ id: c.id, name: c.name, chainId: c.chainId, rpcUrl: c.rpc }));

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
