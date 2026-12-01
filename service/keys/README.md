# Agent keypairs — `service/keys/`

One file per role, one hex private key per file (0x + 64 hex chars),
file mode 600, **never committed** (see `.gitignore` in this dir):

- `buyer.key` — buyer agent
- `seller.key` — seller agent
- `verifier.key` — verifier agent
- `adapter.key` — local Coordinator adapter (signs receipts)

Create them with FRESH throwaway keypairs, e.g.:

```sh
node -e "const {generatePrivateKey}=require('viem/accounts'); console.log(generatePrivateKey())"
# write the output to keys/<role>.key, then: chmod 600 keys/<role>.key
```

NEVER use a real wallet here — not Danny's agent wallet, not any
wallet holding real funds. For local testing you can also point
`SETTLESAFE_KEYS_DIR` at a `/tmp` directory with dummy keys instead.
