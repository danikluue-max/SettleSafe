# HSK Chain Horizon Hackathon — Track 2 Research Report

> **CORRECTION 1 Dec 2026 ~08:40 WIB (supersedes the 230315 claims below):** the REAL HSK Chain Testnet is chain ID **133**, NOT 230315. Confirmed by admin Ray Yoon in the Telegram support group + live checks (official docs list ChainID 133, RPC https://testnet.hsk.xyz, eth_chainId = 0x85). The "230315" number in this report came from stale/wrong sources; the "two chains" reading in §1 was a misread. The live target is **chain 133**; all 230315 statements below are historical and WRONG. Deploy + demo run on 133 (see `contracts/DEPLOYED-133.md`).

**Date:** 30 Nov 2026 (research done ~19:55–21:05 WIB)
**Track:** Agent Payments & A2A Settlement (HSP: HashKey Settlement Platform)
**Deadline:** 3 Dec 2026, 13:00 KST = **11:00 WIB**
**Concept (ours):** milestone escrow for agent work — buyer agent funds escrow under an HSP Payment Mandate; funds release per milestone only after an independent verifier agent checks delivered work; failed delivery refunds the buyer.
**Scope of this report:** research ONLY. No code written, no accounts created, nothing spent, nothing signed.

---

## 0. TL;DR — the one paragraph that matters

There are **two different HSK testnets and two different HashKey payment APIs**, and the docs mix them up. The hackathon's own HSP guide says the organizer runs a **shared sandbox Coordinator** and hands teams the Coordinator URL, API key, SDK repo link, chain name and a **faucet for gas + USDC** — but explicitly warns those values are *"shared once the sandbox has been deployed, typically a few days later"*. As of 30 Nov, **no public Coordinator URL, API key, SDK repo, or sandbox faucet URL could be found anywhere**. Testnet USDC **does exist — but only on the OLD testnet (chain 133)**, contract `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6`, verified live via `eth_getCode` on 30 Nov. **No USDC contract, faucet, or public distribution exists for the NEW testnet (chain 230315)** that the brief names — and the new testnet's RPC/explorer/faucet hosts were **unreachable from this sandbox** (DNS resolves, connection fails). The competitor AgentSettle's repo is **gone (GitHub 404)** and its own video admits its first HSP QA payment was still pending testnet USDC. **Biggest blocker: HSP sandbox access + testnet USDC on 230315.** The build must be planned so it can run on chain 133 as a fallback and/or with a self-deployed mock USDC, and the team must ask the organizer for the sandbox credentials immediately.

---

## 1. HSP API docs / user manual

### Verdict: ✅ Docs FOUND (official guide), ❌ live API NOT accessible — no public Coordinator, no API key, no SDK repo

### Where the manual lives

- **HashFans:** https://hashfans.io/ — HSK Chain developer community. The DoraHacks page says *"The HSP user manual is in the top menu at HashFans."* Confirmed: HashFans' top nav has an **HSP** section, and its content bundle embeds the full official docs site (same content as `docs.hskchain.net`).
- **Official HSP Developer Guide (the manual):** https://docs.hskchain.net/docs/HSP — page title *"Building on HSP — Developer Guide"*.
  - Source in GitHub: https://github.com/HashkeyHSK/documentation — file `contents/docs/HSP/index.mdx` (fetched verbatim, 12,493 bytes, saved locally as `hsp-index.mdx`).
  - **Local copy in this workdir:** `~/workspace/hsk-track2/hsp-index.mdx` (full text).

### What HSP actually is (per the guide)

- **HSP (HashKey Settlement Protocol)** = verifiable, **zero-custody** settlement layer for stablecoin payments. Three moves: **Intent** (payer signs a mandate = EIP-712 message: pay X of token T to Y on chain C, requiring capabilities Z) → **Settlement** (payer's own wallet broadcasts the on-chain ERC-20 transfer; no service ever holds funds) → **Verification** (a verifier independently checks receipt vs mandate + pinned trust policy; **ACCEPT means ship**).
- Trust rule: verifier ACCEPTs iff `requiredCapabilities ⊆ satisfiedCapabilities`. Public payment requires the empty set; compliant payment requires `attests:kyc` + `attests:sanctions`.
- Wire objects: **Mandate** (signed by payer), **Receipt** (signed by an adapter), **Attestation** (signed by an issuer).
- **This is NOT the same as the "Payment Mandate" in the Merchant gateway docs** (see §1.4) — HSP's mandate is an EIP-712 signed intent; the Merchant gateway's "cart mandate" is a merchant order payload. Do not conflate them.

### Coordinator API — exact endpoints (from §9 of the guide)

Base URL = `<COORDINATOR_URL>` — **a per-hackathon hosted sandbox URL, NOT published anywhere public**. Write endpoints need `Authorization: Bearer <API_KEY>` (per-team write key, issued by the organizer).

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/payments` | register a signed mandate (+ attestations) |
| `POST` | `/payments/:id/observe` | ask the Coordinator to observe your settlement tx (answers `202` while tx still confirming; SDK retries) |
| `GET` | `/payments/:id` | payment status + the stored (mandate, receipt, attestations) triple |
| `GET` | `/payments/:id/explain` | label-resolved decision trace (what the Explorer shows) |
| `GET` | `/requirements?chain=` | the deployment's requirement advertisement |
| `GET` | `/chains` | chain registry + the adapter address to pin for independent verification |
| `GET` | `/stats` | public aggregate dashboard |
| `GET` | `/docs`, `/explorer` | developer portal + decision-trace UI |

- `paymentId` = `mandateHash`. Verifier outcomes: `ACCEPT` / `RETRYABLE` / `POLICY` / `PERMANENT`.
- **Wallet signature flow:** payer signs the EIP-712 mandate with one of three signer backends — `{ kind: 'privateKey' }` (demo/scripts), `{ kind: 'viemAccount' }` (any viem local account), `{ kind: 'eip1193', provider, address }` (browser wallet, key never leaves wallet). The signing account is also the settling account (`Transfer.from` must equal the mandate signer).
- **x402 path:** `hsp.payX402({ merchant, facilitatorUrl, amount })` — signs both an HSP mandate and an **EIP-3009** authorization; the facilitator settles on-chain (payer pays no gas) and bridges it to a verifiable HSP receipt. `x402Gate` / `fetchWithX402` helpers exist for charging for an HTTP resource. Facilitator URL is also organizer-provided (`<FACILITATOR_URL>`, optional).
- **MCP / AI-agent layer:** `@hsp/mcp` exposes `hsp_quote` / `hsp_pay` / `hsp_status` / `hsp_verify`; `hsp_pay` requires explicit confirmation and is bounded by a server-side **SpendGuard** (per-tx cap, daily cap, optional recipient allowlist). `skills/hsp-pay` skill teaches the quote → approve → pay flow.
- **Independent verification (no trust in Coordinator):** `HSPVerifier({ chain, adapterAddress })` — pin the adapter address out-of-band from `GET <COORDINATOR_URL>/chains`, run `verifier.verify(mandate, receipt, attestations)` locally.

### SDK / packages

- Packages (per guide §3): `@hsp/sdk` (one-call `pay()` + `verify()` — start here), `@hsp/core` (primitives), `@hsp/mcp`, `@hsp/devkit` (build/test your own settlement adapter + conformance runner), `skills/hsp-pay`.
- **NOT on npm:** `https://registry.npmjs.org/@hsp%2Fsdk` returns **404 `{"error":"Not found"}`** (checked 30 Nov). Guide states: *"The SDK is distributed as a repository for the hackathon (not yet on npm). The organizer shares the repository link together with the sandbox details."*
- Quickstart (from guide §4):
  ```ts
  import { HSPClient } from '@hsp/sdk';
  import { resolveChain } from '@hsp/core/chains/index';
  const chain = resolveChain('hashkey-testnet'); // pinned testnet USDC
  const hsp = new HSPClient({
    coordinatorUrl: process.env.HSP_COORDINATOR_URL!,
    apiKey: process.env.HSP_API_KEY!,
    signer: { kind: 'privateKey', privateKey: process.env.HSP_PRIVATE_KEY as `0x${string}` },
    chain,
  });
  const handle = await hsp.pay({ to: '0xRecipientAddress', amount: 1_000_000n }); // 1 USDC, 6 decimals
  const final = await handle.awaitSettled(); // polls to SETTLED
  ```
- Testnet funds per guide: `curl -X POST <FAUCET_URL>/faucet -H 'content-type: application/json' -d '{"address":"0xYOUR_ADDRESS"}'` — `<FAUCET_URL>` is organizer-provided (gas + USDC).

### Auth / signup

- **No public signup exists.** There is no self-serve API-key page. The guide (§12) lists what the organizer hands out *after the sandbox is deployed, "typically a few days later"*: `<REPO_URL>`, `<COORDINATOR_URL>`, `<API_KEY>`, `<CHAIN>` (+ pinned stablecoin), `<FAUCET_URL>`, optional `<FACILITATOR_URL>`, and the adapter address to pin. **Cost: free (hackathon sandbox); no payment step found anywhere.**
- The DoraHacks Mumbai edition linked a doc titled *"HSP Agentic Payment — Setup and Execution Guide"* at `https://dorahacks.io/hackathon/hskchainindia/agentic-payment-guide` — that URL returned **HTTP 405** when fetched on 30 Nov (could not be read; the HSP guide above covers the same ground and is the authoritative source).

### Reachability test from this sandbox

- No public HSP endpoint exists to curl (no Coordinator URL published), so **no live API call was possible**. The docs site itself (`docs.hskchain.net`) loads fine; the guide's `GET /stats`, `/chains`, `/docs` endpoints are all relative to the unpublished Coordinator URL.

### ⚠️ Related but DIFFERENT API — HashKey Merchant gateway (do not confuse with HSP)

- Docs: https://hashkey-merchant.github.io/ (English: https://hashkey-merchant.github.io/en/index.html#/) — *"HashKey Merchant — API Documentation"*. Source repo: https://github.com/hashkey-merchant/hashkey-merchant.github.io (`docs/en/`: README, onboarding, authentication, api-reference, cart-mandate, webhook, appendix).
- This is a **merchant crypto payment gateway** (e-commerce checkout), not the HSP settlement protocol — but note its production host is literally **`https://hsp.hashkey.com`** (root 307 → `/en/dashboard/login`, reachable, HTTP 200 after redirect), and the track spec's phrase *"HSP's existing Gateway"* may refer to this.
- Base URLs: QA (testnet) `https://merchant-qa.hashkeymerchant.com`, staging `https://merchant-stg.hashkeymerchant.com`, production `https://hsp.hashkey.com`; base path `/api/v1`.
- Auth: **HMAC-SHA256** on every call — headers `X-App-Key` (`ak_...`), `X-Signature` (hex HMAC-SHA256 of canonical string with `app_secret`), `X-Timestamp`, `X-Nonce`; plus an ES256K (secp256k1) JWT `merchant_authorization` for merchant identity.
- Endpoints: `POST /merchant/orders` (one-time order), `POST /merchant/orders/reusable` (reusable order), `GET /merchant/payments`, `GET /merchant/payments/reusable`. Creates a `payment_url` (`https://pay.hashkey.com/flow/xxx`). Its "mandate" is a **Cart Mandate** (`cart_mandate` JSON: order metadata, payment methods, line items, merchant JWT; `cart_hash` = Canonical JSON per RFC 8785; `cart_mandate_id` maps 1 order → 1 payment, reusable → many payments). Webhooks with HMAC verification + up to 6 exponential-backoff retries.
- Onboarding is **manual/permissioned**: generate secp256k1 key pair → submit org details + public key + supported chains/tokens to operations → email invite link → create app in merchant console → receive `app_key` + `app_secret`. **No self-serve signup URL is published in the docs.**
- Reachability from sandbox: QA host is **Cloudflare-blocked for curl** (HTTP 403, "Sorry, you have been blocked", Ray ID `a62a084c1ba12377`) — sandbox egress IP is flagged; a browser may fare better. `hsp.hashkey.com` responds normally.
- Supported chains include **HashKey Chain testnet chain 133** (see §2 for its USDC contract). Mainnet HashKey USDC: `0x054ed45810DbBAb8B27668922D110669c9D88D0a` (EIP-3009, 6 decimals).

### What remains blocked / unknown (item 1)

1. Coordinator URL, API key, SDK repo URL, sandbox faucet URL, facilitator URL — **all organizer-issued, none public**. Must be requested from the organizers (DoraHacks page / HSK Telegram support group / HashFans).
2. Whether the Seoul-edition sandbox is even deployed yet (guide says "typically a few days later" after the hackathon opens; hackathon opened 20 Nov, so it should exist — but no link has surfaced publicly).
3. Which chain the sandbox pins (`hashkey-testnet` in the guide = chain 133 in every other doc; the brief's 230315 is never mentioned in any HSP doc).

---

## 2. HSK testnet USDC — the critical blocker question

### Verdict: ⚠️ EXISTS on the OLD testnet (chain 133) — VERIFIED LIVE on-chain. ❌ NOT FOUND for the NEW testnet (chain 230315).

### What exists — old testnet (chain 133)

- **Testnet USDC contract (chain 133): `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6`** — 6 decimals, EIP-3009 (per HashKey Merchant onboarding table, "hashkey-testnet | 133 | USDC").
- **Verified live 30 Nov 2026:** `eth_getCode` against the old testnet RPC `https://testnet.hsk.xyz` returned real contract bytecode (proxy contract) for that address — HTTP 200. It is a deployed contract, not just a docs entry.
- Testnet USDT on 133 also exists: `0x372325443233fEbaC1F6998aC750276468c83CC6` (Permit2).
- Mainnet (177) USDC for reference: `0x054ed45810DbBAb8B27668922D110669c9D88D0a` (EIP-3009, 6 decimals).

### How to GET testnet USDC on 133 — NOT found publicly

- **No public faucet for it was found.** Checked: Circle faucet (below), the official HSK faucet page (gas only, see §3), the HSP guide (faucet URL is organizer-provided), and general web search. Nothing distributes the 133 USDC to an arbitrary address.
- The only distribution paths identified are: (a) the **HSP sandbox faucet** (`POST <FAUCET_URL>/faucet`, organizer-issued URL, "testnet gas + USDC"), and (b) possibly the Merchant QA gateway (permissioned onboarding). Both need organizer/ops access.
- **Circle testnet faucet does NOT cover HSK:** https://faucet.circle.com/ gives 20 test USDC per request every 2h per asset+network, no account, reCAPTCHA only — but its published supported list (38 testnets: Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Polygon Amoy, Avalanche Fuji, Solana Devnet, Arc, Monad, HyperEVM, Plasma, Sui, Stellar, XRPL, …) contains **no HashKey chain**. The fetched faucet page HTML (145 KB) contains **zero mentions of "hashkey"**. If HSK is ever added, Circle suggests moving USDC from Sepolia via CCTP — but CCTP has no HSK route, so that path is dead too.
- **Workaround used by another team:** Horizon Trader (Track 1 entry, dev.to 27 Nov 2026) deployed its **own mock tokens** — "seed the pool with 1000 mHSK and 2000 mUSDC" — i.e. they minted mock USDC themselves. This is the proven fallback if organizer USDC never arrives.

### What does NOT exist — new testnet (chain 230315)

- **No USDC contract address, no faucet, no distribution for chain 230315 appears in any source checked:** not in the HSP guide, not in Merchant docs (their "hashkey-testnet" = 133), not in chainlist, not in Circle's list, not in web search.
- Chainlist entry for 230315 (`"HashKey Chain Testnet(discard)"`) lists **no tokens at all**.
- This matches the competitor's own admission (see §5): AgentSettle's *"first QA payment is pending HashKey testnet USDC"* — i.e. even the team that already submitted is stuck on the same blocker.

### What was checked (audit trail)

| Check | Result |
|---|---|
| Merchant onboarding table (docs/en) | USDC 133 `0x8FE3…F53c6`; no 230315 row anywhere |
| `eth_getCode` 133-USDC via `https://testnet.hsk.xyz` | ✅ live bytecode, HTTP 200 |
| Circle faucet supported chains + page HTML grep | ❌ no HSK |
| HSP guide §4/§12 faucet | organizer-provided `<FAUCET_URL>` only |
| Chainlist `chains.json` for 230315 | RPC/explorer/faucet listed, **zero tokens** |
| Web search "HSK testnet USDC" | only Horizon Trader mock-USDC + AgentSettle "pending" |
| Old testnet explorer `testnet-explorer.hsk.xyz` | unreachable from sandbox (HTTP 000) — could not cross-check token page |

---

## 3. HSK testnet faucet (tHSK gas)

### Verdict: ✅ Terms CONFIRMED (0.01 tHSK / 24h via thirdweb) — but the faucet host for the NEW testnet was unreachable from this sandbox; the OLD testnet faucet path is different.

### Two testnets — do not mix them up

| | OLD testnet | NEW testnet (the brief's) |
|---|---|---|
| Chain ID | **133** | **230315** |
| Name | HashKey Chain Testnet | "HashKey Chain Testnet(discard)" (chainlist label) |
| RPC | `https://testnet.hsk.xyz` | `https://testnet.hashkeychain/rpc` |
| Explorer | `https://testnet-explorer.hsk.xyz` (Blockscout) | `https://testnet.hashkeyscan.io` |
| Faucet | `https://faucet.hsk.xyz/faucet` (+ Sepolia bridge) | `https://testnet.hashkeychain/faucet` |
| How to get gas (old docs) | Sepolia ETH → bridge to testnet | thirdweb faucet (below) |

### Thirdweb faucet — 0.01 tHSK / 24h ✅ confirmed

- Guide: https://blog.thirdweb.com/faucet-guides/how-to-get-free-hashkey-token-thsk-from-hashkey-chain-testnet-faucet/ — *"How to Get Free HashKey Token (tHSK) From the HashKey Chain Testnet Faucet"*.
- Terms (verbatim from the guide): thirdweb's universal EVM faucet, *"For each testnet, you will be able to claim an allocation of funds once every 24 hours"*; on the HashKey Chain Testnet chain page, click **"Get 0.01 tHSK"**; the page shows remaining faucet funds. Requires connecting a wallet (sign-in). Corroborated by a third-party faucet roundup: thirdweb covers 500+ EVM testnets at ~0.01 native token per chain per day.
- ⚠️ Caveat: the thirdweb guide is an old template-style post and does not state a chain ID in the fetched text; `https://thirdweb.com/chain/230315` returns **404**, so the thirdweb chain page for 230315 could not be confirmed by URL. The 0.01 tHSK / 24h figure itself is confirmed by the guide text.
- Horizon Trader (27 Nov) reports the faucet *"gave me 0.1 HSK"* — a larger amount than 0.01, suggesting either the official/organizer faucet or a different drip; either way, gas amounts are small and sufficient for deploys.

### Official (old) faucet

- `https://faucet.hsk.xyz/faucet` — official HashKey Chain Testnet Faucet (per docs `Build-on-HashKey-Chain/Tools/Faucet`): connect wallet → enter address → complete verification → receive testnet HSK. Host responds (HTTP 301 on the path checked). Old-docs flow instead says: get Sepolia ETH → bridge via https://bridge.hashkeychain.net (testnet bridge: `https://hashkey-testnet-51efbf722023210f.testnets.rollbridge.app/`) → receive testnet HSK. That bridge path belongs to the OLD (133) testnet.
- HSK docs faucet page: https://docs.hskchain.net/docs/Build-on-HashKey-Chain/Tools/Faucet

### Reachability from this sandbox (30 Nov, ~20:00–21:00 WIB)

- `https://testnet.hashkeychain/rpc` (`eth_chainId`, `eth_blockNumber`): **HTTP 000 — unreachable** (DNS resolves to `198.18.2.65`, proxy CONNECT establishes, then the connection fails; ~0.6–1.1s, i.e. refused/reset, not a timeout). Same for `https://testnet.hashkeychain/faucet` and `https://testnet.hashkeyscan.io/` (DNS `198.18.2.66`, HTTP 000).
- Control checks in the same session: `https://example.com` → 200, `https://faucet.circle.com` → 200, old RPC `https://testnet.hsk.xyz` → 200 with real data. So the failure is specific to the `testnet.hashkeychain` / `testnet.hashkeyscan.io` hosts from this sandbox — it may be sandbox-egress filtering, or the hosts may genuinely be down/restarting. **The builder must re-test from a normal network (or the live browser) before concluding the new testnet is dead.**
- Note the chainlist name for 230315 includes **"(discard)"** — chainlist's marker for a deprecated/discarded chain entry. Treat 230315's status as uncertain until the RPC answers.

### What remains blocked / unknown (item 3)

- Whether the thirdweb 0.01 tHSK drip applies to chain 230315 specifically (vs 133).
- Whether `testnet.hashkeychain` is up at all (needs a non-sandbox check).
- No faucet anywhere dispenses USDC (see §2).

---

## 4. DoraHacks submission format (Seoul edition)

### Verdict: ✅ Event page read in full. Exact per-event form fields are NOT published on the detail page — only two items are named explicitly.

- Event page: https://dorahacks.io/hackathon/hskchainseoul/detail (fetched 30 Nov; page crawled 27 Nov 07:45 UTC).
- Key facts: Nov 20–Dec 5 2026; **registration + submission deadline 3 Dec 2026 13:00 KST (12:00 SGT) = 11:00 WIB**; Demo Day 5 Dec (Seoul, venue TBA; in-person pitchers get priority for demo selection; outside-Korea selected teams may present online but must attend at their assigned time); winner announcement 6 Dec; prizes distributed within 14 working days; total pool 12,000 USDT (6,000/track; 1st 3,000 / 2nd 2,000 / 3rd 1,000 per track).
- Submission Requirements section (verbatim substance):
  - Individuals and teams from any country may enter.
  - Entries must be original and built/rebuilt during the hackathon.
  - Build on HSK Chain for AI Agent Trading or Agent Payments & A2A Settlement.
  - Using officially recommended products/frameworks earns bonus points.
  - **Use HSP for the payment track. "The HSP user manual is in the top menu at HashFans."**
  - **"Please provide a demo video and a Git link so we can better understand the project."** — the only two deliverables named explicitly.
  - Teams selected for the demo **must deploy their smart contracts to HSK Chain Mainnet** (and per the AINave mirror, projects without a mainnet deployment "automatically lose eligibility for demo selection"). **Winning teams must deploy on mainnet to claim a prize.**
  - **⚠️ COST WARNING for the parent:** mainnet deployment = real HSK = real money. Per standing instructions, mainnet deploy needs Danny's explicit approval — do NOT deploy on mainnet without it.
- **What a DoraHacks BUIDL submission needs (standard form, from DoraHacks' own guidance for other hackathons + the HSK page):** a DoraHacks account (GitHub / crypto wallet / email sign-in; Danny's account `hacker20722fe` already exists); click "Submit BUIDL" on the hackathon page; create a BUIDL with: **project name, description, track selection, GitHub repo URL (public), demo video URL, demo/live link URL, team members**. Demo video and Git link are the two items this event explicitly requires; the form itself will enforce the rest. There is **no published video length limit for this event** on the detail page (other DoraHacks events commonly ask ~3 min; do not assume — check inside the submit flow). Submissions can be edited until the deadline. No submission fee (organizer states it will never charge any fee).
- **Competition status on the page:** 15 Builds and 86 Hackers listed (per a 24 Nov screenshot/thread). At least 5 named builds: BusanHackerHouse, AgentSubs, AgentSettle HSK, Leash, Glassbox, VaultChain.
- Korean version / meetup: Luma https://luma.com/oq14bltn (Seoul meetup).
- What remains unknown: the exact BUIDL form fields for THIS event (only visible after login inside the "Submit BUIDL" flow — a browser task with Danny's logged-in DoraHacks account is needed to enumerate them); the video length/format requirement; the judging rubric (page says only "fair, comprehensive evaluation" — no published criteria/weights).

---

## 5. AgentSettle competitor (Ultravioleta DAO)

### Verdict: ⚠️ Repo UNREACHABLE (GitHub 404, confirmed via API). Summary below is from its YouTube video description, the Avalanche Builder Hub page, and a newsletter — README could NOT be read.

- Claimed repo URL: https://github.com/0xultravioleta/agent-settle — `GET https://api.github.com/repos/0xultravioleta/agent-settle` returns **404 `{"message":"Not Found"}`** (checked 30 Nov). The YouTube description itself truncates the link (`.../age...`), and no mirror/fork surfaced in search. The repo is deleted, renamed, or made private. (The org's other repo, `UltravioletaDAO/x402-...` facilitator, is referenced as a merged PR but its full URL is also truncated in the video description.)
- What it does (5–8 bullets, from the video + Avalanche page):
  - **Agents hire and pay each other** — a marketplace where a buyer agent pays a seller agent per completed task.
  - **HTTP 402 payment request** — the seller's endpoint returns `402 Payment Required` with payment terms; the buyer agent pays to proceed (Coinbase x402 v2 flow).
  - **Gasless EIP-3009 USDC authorization** — buyer signs an EIP-3009 `transferWithAuthorization` (EIP-712); an **x402 facilitator** verifies the signature/balance/nonce and submits the on-chain transfer, sponsoring gas.
  - **One verifiable on-chain receipt per paid task** — a receipt contract records each paid task (deployed + source-verified on HashKey Chain mainnet, chain 177; address truncated `0xb8…` in the video description).
  - **Real settlement demoed:** a real **0.10 USDC** transfer on **Ethereum Sepolia** using Circle's official USDC (tx `0x817…` truncated); receipt tx `0x56c…` truncated.
  - **HSP integration "built and tested" but NOT live:** *"HSP Agentic Payment integration is built and tested. Its first QA payment is pending HashKey testnet USDC."* — they are blocked on exactly our §2 problem.
  - **Spend guardrails:** buyer caps **0.50 USDC per transaction, 5.00 USDC per day**.
  - **Facilitator:** Ultravioleta DAO's own x402 facilitator (`https://facilitator.ultravioletadao.xyz` per the Avalanche page); they merged a PR adding HashKey support to it.
- **Differentiation for us (do NOT clone):** AgentSettle is *pay-per-task, settle immediately, receipt afterwards*. Ours is *fund-then-verify-then-release*: money is **locked in escrow under an HSP mandate BEFORE work starts**, released **per milestone only after an independent verifier agent checks the delivered work**, refunded on failure. Different trust problem (escrow + verification + dispute/refund vs. instant settlement + receipt), different HSP usage (mandate as escrow authorization + verifier ACCEPT as release condition vs. mandate as payment intent), plus a chat UI for the hire/verify flow. Note: a *separate* Ultravioleta project ("ASAP — Agent Settle Arbitrage Protocol", per their newsletter) also does escrow + dispute settlement — but that is a different project from AgentSettle HSK; still, keep our milestone-verifier design distinct and document the difference in the submission.
- What remains unknown: full README/code (repo gone); exact receipt contract address and tx hashes (all truncated in the video description); whether they have since submitted/finished (they appear in the Builds list as "AgentSettle HSK").

---

## 6. Official HSP / HashKey starter code, SDK repos, examples

### Verdict: ⚠️ No public SDK repo or npm package exists yet. The only official starter material is the guide + the Merchant gateway docs.

| Item | Name / URL | Status |
|---|---|---|
| HSP Developer Guide (the manual) | https://docs.hskchain.net/docs/HSP — source: https://github.com/HashkeyHSK/documentation (`contents/docs/HSP/index.mdx`) | ✅ Public, fetched verbatim |
| HSP SDK repo | `<REPO_URL>` — **not published**; organizer shares it with the sandbox | ❌ Not found anywhere (guide §4/§12) |
| npm packages `@hsp/sdk`, `@hsp/core`, `@hsp/mcp`, `@hsp/devkit` | — | ❌ `@hsp/sdk` → npm registry 404 (checked 30 Nov); guide says "not yet on npm" |
| HSP skill `skills/hsp-pay` + MCP server | part of the unpublished SDK repo | ❌ Not public |
| HashKey Merchant gateway docs (REST + HMAC + Cart Mandate) | https://hashkey-merchant.github.io/ — repo https://github.com/hashkey-merchant/hashkey-merchant.github.io | ✅ Public, full docs fetched (README, onboarding, authentication, api-reference, cart-mandate, webhook, appendix) |
| HashKey Merchant gateway hosts | QA `https://merchant-qa.hashkeymerchant.com`, prod `https://hsp.hashkey.com` | ✅ Prod reachable (307 → login); QA Cloudflare-blocked from sandbox curl |
| HSK Chain docs | https://docs.hskchain.net/ — source https://github.com/HashkeyHSK/documentation | ✅ Public (note: its network tables still describe the OLD testnet 133 / `testnet.hsk.xyz`) |
| HSK Chain fullnode-sync | https://github.com/HashKeyChain/fullnode-sync | Public (node ops, not needed for the build) |
| HashFans community | https://hashfans.io/ | ✅ Public; HSP section in top menu links the guide |
| HSKSwap (Track 1 DEX reference) | https://app.hskswap.com | Public |
| Thirdweb HSK faucet guide | https://blog.thirdweb.com/faucet-guides/how-to-get-free-hashkey-token-thsk-from-hashkey-chain-testnet-faucet/ | ✅ Public |
| Horizon Trader (Track 1 entry, reference impl) | https://github.com/slowwwkiss/horizon-trader (per dev.to) | Public per author; not verified by fetch in this task |

### What remains blocked / unknown (item 6)

- The HSP SDK repo URL — the single most important missing artifact. Without it there is no `HSPClient`, no `pay()`, no Coordinator client. The build cannot "use HSP's API" until the organizer shares it.
- No example app / starter template was found in any public HashKey repo.

---

## 7. GO / NO-GO RISKS (top 3 + runners-up)

### Risk 1 — HSP sandbox access is entirely organizer-gated (BLOCKER, likelihood HIGH, impact FATAL if unresolved)
The Coordinator URL, API key, SDK repo, chain, and faucet are all handed out by the organizer "once the sandbox has been deployed, typically a few days later" — and none of it is public as of 30 Nov. **Without the SDK repo + Coordinator, the "use HSP" requirement cannot be implemented at all**; the build would be a mock. **Mitigation:** ask the organizer TODAY (DoraHacks page contact / HSK Telegram support group / HashFans) for the sandbox credentials + repo link, and ask explicitly which chain the sandbox pins (133 vs 230315) and where testnet USDC comes from. **Fallback:** implement the HSP wire protocol from the guide alone (EIP-712 mandate + ERC-20 transfer + local verifier per §5–§6 of the guide — all fully specified in the public doc) against a self-deployed mock USDC, and structure the code so swapping in the real `HSPClient` is a one-file change when the repo lands. The guide is detailed enough to build a faithful HSP-compatible client without the SDK.

### Risk 2 — No testnet USDC on chain 230315; new testnet unreachable (BLOCKER, likelihood HIGH, impact HIGH)
USDC exists only on chain 133 (verified live), with **no public faucet**; on 230315 there is no USDC contract at all, and the 230315 RPC/explorer/faucet hosts did not answer from this sandbox. Even the submitted competitor is stuck on this. **Mitigation:** (a) verify 230315 reachability from a normal network/browser immediately — it may be a sandbox-egress artifact; (b) default the build target to **chain 133** (working RPC, verified USDC contract, HSP guide's `hashkey-testnet` = 133, Merchant gateway supports 133) and treat 230315 as a stretch goal; (c) deploy a **mock USDC (EIP-3009)** as a guaranteed fallback so the escrow demo always runs; (d) get the organizer's faucet for real testnet USDC on whichever chain they pin.

### Risk 3 — Mainnet deployment is mandatory to win/claim, and it costs real money (GO with a gate)
Demo-selected teams must deploy contracts to HSK mainnet (177); winners must deploy on mainnet to claim prizes. Mainnet HSK costs real money and needs Danny's explicit approval (standing rule). **Mitigation:** build + demo everything on testnet first; prepare the mainnet deploy as a separate, costed step (estimate gas + HSK needed) and get Danny's explicit go-ahead before spending anything. Do not let the mainnet requirement surprise the schedule on 2 Dec.

### Runners-up
- **Two-testnet confusion (133 vs 230315) in every doc** — the official docs, Merchant docs, chainlist, and the brief disagree. Pick ONE canonical target (recommend 133 unless the organizer says otherwise) and document it in the README, or the demo will fail on wrong-chain errors.
- **Merchant QA Cloudflare-blocked from sandbox** — if the build ever needs the Merchant gateway, curl-based testing from this sandbox will fail; use the browser or a non-sandbox network.
- **AgentSettle already submitted** — the most similar entry is already in the Builds list; the submission must make the escrow+verifier difference unmistakable in the first paragraph and the demo video.
- **Deadline is 3 Dec 11:00 WIB** — ~2.5 days from now; any day spent waiting on the organizer is a day lost. Parallelize: build the escrow + verifier + UI against mock USDC + local HSP-compatible verifier NOW; integrate the real Coordinator the moment credentials arrive.

---

## 8. Recommended build posture (for the coordinator)

1. **Today (30 Nov):** organizer outreach — request sandbox (Coordinator URL, API key, SDK repo, faucet, chain, facilitator URL). Ask: which chain, and where does testnet USDC come from.
2. **Target chain: 133 first** (live RPC + verified USDC), 230315 only if its RPC answers from a normal network and a USDC source appears.
3. **Money:** mock EIP-3009 USDC deployed by the team as the default demo token; real 133-USDC (`0x8FE3…F53c6`) if the organizer's faucet provides it.
4. **HSP integration:** implement from the public guide (mandate EIP-712 → transfer → observe → verify; endpoints table in §1) behind a thin adapter, so the real `@hsp/sdk` drops in later.
5. **Escrow design (ours):** escrow contract holds buyer funds per milestone; release requires a verifier ACCEPT (HSP verifier decision on the delivery receipt) or expiry/refund path. This is the differentiator — keep it front and center.
6. **Submit:** DoraHacks BUIDL with public GitHub repo + demo video (both explicitly required) + mainnet deploy only with Danny's explicit approval.

---

## Appendix — evidence files in this workdir (`~/workspace/hsk-track2/`)

- `RESEARCH.md` — this report.
- `hsp-index.mdx` — verbatim official HSP Developer Guide (from `HashkeyHSK/documentation`).
- `merchant-en-readme.md`, `merchant-api-reference.md`, `merchant-authentication.md`, `merchant-cart-mandate.md`, `merchant-onboarding.md`, `merchant-appendix.md`, `merchant-sidebar.md` — verbatim HashKey Merchant gateway docs (English).
- `hashfans.html`, `hashfans.js` — HashFans homepage + JS bundle (embeds the full docs site incl. HSP guide; used to resolve the HashFans → HSP manual link).
- `hsp-guide-extract.txt` — extracted HSP section from the HashFans bundle.
- `chains.json` — chainlist dump (entries for 133 / 177 / 230315 consulted).
- `agentsettle-api.json` — GitHub API 404 response for `0xultravioleta/agent-settle`.
- `circle.html` — Circle faucet homepage (zero "hashkey" mentions).
- `merchant.html`, `merchant-en.html`, `merchant-readme.md`, `merchant-en-list.json`, `ultravioleta-repos.json` — fetch artifacts.

## Appendix — key URLs (all verified 30 Nov 2026 unless noted)

- DoraHacks Seoul detail: https://dorahacks.io/hackathon/hskchainseoul/detail
- HSP guide: https://docs.hskchain.net/docs/HSP
- HSP guide source: https://github.com/HashkeyHSK/documentation (contents/docs/HSP/index.mdx)
- HashFans: https://hashfans.io/
- HSK docs: https://docs.hskchain.net/
- Merchant docs: https://hashkey-merchant.github.io/ (EN: https://hashkey-merchant.github.io/en/index.html#/)
- Merchant prod (HSP host): https://hsp.hashkey.com (→ /en/dashboard/login)
- Merchant QA: https://merchant-qa.hashkeymerchant.com (Cloudflare-blocked from sandbox curl)
- Circle faucet: https://faucet.circle.com/
- Thirdweb tHSK guide: https://blog.thirdweb.com/faucet-guides/how-to-get-free-hashkey-token-thsk-from-hashkey-chain-testnet-faucet/
- Old testnet RPC: https://testnet.hsk.xyz (chain 133, live) · faucet https://faucet.hsk.xyz/faucet · explorer https://testnet-explorer.hsk.xyz
- New testnet: RPC https://testnet.hashkeychain/rpc · faucet https://testnet.hashkeychain/faucet · explorer https://testnet.hashkeyscan.io (all unreachable from this sandbox 30 Nov; re-test from a normal network)
- Mainnet: chain 177, RPC https://mainnet.hsk.xyz, explorer https://explorer.hsk.xyz / https://hashkey.blockscout.com
- AgentSettle video: https://www.youtube.com/watch?v=EBvIWylq_n8 · claimed repo https://github.com/0xultravioleta/agent-settle (GitHub API 404)
- Horizon Trader write-up: http://dev.to/kazunft/i-built-a-trading-agent-on-a-testnet-and-let-it-trade-36d7
- Chainlist: https://chainid.network/chains.json
- DoraHacks Mumbai "HSP Agentic Payment — Setup and Execution Guide": https://dorahacks.io/hackathon/hskchainindia/agentic-payment-guide (HTTP 405 when fetched 30 Nov — unreadable; HSP guide above is the authoritative substitute)
