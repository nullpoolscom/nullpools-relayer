# Nullpools relayer

A relayer runs 24/7. It watches the signed-order feed, simulates every order, and submits the
transaction with its own wallet when the signed fee is worth more than the gas. Users sign orders
with ML-DSA; the relayer never signs on their behalf and never holds their funds.

```
cp .env.example .env     # fill RELAYER_PRIVATE_KEY, CHAINS, VAULT_ADDRESS, API_URL
pnpm install
set -a; . ./.env; set +a
pnpm start
```

Or with Docker: `docker build -t nullpools-relayer . && docker run -d --restart unless-stopped --env-file .env nullpools-relayer`.

- Fund the wallet with native gas on every chain in `CHAINS`; fees arrive in the same transactions.
- Use a fresh wallet that holds only gas money. The key stays on your server.
- A fee is accepted when it covers the gas cost (the estimate plus a 20% margin). ERC-20 fees are priced from DexScreener and GeckoTerminal, using pairs with at least $5,000 liquidity. If a price service does not answer, the order is looked at again on the next poll. A token with no market price is skipped unless `ACCEPT_UNPRICED_TOKENS=1`; `TOKEN_MIN_FEE` sets a fixed minimum for a token instead.
- Orders reserved for another relayer, expired, already executed, or failing simulation are skipped without sending a transaction.
- The relayer sends a signed heartbeat to the API every 20 seconds, so it shows up in the public list of ready relayers (`GET /relayers`). The heartbeat proves the process holds its key, not that the wallet has gas. Set `HEARTBEAT=0` to stay off the list.
- `FALLBACK_WAIT_SECONDS` turns on fallback mode: while another relayer is ready on a chain, each order waits that many seconds before this relayer takes it, and with no other relayer ready it acts at once. Leave it unset to always act. The team's default relayer runs in this mode.
- A chain where the vault is not deployed yet is skipped quietly and starts by itself when the vault appears.
