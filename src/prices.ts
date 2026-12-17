import type { Address, PublicClient } from "viem";

/** A pair must hold at least this much liquidity (USD) before its price is trusted. */
export const MIN_PRICE_LIQUIDITY_USD = 5_000;

export type Quote = { status: "ok"; usd: number } | { status: "notfound" } | { status: "error" };

/** What the relayer needs to turn a gas cost into a fee in some token. */
export interface PriceSource {
  usd(token: Address): Promise<Quote>;
  nativeUsd(): Promise<Quote>;
  decimals(token: Address): Promise<number>;
}

const OP_WETH = "0x4200000000000000000000000000000000000006";
/** Wrapped native token per chain id, used to price the native coin. Same list as the web app. */
export const WRAPPED_NATIVE: Record<number, string> = {
  1: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  10: OP_WETH, 8453: OP_WETH, 34443: OP_WETH, 7777777: OP_WETH, 57073: OP_WETH, 130: OP_WETH, 480: OP_WETH, 1868: OP_WETH, 1135: OP_WETH, 4326: OP_WETH,
  42161: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
  56: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
  137: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270",
  43114: "0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7",
  59144: "0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f",
  534352: "0x5300000000000000000000000000000000000004",
  81457: "0x4300000000000000000000000000000000000004",
  4663: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
  143: "0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A",
  146: "0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38",
  999: "0x5555555555555555555555555555555555555555",
  80094: "0x6969696969696969696969696969696969696969",
  9745: "0x6100E367285b01F48D07953803A2d8dCA5D19873",
  5000: "0x78c1b0C915c4FAA5FffA6CAbf0219DA63d7f4cb8",
  1329: "0xE30feDd158A2e3b13e9badaeABaFc5516e95e8C7",
  1116: "0x40375C92d9FAf44d2f9db9Bd9ba41a3317a2404f",
  167000: "0xA51894664A773981C6C112C43ce576f315d5b1B6",
  100: "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d",
  1284: "0xAcc15dC74880C9944775448304B263D191c6077F",
  1285: "0x98878B06940aE243284CA214f92Bb71a2b032B8A",
  99901: "0x5555555555555555555555555555555555555555", // Elysium: HYPE is bridged 1:1 from HyperEVM and priced there as WHYPE
  169: "0x0Dc808adcE2099A9F62AA87D9670745AbA741746",
  252: "0xFC00000000000000000000000000000000000006",
  204: OP_WETH,
  747474: "0xEE7D8BCFb72bC1880D0Cf19822eB0A2e6577aB62",
  25: "0x5C7F8A570d578ED84E63fdFA7b1eE72dEae1AE23",
  1313161554: "0xC9BdeEd33CD01541e1eeD10f90519d2C06Fe3feB",
  14: "0x1D80c49BbBCd1C0911346656B529DF9E5c2F783d",
  42220: "0x471EcE3750Da237f93B8E339c536989b8978a438",
};

/** GeckoTerminal network ids (from its own /networks list). Chains missing here have no second source. */
const GECKO: Record<string, string> = {
  ethereum: "eth", bnb: "bsc", polygon: "polygon_pos", avalanche: "avax", moonriver: "movr", cronos: "cro", aurora: "aurora",
  arbitrum: "arbitrum", celo: "celo", gnosis: "xdai", moonbeam: "glmr", optimism: "optimism", flare: "flare", core: "core",
  mantle: "mantle", linea: "linea", base: "base", opbnb: "opbnb", sei: "sei-network", manta: "manta-pacific", scroll: "scroll",
  mode: "mode", fraxtal: "fraxtal", zora: "zora-network", taiko: "taiko", robinhood: "robinhood", sonic: "sonic",
  hyperevm: "hyperevm", ink: "ink", soneium: "soneium", lisk: "lisk", berachain: "berachain", unichain: "unichain", katana: "katana", plasma: "plasma", monad: "monad", megaeth: "megaeth", worldchain: "world-chain",
};

const num = (v: unknown): number => { const n = typeof v === "string" || typeof v === "number" ? Number(v) : NaN; return Number.isFinite(n) ? n : NaN; };

interface RawPair { baseToken?: { address?: string }; quoteToken?: { address?: string }; priceUsd?: string | null; priceNative?: string | null; liquidity?: { usd?: number | null } | null }

/** Price from the most liquid DexScreener pair with enough liquidity, or null. */
export function priceFromPairs(pairs: readonly RawPair[], token: string): number | null {
  const t = token.toLowerCase();
  const rows = pairs.map((p) => {
    const liq = num(p.liquidity?.usd);
    let price = NaN;
    if (p.baseToken?.address?.toLowerCase() === t) price = num(p.priceUsd);
    else if (p.quoteToken?.address?.toLowerCase() === t) { const u = num(p.priceUsd), n = num(p.priceNative); if (u > 0 && n > 0) price = u / n; }
    return { liq: Number.isFinite(liq) ? liq : 0, price };
  }).sort((a, b) => b.liq - a.liq);
  return rows.find((r) => r.price > 0 && r.liq >= MIN_PRICE_LIQUIDITY_USD)?.price ?? null;
}

const ERC20_DECIMALS = [{ type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] }] as const;

export interface PriceBookOptions { fetchFn: typeof fetch; pub: PublicClient; chainKey: string; chainId: number }

/** Prices from DexScreener, then GeckoTerminal. A source that fails is an error, never "no price". Failures are not cached. */
export function priceBook(o: PriceBookOptions): PriceSource {
  const cache = new Map<string, { at: number; value: Quote }>();
  const dec = new Map<string, number>();
  const dexSlug = o.chainKey === "bnb" ? "bsc" : o.chainKey;

  async function dex(address: string): Promise<Quote> {
    const res = await o.fetchFn(`https://api.dexscreener.com/tokens/v1/${encodeURIComponent(dexSlug)}/${address}`);
    if (res.status === 429 || res.status >= 500) return { status: "error" };
    if (!res.ok) return { status: "notfound" };
    const body = (await res.json()) as unknown;
    if (!Array.isArray(body)) return { status: "notfound" };
    const p = priceFromPairs(body as RawPair[], address);
    return p === null ? { status: "notfound" } : { status: "ok", usd: p };
  }
  async function gecko(network: string, address: string): Promise<Quote> {
    const res = await o.fetchFn(`https://api.geckoterminal.com/api/v2/networks/${encodeURIComponent(network)}/tokens/${address}`, { headers: { accept: "application/json;version=20230302" } });
    if (res.status === 429 || res.status >= 500) return { status: "error" };
    if (!res.ok) return { status: "notfound" };
    const a = ((await res.json().catch(() => null)) as { data?: { attributes?: Record<string, unknown> } } | null)?.data?.attributes;
    const price = num(a?.price_usd), reserve = num(a?.total_reserve_in_usd);
    return price > 0 && reserve >= MIN_PRICE_LIQUIDITY_USD ? { status: "ok", usd: price } : { status: "notfound" };
  }
  async function lookup(address: string): Promise<Quote> {
    const key = address.toLowerCase();
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 120_000) return hit.value;
    const d = await dex(address).catch((): Quote => ({ status: "error" }));
    let result: Quote = d;
    if (d.status !== "ok" && GECKO[o.chainKey]) {
      const g = await gecko(GECKO[o.chainKey]!, address).catch((): Quote => ({ status: "error" }));
      result = g.status === "ok" ? g : d.status === "error" || g.status === "error" ? { status: "error" } : { status: "notfound" };
    }
    if (result.status !== "error") cache.set(key, { at: Date.now(), value: result });
    else if (hit && hit.value.status === "ok") return hit.value;
    return result;
  }
  return {
    usd: (token) => lookup(token),
    nativeUsd: async () => {
      if (o.chainId === 99901) return priceBook({ ...o, chainKey: "hyperevm", chainId: 999 }).nativeUsd();
      const w = WRAPPED_NATIVE[o.chainId];
      return w ? lookup(w) : { status: "notfound" };
    },
    decimals: async (token) => {
      const k = token.toLowerCase();
      const known = dec.get(k);
      if (known !== undefined) return known;
      const d = Number(await o.pub.readContract({ address: token, abi: ERC20_DECIMALS, functionName: "decimals" }));
      dec.set(k, d);
      return d;
    },
  };
}
