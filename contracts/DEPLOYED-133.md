# SettleSafe — Deploy Status (chain 133) ✅ DEPLOYED + DEMO PASS

**Date:** 1 Dec 2026 ~08:44–08:49 WIB (UTC+7)
**Status: ✅ DEPLOYED on HSK Chain Testnet (chain 133). On-chain demo PASS (happy path SETTLED, failure path REFUNDED).**

## 0. CORRECTION — chain 230315 was WRONG

The 30 Nov research that targeted chain **230315 was incorrect** (stale/wrong testnet data).
The 30 Nov `DEPLOYED-230315.md` (deleted, replaced by this file) claimed two different
chains existed (explorer on 230315, RPCs on 133) — that reading was a misread.

**Truth, verified live 1 Dec 08:40 WIB by parent (admin Ray Yoon's reply in the
Telegram support group + direct checks):**
- HSK Chain Testnet = **chain ID 133**. Official docs:
  https://docs.hskchain.net/docs/Build-on-HashKey-Chain/network-info
- RPC: **https://testnet.hsk.xyz** — `eth_chainId` = `0x85` (133).
- Explorer: **https://testnet-explorer.hskchain.net** — indexes chain 133
  (the deploy txs below appear in it; block 36428512 hash `0xffcb77af…`
  identical on the official RPC and the explorer proxy).
- Faucet: https://faucet.hsk.xyz (1 tHSK / address / 24h).
- **Never use 230315 again anywhere.**

## 1. Network

| Item | Value |
|---|---|
| Chain | HSK Chain Testnet, chainId **133** (0x85) |
| RPC | https://testnet.hsk.xyz |
| Explorer | https://testnet-explorer.hskchain.net |
| Faucet | https://faucet.hsk.xyz |
| Deployer | `0x2818C3549E669dd83F65A4C3B89a200b6DF6C746` (test key, `service/keys/deployer.key`) |
| Faucet funding | 0.1 tHSK, tx `0x9a389b5c55cfdaeccdfc8b554b05b5a4fda54bc3675c7a385c1869492bbbd81c` (receipt success on 133) |

## 2. Deployed contracts (1 Dec ~08:44 WIB)

Deploy command: `forge script script/Deploy.s.sol --rpc-url https://testnet.hsk.xyz --broadcast`
(all 5 receipts status `0x1`, block `0x22c3440`; total deploy cost 4,900,434 gas ≈ **0.0049 tHSK**)

| Contract | Address | Deploy tx |
|---|---|---|
| MockUSDC (ERC-20, 6 dec, EIP-3009, domain "MockUSDC"/"1") | `0x65409569FA7cdbF5CDceb8462FEc1C0AF5858F36` | `0xa372858f17eb0bb84b999fb08294cf2f83a01c23b1ce486512aa8672e3f1dafb` |
| MilestoneEscrow | `0x52daF1D7bf0F92A35005627aC7aC169b5F2d528e` | `0x70866fa67b6ea0a5b3d0311403a178bf4e3fbce8a2f369394f93f23f28ef83de` |
| ReceiptRegistry | `0xFbeFC2a49C838f7e91B7b40Bee96CC3423D5AB02` | `0x7bcc6edb129ccdb0a96e9d9cc22b496909bd22bd18fb00ab8c03db6977c9bc32` |

Post-deploy wiring (required — without it `verify(ACCEPT)` reverts `RegistryNotSet`):
- `escrow.setReceiptRegistry(registry)` — tx `0x035348ca1f62be4a9947e2b18ac8ad396007b1ad135d5f17fccfc02054e4eae8`
- `mint 1000 mUSDC to buyer` — tx `0x608b3f83b662c33142095c73c68b48c6c94b9e947546bb49f75ae2a8149a7fe8`

Verified by direct reads: code present at all 3 addresses (15,177 / 20,599 / 5,461 bytes);
`escrow.receiptRegistry()` = registry address ✓; buyer mUSDC balance = 1,000,000,000 (1000 mUSDC) ✓.
Explorer (Blockscout) shows the deploy txs — its API v2 indexes chain 133.

Note: per-tx `gasUsed` in the receipts looked odd (MilestoneEscrow CREATE 47,716 gas,
mint 2,322,484 gas) — possible OP-Stack receipt quirk. The deployer's total balance
change matches the 0.0049 tHSK total exactly and all state proofs verified by direct
reads, so deployment validity is unaffected.

## 3. Gas funding for demo agents (1 Dec ~08:45 WIB)

| Agent | Address | Funded | Tx |
|---|---|---|---|
| Buyer | `0x201fC67Da53E62257BB97DC3559eAb0DF617fc16` | 0.01 tHSK | `0xe634588f2203b77b126766d621094846671354e73799aab203d51dabe1ce44cd` |
| Seller | `0x122406e675528fe95D45cDAEFa9d787af30BeD8B` | 0.005 tHSK | `0xf5e7722c994b832c8383363854c01032331a7e5a5d36c4d75e1176e434b09a46` |
| Verifier | `0x8234Da6455Ec343F95fE121c7c87292aF7A7b30E` | 0.005 tHSK | `0xf360b9799f690f269a1376ce8912fc45884761f35822dfe2838a65000c1bff5b` |

Balances after demo (1 Dec ~08:49 WIB): deployer 0.0750 tHSK, buyer 0.00811,
seller 0.00482, verifier 0.00437 — ample for further demo runs.

## 4. On-chain demo — PASS (1 Dec 01:47–01:48 UTC / 08:47–08:48 WIB)

Command (from `service/`):
`MILESTONE_ESCROW_ADDRESS=0x52daF1D7bf0F92A35005627aC7aC169b5F2d528e RECEIPT_REGISTRY_ADDRESS=0xFbeFC2a49C838f7e91B7b40Bee96CC3423D5AB02 MOCK_USDC_ADDRESS=0x65409569FA7cdbF5CDceb8462FEc1C0AF5858F36 npm run demo:onchain`
Full log: `../TEST-RESULTS.md` (Result: **PASS — happy path SETTLED, failure path REFUNDED**).

### (a) Happy path — job 2, 2 milestones, 2 mUSDC total → SETTLED
- Mandate paymentId `0x72f5ba409c3e26b4fe30499a591d970b21e9a8efdf5f36b5888e306aa5e9261d`
- Coordinator observe: status=SETTLED, outcome=ACCEPT (receipt signature recovers to pinned adapter `0xb3500b62Bd55BA60427259e505DEB105B4293e1f`)
- createJob tx `0x03a03c6b5ad47f8b4d5585be111b1a4a99ea85c18191be0b33d0d894f132feac`
- approve tx `0x91ac91db3ad542cf9c78e051a3325253d6ff3e2309e4ff6f4965078be54b7714`
- fund tx `0x2adbc9339722f2cf97facdd95390ad7d84e05af5203a57f98971ccceb0159f42`
- Milestone 1: deliveryHash `0x1c609660d95a7604faac26b45f96dfb7ca33d95252ccb176ff1facea2a5a4435`,
  submitDelivery tx `0x72f56df42627f47ef904dd1d540294d8b438f4f9505860abbfe292448fdeeec6`,
  verify ACCEPT tx `0x4cb32ec3c81c2c6f596ace66ab33fa5a1a9e1e5fe92e297cd30964c2ae2aa4c5`
- Milestone 2: deliveryHash `0x9d0a3143225933fa9ed348c919b5ee1963a909cd0a22764f1e8d41eb4b82120a`,
  submitDelivery tx `0x4ee1673c7badb8f5d77a7a10a3df4c8d608f0e7c6e6c380aa9755d58570ce8a8`,
  verify ACCEPT tx `0x074bc34459248f125d83417c632881160cca1682d4109d5e5c0437675d056308`
- Receipts recorded in ReceiptRegistry for job 2 m0 + m1 (mandateHash `0xc3b1b8adfaa560fb302f95e9b7e764d440a12c7298ade57b582d65160fa83d85`) ✓

### (b) Failure path — job 3, 1 mUSDC, garbage artifact → REJECT → REFUNDED
- createJob tx `0x0cfbbedca29cf91d7fdd5d429a499cab47210f55dff96ce6388659b2bc66b25b`
- approve tx `0x0fe833575535e1eae21f710e74702e168dc1bf443cc00349c8733d2ce617dc09`
- fund tx `0x67026e064038c2405846ceacdff1707338bf164711b598246069216f02dc5f1f`
- submitDelivery (empty artifact) tx `0xa8094f19b9cc0541c60ffa4e20637255ddc9f437b0f27d83a6f2695fbef5b5d9`
- verify REJECT (4/5 checks failed) tx `0x7c7e31f78ec4553c2f1cd239a84051d9b7c969ce14ac00bce5202f180fd62092` → 1 mUSDC refunded to buyer

### Final on-chain balances (verified by direct reads)
- Seller mUSDC: **2,000,000** (2 mUSDC released) ✓
- Buyer mUSDC: **994,000,000** (1000 − 2 − 2 − 2 − 1 + 1 refund) ✓
- Escrow mUSDC: **4,000,000** — locked in jobs 0+1 (see §5)
- `jobCount` = 4 (jobs 0–3)

### Bug found + fixed by the on-chain run (1 Dec)
`service/src/escrow.ts`: `fund()` returned immediately after broadcasting, without
waiting for the fund receipt — the seller's `submitDelivery` simulates against latest
state and reverted `InvalidStatus(PENDING)` (custom error `0x774f7f12`) while the fund
tx was still in the mempool. Two demo runs failed identically at `submitDelivery`
even though both fund txs later succeeded. Fix: `fund()`, `submitDelivery()`,
`verify()`, `refundDeadline()` now all `waitForTransactionReceipt` before returning
(same pattern `createJob()` and the approve step already used). Unit tests still 24/24
after the fix; contracts untouched (23/23).

## 5. Leftover state — jobs 0 and 1 (FUNDED, 4 mUSDC locked in escrow)
Jobs 0 and 1 were created+funded by the two pre-fix demo runs that failed at
`submitDelivery` (fund txs `0x9434dd6b64c0ce2718433d687186c14c952e536a65f70a4c7c417506a77fbf3d`
and `0xa53101c0f530101f71df6fbf389308b162b38c718abc301a382511d2b2b3cc79`).
Both are FUNDED with 2 mUSDC each, milestones deadline ~8 Dec 2026.
They are test funds on testnet — harmless. They can be refunded after the deadline
via `refund(jobId, idx)` (anyone callable) or left as-is.

## 6. Remaining work (before 3 Dec 11:00 WIB submission deadline)
1. **UI lane** — conversational web UI (buyer/seller/verifier flows on top of the service).
2. **Demo video** — screen-record the on-chain demo (happy + failure path) + narration.
3. **DoraHacks submission draft** — BUIDL page for Track 2, transparent about the
   adapter + mock-USDC setup (HSP QA remains Sepolia-pinned + IP-allowlist, unusable
   from the sandbox; no waiver per the support group).
4. Optional: verify the 3 contracts' source on the Blockscout explorer (nice for judges).

**Never deploy to mainnet (177). No real funds anywhere in this project.**
