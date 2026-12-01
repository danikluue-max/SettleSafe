# SettleSafe — service (HSP layer + agents)

Milestone escrow over HSP for the HSK Chain Horizon Hackathon, Track 2
(Agent Payments & A2A Settlement). A buyer agent hires a seller agent;
funds lock in escrow under an HSP Payment Mandate **before** work starts;
they release per milestone **only after an independent verifier agent
checks the delivered work**; failed delivery refunds the buyer.

## Honest status — read this first

**This service is HSP-COMPATIBLE, not integrated with a live HSP
Coordinator.** It implements the HSP wire protocol faithfully from the
official HSP Developer Guide (`../hsp-index.mdx`):

- **Intent** — the payer signs an EIP-712 mandate (pay X of token T to
  Y on chain C, requiring capabilities Z).
- **Settlement** — the payer's own wallet broadcasts the ERC-20 transfer
  (zero-custody; no service ever holds funds except the escrow contract,
  which is governed by the mandate + verifier decision).
- **Verification** — a local verifier checks receipt vs mandate +
  pinned adapter address; ACCEPT iff
  `requiredCapabilities ⊆ satisfiedCapabilities`.

What it is **NOT**:

- (a) **Not a live Coordinator integration.** The Coordinator in
  `src/hsp/coordinator.ts` is a **local stub** running on this machine
  (same endpoint shapes as guide §9: `POST /payments`,
  `POST /payments/:id/observe`, `GET /payments/:id`,
  `GET /payments/:id/explain`, `GET /requirements`, `GET /chains`,
  `GET /stats`). It signs observations with a local test key. Every
  response carries `"coordinator": "local-stub (NOT the organizer HSP
  Coordinator)"`. The real Coordinator never existed for us to point
  at — see (b).
- (b) **The organizer's HSP QA is not reachable for us, and we did not
  chase it.** The QA sandbox is **pinned to Ethereum Sepolia** for USDC
  payments (USDC Sepolia `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`;
  HSK testnet is only for gas/deploy), and access is via **IP
  allowlist** (MCP `https://mcp-qa.hashkeymerchant.com/`). That path is
  closed to this build: the sandbox egress IP rotates on every request
  (two consecutive requests showed two different IPv6 addresses), so
  no stable IP exists to allowlist; `mcp-qa` returns HTTP 403
  Cloudflare-blocked from this sandbox; and other Track 2 teams asking
  for allowlisting in the DoraHacks Q&A since 23 Nov have received
  **zero replies**. If credentials / an allowlist ever arrive, the
  swap is one file: `src/hsp/adapter.ts` (`HSP_ADAPTER=real`).
- (c) **The demo token is mock USDC deployed by the team** on chain
  133 (6 decimals, EIP-3009). The real testnet USDC
  (`0x8FE3…F53c6`) also exists on chain 133, but the demo uses our
  own mock so the escrow flow is fully self-contained. Nothing here
  claims to be real USDC.
- (d) **The real HSP QA is Sepolia-pinned** (see (b)) — the HSK-side
  demo deliberately does not pretend otherwise.

## Chain — one place to change it

All chain values live in `src/config.ts` (`getChainConfig()`):
chainId, RPC URL, explorer, faucet, token. Every module reads from
there; nothing else hardcodes a chain or token.

| | Chain 133 (target — corrected 1 Dec 2026) |
|---|---|---|
| Explorer | https://testnet-explorer.hskchain.net/ |
| Faucet | https://faucet.hsk.xyz/faucet (1 tHSK/addr/24h; observed drip 0.1 tHSK) |
| RPC | https://testnet.hsk.xyz (verified live, chainId 0x85) |
| USDC | `0x8FE3…F53c6` (verified live) — demo uses self-deployed mock USDC |

CORRECTION 1 Dec 2026: earlier docs named a second testnet, chain
230315. That was WRONG — the official docs list only chain 133 as
the HSK testnet (confirmed by admin Ray Yoon + live eth_chainId
check). All 230315 references have been removed from the live code.
**Never point this at mainnet (177)** without Danny's explicit approval.

## Layout

```
service/
  src/
    config.ts            # THE chain/token/address config (getChainConfig)
    keys.ts              # keypair loading from service/keys/ (mode 600)
    escrow.ts            # MilestoneEscrow + ReceiptRegistry viem client
    hsp/
      mandate.ts         # EIP-712 mandate struct + signing (guide §5)
      coordinator.ts     # local Coordinator stub (guide §9 endpoints)
      coordinator-server.ts  # `npm run coordinator` entry
      verifier.ts        # local HSPVerifier-equivalent (guide §6, §10)
      adapter.ts         # HspAdapter: Local (now) / Real (stub, later)
    agents/
      buyer.ts           # hire intent → mandate → fund escrow → watch
      seller.ts          # deterministic deliverable → deliveryHash
      verifier.ts        # INDEPENDENT delivery checks → ACCEPT/REJECT
      common.ts          # job-file format + CLI parsing (shared)
    tests/               # node:test unit tests (no chain needed)
    run-demo.ts          # end-to-end demo (a) happy path (b) failure path
  keys/                  # agent keypairs (NOT committed; see keys/README.md)
```

Contract interface (DESIGN.md §2.1, exact names — **verified against
the real contracts** `contracts/src/*.sol` on 30 Nov ~20:15):
`createJob(buyer, seller, verifier, token, milestones[])`,
`fund(jobId)`, `submitDelivery(jobId, milestoneIdx, deliveryHash)`,
`verify(jobId, milestoneIdx, accept, rationaleHash)`. Two corrections
vs the first draft: (1) `ReceiptRegistry.recordReceipt` takes
`verifierDecision` as **bytes32** (`bytes32("ACCEPT")`) and is
`onlyOwner` = the escrow — the escrow calls it itself inside
`verify(ACCEPT)`; the verifier agent only **reads** receipts via
`getReceipt`. (2) The escrow computes its own on-chain
`jobMandateHash(jobId)` = keccak256(jobId, parties, token, total,
chainId) — a **different hash** from the HSP EIP-712 mandateHash
(off-chain paymentId); the registry records the on-chain one.
`refund(jobId, milestoneIdx)` is the deadline-expiry path only.
Deploy requirement: the deployer must call
`escrow.setReceiptRegistry(registry)` once, or every
`verify(ACCEPT)` reverts. Full verified notes: `src/escrow.ts` A1–A7.

## Run

```sh
cd service
npm install
npm run build

# Unit tests (no chain, no keys needed):
npm test

# Local Coordinator stub (its own process, port 8787):
npm run coordinator

# Agents (each its own process; keys in service/keys/):
npm run buyer -- --seller 0x... --verifier 0x... \
  --title "Research note on HSK testnet USDC" \
  --amounts 1000000,1000000 \
  --criteria "Milestone 1: ..." --criteria "Milestone 2: ..." \
  --job jobs/job-1.json
npm run seller -- --job jobs/job-1.json --milestone 0 --out artifacts/job-1-m0.txt
npm run verifier -- --job jobs/job-1.json --milestone 0 \
  --artifact artifacts/job-1-m0.txt --out verdicts/job-1-m0.json

# End-to-end demo (offline by default; writes ../TEST-RESULTS.md):
npm run demo
# On-chain (only with real addresses + working RPC):
npm run demo:onchain
```

Test keys for local runs (throwaway, `/tmp` only — never commit):

```sh
mkdir -p /tmp/settlesafe-keys
for r in buyer seller verifier adapter; do
  node -e "const {generatePrivateKey}=require('viem/accounts'); console.log(generatePrivateKey())" > /tmp/settlesafe-keys/$r.key
  chmod 600 /tmp/settlesafe-keys/$r.key
done
SETTLESAFE_KEYS_DIR=/tmp/settlesafe-keys npm run demo
```

## Web UI (conversational, live on-chain)

```sh
# terminal 1 — local HSP Coordinator stub (the buyer registers mandates here):
npm run coordinator
# terminal 2 — UI server (binds 127.0.0.1:3000, on-chain env preset):
npm run ui
# open http://127.0.0.1:3000
```

Three role tabs share one chat transcript: **Buyer** (hire via chat →
EIP-712 mandate → createJob + fund), **Seller** (submit a delivery
artifact → deliveryHash on-chain), **Verifier** (independent checks →
ACCEPT release / REJECT refund). The dashboard reads **live** chain
state (jobCount / getJob / getMilestone / getReceipt / balances via
viem, polled every 6s) — no hardcoded statuses. Implementation:
`src/ui-server.ts` + static `ui/` (vanilla JS, no CDN, no build step).
Local demo only: binds 127.0.0.1, signs with the throwaway test keys,
never mainnet. UI end-to-end proven on-chain 1 Dec 2026 (see
`../TEST-RESULTS.md` §UI): job #4 happy path SETTLED, job #5
garbage → REJECT → REFUNDED, both driven through the UI's own API.

## Offline vs on-chain

- **Offline (default):** no contract addresses yet, so the agents write
  the signed mandate + job/artifact/verdict files and log every
  on-chain step as `OFFLINE — deferred`. The demo still runs the full
  HSP flow (mandate → register → observe → verify → explain) against
  the local Coordinator, and the verifier still ACCEPTs/REJECTs real
  artifacts. Nothing fakes a tx hash.
- **On-chain:** set `SETTLESAFE_ONCHAIN=1` with real
  `MILESTONE_ESCROW_ADDRESS` / `RECEIPT_REGISTRY_ADDRESS` /
  `MOCK_USDC_ADDRESS` (env or `src/config.ts`) and the working 133
  RPC (`https://testnet.hsk.xyz`). Then the same commands broadcast
  real transactions and `TEST-RESULTS.md` records real tx hashes.

## What is still waiting

1. ~~Contract deployment on 230315~~ — DONE 1 Dec 2026 on chain 133
   (see `contracts/DEPLOYED-133.md`).
2. Organizer HSP credentials / allowlist (not expected — see (b) above).
3. ~~UI~~ — DONE 1 Dec 2026 (`src/ui-server.ts` + `ui/`; run
   `npm run coordinator` + `npm run ui`, open http://127.0.0.1:3000).
4. Demo video + DoraHacks BUIDL draft (deadline 3 Dec 11:00 WIB).
