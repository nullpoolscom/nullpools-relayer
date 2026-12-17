# Nullpools relayer

A relayer submits signed orders to the vault and keeps the fee the user signed. There is no default relayer and nothing to run to take part. There are two ways to relay:

- **From the Feed, with your own wallet.** Open the Feed page in the app. It lists every open order, dry-runs the one you pick, shows the real gas, and sends it from your connected wallet. The fee is paid to the wallet that sends the order, in the order's fee token. If another relayer wins the race, nothing is sent.
- **With this bot.** The same thing, automated and running 24/7. It watches the signed-order feed (the API, and optionally the Starknet ledger), simulates every order, and submits it with its own wallet when the signed fee is worth more than the gas.

Users sign orders with ML-DSA (FIPS 204). The relayer never signs on their behalf and never holds their funds, and it cannot change an order: the vault checks the signature, the fee cap, the nonce and the deadline again.

## Run the bot

```
cp .env.example .env     # fill RELAYER_PRIVATE_KEY, CHAINS, VAULT_ADDRESS, API_URL
pnpm install
set -a; . ./.env; set +a
pnpm start
```

Or with Docker: `docker build -t nullpools-relayer . && docker run -d --restart unless-stopped --env-file .env nullpools-relayer`.

- `CHAINS` lists the chains to serve (for example `robinhood,ethereum,base,bnb`). Fund the wallet with native gas on every one; fees arrive in the same transactions.
- Use a fresh wallet that holds only gas money. The key stays on your server.
- A fee is accepted when it covers the gas cost (the estimate plus a 20% margin). ERC-20 fees are priced from DexScreener and GeckoTerminal, using pairs with at least $5,000 liquidity. If a price service does not answer, the order is looked at again on the next poll. A token with no market price is skipped unless `ACCEPT_UNPRICED_TOKENS=1`; `TOKEN_MIN_FEE` sets a fixed minimum for a token instead.
- Set `LEDGER_ADDRESS` (and optionally `STARKNET_RPC_URL`) to also read orders posted to the Starknet ledger. This needs a public Starknet RPC and no wallet.
- Orders reserved for another relayer, expired, already executed, or failing simulation are skipped without sending a transaction.
- The bot sends a signed heartbeat to the API every 20 seconds, so it shows up in the public list of ready relayers (`GET /relayers`). The heartbeat proves the process holds its key, not that the wallet has gas. Set `HEARTBEAT=0` to stay off the list.
- A chain where the vault is not deployed yet is skipped quietly and starts by itself when the vault appears.

*contract not audited yet, try with small amounts first*
