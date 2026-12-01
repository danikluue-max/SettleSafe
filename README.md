# SettleSafe — Milestone Escrow for Agent-to-Agent Payments on HSK Chain

**HSK Chain Horizon Series Hackathon, Seoul — Track 2: Agentic Payment with HSP.**

A buyer agent hires a seller agent, funds are locked in escrow under an HSP
Payment Mandate, and payment is released per milestone only after an
independent verifier agent checks the delivered work. Failed delivery refunds
the buyer. Every payment leaves one verifiable on-chain receipt.

## Live on HSK Chain Testnet (chain 133)

| Contract | Address |
|---|---|
| MockUSDC (ERC-20, 6 decimals, EIP-3009) | `0x65409569FA7cdbF5CDceb8462FEc1C0AF5858F36` |
| MilestoneEscrow | `0x52daF1D7bf0F92A35005627aC7aC169b5F2d528e` |
| ReceiptRegistry | `0xFbeFC2a49C838f7e91B7b40Bee96CC3423D5AB02` |

Explorer: https://testnet-explorer.hskchain.net — RPC: https://testnet.hsk.xyz

Demo verified on-chain (1 Dec 2026): happy path **SETTLED** (2 milestones,
verifier ACCEPT 5/5), failure path **REFUNDED** (artifact empty, 4/5 checks
failed). Details in [TEST-RESULTS.md](TEST-RESULTS.md) and
[contracts/DEPLOYED-133.md](contracts/DEPLOYED-133.md).

## How it works

1. **Buyer** agent takes the seller's payment terms, creates an HSP Payment
   Mandate (EIP-712) and funds the escrow.
2. **Seller** agent submits a delivery per milestone.
3. **Verifier** agent independently checks the delivery (5 checks) and
   ACCEPTs or REJECTs it.
4. ACCEPT releases that milestone's payment to the seller and records a
   receipt in `ReceiptRegistry`. REJECT on the final milestone (or past the
   deadline) refunds the buyer.

## Honest integration note

HSP's Coordinator, API key, SDK repository and sandbox faucet are
organizer-issued and none of them is public. The HSP QA sandbox is also
pinned to Ethereum Sepolia and gated by an IP allowlist (our sandbox has a
rotating egress IP, and the organisers confirmed there is no waiver).
So this repo ships an **HSP-compatible adapter** built from the public HSP
guide: EIP-712 mandate → ERC-20 transfer → local verifier, behind a thin
`HspAdapter` interface. The real `@hsp/sdk` drops in as a one-file swap the
moment credentials arrive. On testnet we use a self-deployed mock EIP-3009
USDC because no public faucet distributes the testnet USDC. Nothing here
claims a live Coordinator integration that does not exist.

## Layout

- `contracts/` — Foundry contracts: `MilestoneEscrow`, `ReceiptRegistry`,
  `MockUSDC` (EIP-3009), tests (23/23 pass), deploy script, ABIs.
- `service/` — TypeScript + viem: HSP adapter + local Coordinator stub,
  buyer/seller/verifier agent CLIs, `run-demo.ts`, and a chat-style web UI
  (`service/ui/`, served by `src/ui-server.ts`).
- `RESEARCH.md` / `DESIGN.md` — research evidence and design.
- `TEST-RESULTS.md` — offline + on-chain test evidence.
- `ui-screenshots/` — UI screenshots (buyer / seller / verifier, desktop +
  mobile).

## Run it

```sh
# Contracts
cd contracts && forge install && forge test        # 23/23 pass

# Service (tests)
cd service && npm install && npm test              # 24/24 pass

# Demo (offline simulation)
npm run demo

# Demo on-chain (needs testnet keys in service/keys/ + tHSK)
SETTLESAFE_ONCHAIN=1 npm run demo:onchain

# Web UI (coordinator :8787, UI :3000)
npm run coordinator   # terminal 1
npm run ui            # terminal 2 — open http://127.0.0.1:3000
```

Test keypairs live in `service/keys/` (mode 600, never committed — only
`README.md` + `.gitignore` are in this repo). Create fresh throwaway keypairs
for local runs; never use a real wallet.

## License

MIT — see [LICENSE](LICENSE).
