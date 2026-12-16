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
- Native-token fees are accepted when they cover gas (110%). ERC-20 fees are accepted only for tokens listed in `TOKEN_MIN_FEE`.
- Orders reserved for another relayer, expired, already executed, or failing simulation are skipped without sending a transaction.
