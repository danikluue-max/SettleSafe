# SettleSafe — TEST-RESULTS (service demo)

Run: 2026-12-01T01:47:43.375Z | chain=133 | mode=ON-CHAIN
Escrow=0x52daF1D7bf0F92A35005627aC7aC169b5F2d528e ReceiptRegistry=0xFbeFC2a49C838f7e91B7b40Bee96CC3423D5AB02 MockUSDC=0x65409569FA7cdbF5CDceb8462FEc1C0AF5858F36

> OFFLINE runs simulate settlement: no real transactions exist yet.
> Re-run with SETTLESAFE_ONCHAIN=1 + real addresses + working 133 RPC for real tx hashes.

## (a) Happy path — 2 milestones, 2 mUSDC total
- Mode: ON-CHAIN (real txs)
- Chain: 133 | buyer=0x201fC67Da53E62257BB97DC3559eAb0DF617fc16 seller=0x122406e675528fe95D45cDAEFa9d787af30BeD8B verifier=0x8234Da6455Ec343F95fE121c7c87292aF7A7b30E
- Mandate signed: paymentId=0x72f5ba409c3e26b4fe30499a591d970b21e9a8efdf5f36b5888e306aa5e9261d
- Coordinator observe: status=SETTLED outcome=ACCEPT
  - explain: ok: mandate amount > 0 and not expired
  - explain: ok: receipt present, tx 0x2adbc9339722f2cf97facdd95390ad7d84e05af5203a57f98971ccceb0159f42
  - explain: ok: receipt mandateHash matches mandate
  - explain: ok: receipt from/to/token/amount/chainId match mandate
  - explain: ok: receipt adapter matches pinned adapter address
  - explain: ok: receipt signature recovers to pinned adapter address
  - explain: ok: requiredCapabilities ⊆ satisfiedCapabilities (empty set, public payment)
  - explain: ACCEPT: receipt verified against mandate and pinned policy
- Milestone 1: delivered, deliveryHash=0x1c609660d95a7604faac26b45f96dfb7ca33d95252ccb176ff1facea2a5a4435
- Milestone 1: verifier ACCEPT (5/5 checks pass) rationaleHash=0x9c077028718f3099cb23f1ae020ab5c163d419448b5604b9b2d94318e19c7c60
- Milestone 1: release on-chain (see verifier tx)
- Milestone 2: delivered, deliveryHash=0x9d0a3143225933fa9ed348c919b5ee1963a909cd0a22764f1e8d41eb4b82120a
- Milestone 2: verifier ACCEPT (5/5 checks pass) rationaleHash=0x9c077028718f3099cb23f1ae020ab5c163d419448b5604b9b2d94318e19c7c60
- Milestone 2: release on-chain (see verifier tx)
- Job status: SETTLED (all milestones RELEASED)

## (b) Failure path — garbage artifact → REJECT → refund
- Seller shipped EMPTY artifact, deliveryHash=0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470
- Verifier REJECT: REJECT: 4 check(s) failed: artifact-exists (artifact is empty); length-adequate (0 words (min 150)); criteria-relevant (0/7 criteria keywords found (none)); checklist-explicit (no Conclusion section and no list — unstructured blob).
- Refund on-chain (see verifier tx)
- Job status: REFUNDED (milestone 1 refunded to buyer)

## Result: PASS — happy path SETTLED, failure path REFUNDED

## UI end-to-end (driven through the UI's own API, 1 Dec ~09:00 WIB)

UI server `src/ui-server.ts` + static `ui/` (http://127.0.0.1:3000),
coordinator stub on :8787. Both paths executed via the UI endpoints
(`POST /api/hire`, `/api/deliver`, `/api/verify`) with real txs:

### (c) UI happy path — job 4, 1 milestone, 1 mUSDC → SETTLED
- Hire: mandate paymentId `0x0ba3faca6d9345662fb32a539a0be7bfecb784425fa00f0a29c3b4650726f8cc`,
  createJob tx `0x5aab291cf902f775723f495d4d3eb4d335a97dee8522ab73495fd298cb2d6cb3`,
  approve tx `0x71955cc2c38994119282348bb97bfb98be5f66c1ae51b6d93306f361af60ff3a`,
  fund tx `0x998aa70cd99ce06e22c597d1d8224a1a9735c45722ec0a75036c1b0775d48438`
- Deliver: deliveryHash `0x0d1b8a9d3e5e955a2858e67690612d59fc3fcda5f1d6e287f1d58fae4960afc6`,
  submitDelivery tx `0xc4a4eaa99d6e82a9866b31ba4dfa65edce0f196a25e3c009faca6fe92761328c`
- Verify: ACCEPT 5/5 checks (297-word artifact), verify tx `0xc768e7f6f3606a8b82d7643eb6cf7307e847e003df79da4678cb07311a8c330e`,
  receipt recorded (mandateHash `0xb886…7c6d`, 1 mUSDC, ACCEPT)
- Live readback: job 4 status SETTLED, M1 RELEASED

### (d) UI failure path — job 5, 1 milestone, garbage → REJECT → REFUNDED
- Hire: job 5 funded (1 mUSDC)
- Deliver garbage (empty artifact): submitDelivery tx `0x47b1e8539af14c036673b3e97f8d4aa2f055c50df98208f1a87e098533195a32`
- Verify: REJECT (4/5 checks failed), verify tx `0x475a9580397219d813b46f2b2a4b5fe3ebf88b15bd0439d135138a0f4c2ce366`
- Live readback: job 5 status REFUNDED, M1 REFUNDED; buyer mUSDC 994 → 993
  (2 spent on jobs 4+5, 1 refunded) — balance math confirms the refund.

Job files: `service/jobs/ui-1796090398592.json` (job 4), `service/jobs/ui-1796090428163.json` (job 5).
Screenshots: `ui-screenshots/` (desktop buyer/seller/verifier + mobile).
