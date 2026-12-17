// A relayer is a process that runs all the time: it polls the order feed for every chain you serve,
// simulates each signed order, and submits it with its own wallet when the fee beats the gas cost.
//
//   RELAYER_PRIVATE_KEY=0x…   wallet that pays gas and receives fees (keep only gas money in it)
//   CHAINS=base,ethereum      ids or chain ids (see src/chains.ts)
//   VAULT_ADDRESS=0x…         the vault (same CREATE2 address on every chain)
//   API_URL=https://…         order feed
//   [LEDGER_ADDRESS=0x…]     Starknet ledger to read orders from (read only, no wallet needed)
//   [STARKNET_RPC_URL=…]    public Starknet RPC (default https://starknet-rpc.publicnode.com)
//   [RPC_URL_<chainId>=…]  [TOKEN_MIN_FEE='{"0xtoken":"50000"}']  [POLL_SECONDS=5]
//   [FALLBACK_WAIT_SECONDS=45]  default-relayer mode: while another relayer is ready on a chain, leave each order alone this long first
//   [HEARTBEAT=0]  do not tell the API this relayer is online (it is on by default)
//   [ACCEPT_UNPRICED_TOKENS=1]  also take orders paid in a token with no market price (you carry the gas risk)
//
// Public RPC endpoints are used for every EVM chain. The key is read from the environment only.
import { createPublicClient, createWalletClient, formatEther, http, isAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { resolveChains, type RelayerChain } from "./chains";
import { priceBook } from "./prices";
import { buildHeartbeat, sendHeartbeat } from "./heartbeat";
import { defaultPolicy, runOnce, type Fallback } from "./relayer";
import { LedgerReader } from "./starknetFeed";

const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};

const key = env("RELAYER_PRIVATE_KEY");
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("RELAYER_PRIVATE_KEY must be 0x + 64 hex");
const vault = env("VAULT_ADDRESS");
if (!isAddress(vault)) throw new Error("VAULT_ADDRESS is not an address");
const apiUrl = env("API_URL");
const ledgerAddress = process.env.LEDGER_ADDRESS;
if (ledgerAddress && !/^0x[0-9a-fA-F]{1,64}$/.test(ledgerAddress)) throw new Error("LEDGER_ADDRESS is not a Starknet address");
const ledger = ledgerAddress
  ? new LedgerReader(fetch, {
      rpcUrl: process.env.STARKNET_RPC_URL ?? "https://starknet-rpc.publicnode.com",
      ledger: ledgerAddress,
      lookbackBlocks: Number(process.env.LEDGER_LOOKBACK_BLOCKS ?? 30_000),
    })
  : undefined;
const poll = Math.max(2, Number(process.env.POLL_SECONDS ?? 5));
const chains = resolveChains(env("CHAINS"), process.env);
const tokenMinFee = Object.fromEntries(
  Object.entries(JSON.parse(process.env.TOKEN_MIN_FEE ?? "{}") as Record<string, string>).map(([t, v]) => [t.toLowerCase(), BigInt(v)]),
);
const acceptUnpricedTokens = process.env.ACCEPT_UNPRICED_TOKENS === "1";
const account = privateKeyToAccount(key as `0x${string}`);
const fallbackWait = Math.max(0, Number(process.env.FALLBACK_WAIT_SECONDS ?? 0));
if (!Number.isFinite(fallbackWait)) throw new Error("FALLBACK_WAIT_SECONDS must be a number");
const heartbeatOn = process.env.HEARTBEAT !== "0";
/** Chain ids this process is serving right now (RPC answers and the vault exists there). */
const serving = new Set<number>();
const log = (chain: string, m: string) => console.log(new Date().toISOString(), `[${chain}]`, m);

async function serve(chain: RelayerChain): Promise<void> {
  const pub = createPublicClient({ transport: http(chain.rpcUrl) });
  const wallet = createWalletClient({ account, transport: http(chain.rpcUrl) });
  const actual = await pub.getChainId();
  if (actual !== chain.chainId) throw new Error(`${chain.name}: RPC is chain ${actual}, expected ${chain.chainId}`);
  const balance = await pub.getBalance({ address: account.address });
  log(chain.name, `serving, gas balance ${formatEther(balance)}`);
  // Chains where the vault is not deployed yet have no orders; wait quietly and start when it appears.
  let lastWarn = 0;
  while ((await pub.getCode({ address: vault as Address })) === undefined) {
    if (Date.now() - lastWarn > 600_000) {
      log(chain.name, "vault is not deployed on this chain yet, waiting");
      lastWarn = Date.now();
    }
    await new Promise((r) => setTimeout(r, 60_000));
  }
  const fallback: Fallback = { waitSeconds: fallbackWait, firstSeen: new Map() };
  serving.add(chain.chainId);
  const deps = {
    pub, wallet, account, vault: vault as Address, chainId: chain.chainId,
    policy: { ...defaultPolicy, tokenMinFee, acceptUnpricedTokens }, prices: priceBook({ fetchFn: fetch, pub, chainKey: chain.id, chainId: chain.chainId }), now: Date.now, log: (m: string) => log(chain.name, m),
  };
  try {
    for (;;) {
      try {
        for (const r of await runOnce(deps, fetch, apiUrl, ledger, fallback)) {
          if (r.status === "skipped" && !/other chain|other vault|waiting for another relayer/.test(r.reason)) log(chain.name, `skip ${r.id}: ${r.reason}`);
        }
      } catch (e) {
        log(chain.name, `poll failed: ${(e as Error).message.split("\n")[0]}`);
      }
      await new Promise((r) => setTimeout(r, poll * 1000));
    }
  } finally {
    serving.delete(chain.chainId);
  }
}

// Tell the API which chains this relayer serves, every 20 seconds, signed with the relayer key.
async function heartbeatLoop(): Promise<never> {
  for (;;) {
    if (serving.size) await sendHeartbeat(fetch, apiUrl, await buildHeartbeat(account, [...serving], Date.now()));
    await new Promise((r) => setTimeout(r, 20_000));
  }
}

console.log(`relayer ${account.address} serving ${chains.map((c) => c.name).join(", ")}; vault ${vault}; orders from ${ledger ? "the Starknet ledger and " : ""}the HTTP feed`);
if (fallbackWait > 0) console.log(`fallback mode: waits ${fallbackWait}s on an order while another relayer is ready on that chain`);
if (heartbeatOn) void heartbeatLoop();
// One independent loop per chain: a stalled RPC on one chain never blocks the others.
await Promise.all(
  chains.map(async (c) => {
    for (;;) {
      try {
        await serve(c);
      } catch (e) {
        log(c.name, `stopped: ${(e as Error).message.split("\n")[0]}; retrying in 30s`);
        await new Promise((r) => setTimeout(r, 30_000));
      }
    }
  }),
);
