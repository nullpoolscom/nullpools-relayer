import type { Account, Address, Hex } from "viem";

/** Exact text a relayer signs. The API builds the same string and checks the signature against the address. */
export function heartbeatMessage(address: string, chainIds: readonly number[], timestamp: number): string {
  return `Nullpools relayer heartbeat\naddress: ${address.toLowerCase()}\nchains: ${[...chainIds].join(",")}\ntime: ${timestamp}`;
}

export interface Heartbeat { address: Address; chainIds: number[]; timestamp: number; signature: Hex }

export async function buildHeartbeat(account: Account & { signMessage: NonNullable<Account["signMessage"]> }, chainIds: readonly number[], nowMs: number): Promise<Heartbeat> {
  const ids = [...new Set(chainIds)].sort((a, b) => a - b);
  const timestamp = Math.floor(nowMs / 1000);
  const signature = await account.signMessage({ message: heartbeatMessage(account.address, ids, timestamp) });
  return { address: account.address, chainIds: ids, timestamp, signature };
}

/** Tells the API this relayer is online. A hint for the public "ready relayers" list; failures are ignored. */
export async function sendHeartbeat(fetchFn: typeof fetch, apiUrl: string, hb: Heartbeat): Promise<boolean> {
  try {
    const res = await fetchFn(`${apiUrl.replace(/\/$/, "")}/relayers/heartbeat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(hb),
    });
    return res.ok;
  } catch {
    return false;
  }
}
