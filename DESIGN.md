# HSK Track 2 — Design Doc: SettleSafe (milestone escrow over HSP)

> **CORRECTION 1 Dec 2026 ~08:40 WIB:** the REAL HSK Chain Testnet is chain ID **133**, NOT 230315 (confirmed by admin Ray Yoon + live eth_chainId check). The 230315 references in this doc are historical and WRONG. Live target is **chain 133** (RPC https://testnet.hsk.xyz, explorer https://testnet-explorer.hskchain.net). See `contracts/DEPLOYED-133.md`.

**Date:** 30 Nov 2026 ~21:10 WIB
**Status:** DRAFT — pending parent confirmation of the build posture (§0 decisions)
**Track:** Agent Payments & A2A Settlement (HSP)
**Deadline:** 3 Dec 2026 11:00 WIB (submit BUIDL); Demo Day 5 Dec; winners 6 Dec
**Research base:** `RESEARCH.md` + `hsp-index.mdx` (official HSP Developer Guide, verbatim)

## 0. Decisions pending parent confirmation

| # | Decision | Recommended | Alternative |
|---|----------|-------------|-------------|
| D1 | HSP integration path | **Build HSP-compatible from the public guide** (EIP-712 mandate → own-wallet ERC-20 transfer → local verifier, behind a thin `HspAdapter` so real `@hsp/sdk` drops in later) | Wait for organizer sandbox creds (Coordinator URL + API key + SDK repo + faucet) — none public as of 30 Nov; waiting burns the deadline |
| D2 | Target chain | **Chain 133 first** (old testnet: RPC `testnet.hsk.xyz` live, USDC contract verified, HSP guide's `hashkey-testnet` = 133) | Chain 230315 only if its RPC answers from a normal network AND a USDC source appears (currently unreachable from sandbox; chainlist labels it "(discard)") |
| D3 | Settlement token | **Self-deployed mock EIP-3009 USDC (6 dec)** as default demo token; use real 133-USDC `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6` if organizer faucet provides it | — |
| D4 | Organizer outreach | **Parent/Danny asks organizer TODAY** for sandbox creds (Coordinator URL, API key, SDK repo, faucet, pinned chain, facilitator URL) via DoraHacks / HSK Telegram / HashFans — parallel track, does not block the build | — |

**If D1–D3 are confirmed, build agents start immediately on chain 133 + mock USDC + HSP-compatible adapter. If the organizer creds arrive later, the adapter swap is a one-file change.**

## 1. Concept (differentiation vs AgentSettle)

AgentSettle (already submitted, repo now 404): pay-per-task, settle immediately, receipt afterwards (402 + gasless EIP-3009 via facilitator).

**SettleSafe: fund → verify → release.** A buyer agent hires a seller agent; funds are **locked in escrow under an HSP Payment Mandate BEFORE work starts**; released **per milestone only after an independent verifier agent checks the delivered work**; failed delivery **refunds** the buyer. Different trust problem (escrow + verification + dispute/refund vs instant settlement + receipt), different HSP usage (mandate as escrow authorization + verifier ACCEPT as release condition vs mandate as payment intent), plus a conversational chat UI for the hire/verify flow.

## 2. Architecture

```
User (chat UI) ──► Buyer Agent ──► HSP Mandate (EIP-712, buyer signs)
                                     │
                                     ▼
                              MilestoneEscrow (Foundry, chain 133)
                              - holds buyer funds per milestone
                              - release(milestone) requires verifier ACCEPT
                              - refund(milestone) on reject / timeout
                                     │
        Seller Agent ──► delivers work artifact per milestone
                                     │
        Verifier Agent ──► checks delivery vs milestone criteria
              (independent: reads artifact + criteria, no shared state
               with buyer/seller) → ACCEPT / REJECT + rationale
                                     │
                                     ▼
                              ReceiptRegistry (on-chain receipt per
                              milestone release; explorer-verifiable)
```

### 2.1 Contracts (Foundry, `contracts/`)
- `MockUSDC.sol` — ERC-20, 6 decimals, EIP-3009 `transferWithAuthorization` (so the x402-style gasless path is also demonstrable). Minter = deployer (test only).
- `MilestoneEscrow.sol` — `createJob(buyer, seller, verifier, token, milestones[])` where each milestone = `{amount, criteriaHash, deadline}`; `fund(jobId)` (buyer transfers token in); `submitDelivery(jobId, milestoneIdx, deliveryHash)` (seller); `verify(jobId, milestoneIdx, accept, rationaleHash)` (verifier only); `release` on ACCEPT (pays seller); `refund` on REJECT or deadline expiry (returns buyer). Events for every transition.
- `ReceiptRegistry.sol` — `recordReceipt(jobId, milestoneIdx, mandateHash, amount, verifierDecision)`; one receipt per milestone release; viewable on explorer.
- OpenZeppelin base (ERC20, Ownable/ReentrancyGuard). Full `forge test` coverage incl. happy path, reject→refund, double-release attempt, wrong-caller attempts, deadline expiry.

### 2.2 HSP layer (TypeScript, `service/hsp/`)
Faithful to the public guide (`hsp-index.mdx` §5–§9), behind a thin adapter:
- `mandate.ts` — EIP-712 mandate struct + signing (viem `privateKey` backend for test agents; `eip1193` path documented, not used in demo).
- `coordinator.ts` — local Coordinator stub implementing the guide's endpoints (`POST /payments`, `POST /payments/:id/observe`, `GET /payments/:id`, `GET /payments/:id/explain`, `GET /requirements`, `GET /chains`, `GET /stats`) against an in-memory/SQLite store. Same request/response shapes as the real Coordinator so the real one drops in.
- `verifier.ts` — local `HSPVerifier`-equivalent: ACCEPT iff `requiredCapabilities ⊆ satisfiedCapabilities` + receipt matches mandate (amount, token, recipient, chain) + adapter address pinned. Verdicts: ACCEPT / RETRYABLE / POLICY / PERMANENT.
- `adapter.ts` — `HspAdapter` interface (`pay`, `observe`, `status`, `verify`) with two implementations: `LocalHspAdapter` (now) and `RealHspAdapter` (later, wraps `@hsp/sdk` `HSPClient` when the repo lands). One-file swap.
- Settlement = buyer's own wallet broadcasts the ERC-20 transfer (zero-custody, per HSP). No service ever holds funds except the escrow contract, which is itself governed by the mandate + verifier decision.

### 2.3 Agent service (TypeScript, `service/agents/`)
- **Buyer agent** — parses chat intent ("hire agent X to do Y for $Z, N milestones") → builds mandate → signs → funds escrow → watches status.
- **Seller agent** — receives job, produces a deliverable per milestone (for the demo: a short written artifact, e.g. a market-research note — deterministic, verifiable content), submits `deliveryHash` on-chain.
- **Verifier agent** — independent: fetches delivery artifact + milestone criteria, checks them (content checks: artifact exists, addresses the criteria, length/quality heuristics + explicit checklist), posts ACCEPT/REJECT + rationale on-chain. No shared state with buyer/seller; its decision is the only release key.
- All three run as separate processes with separate test keypairs (fresh, mode 600, `service/keys/` — NEVER real wallets).

### 2.4 Web UI (`ui/`, static + small Node server)
- Chat panel: type a hire request, see the agent conversation (mandate created → escrow funded → delivery → verification → release/refund).
- Dashboard: jobs, mandates, milestones with live status, tx hashes (links to `testnet-explorer.hsk.xyz`), receipts, verifier rationales.
- Everything reads live on-chain state (no mocks in the demo path).

## 3. State machine (per milestone)

```
DRAFT → MANDATE_SIGNED → FUNDED → DELIVERED → VERIFYING → RELEASED (ACCEPT)
                                                        ↘ REFUNDED (REJECT or deadline)
```
Job SETTLED when all milestones reach RELEASED or REFUNDED; one on-chain receipt per RELEASED milestone.

## 4. Demo script (for the video)
1. **Happy path:** chat "hire seller to write a 300-word research note on HSK testnet USDC, 2 milestones, 2 mUSDC total" → mandate signed → escrow funded (tx) → seller delivers milestone 1 → verifier ACCEPTs → 1 mUSDC released (tx + receipt) → milestone 2 same → job SETTLED.
2. **Failure path:** seller delivers garbage/empty artifact for a milestone → verifier REJECTs with rationale → funds refunded to buyer (tx).
3. Show explorer links + receipts + the HSP mandate/explain trace in the UI.

## 5. Testing
- `forge test` (contracts, incl. attack paths: double-release, wrong verifier, expired deadline, non-buyer funding).
- End-to-end scripted run on chain 133 with real txs; record every tx hash in `TEST-RESULTS.md`.
- Failure-path run (reject → refund) recorded separately.

## 6. Submission pack (to parent by 2 Dec evening WIB)
- Public GitHub repo (parent creates it) with README (concept, architecture, HSP usage, chain/token note, how to run, demo links), contracts + service + UI, tests.
- Demo video (screen-recorded, demo-video skill discipline) + demo script.
- DoraHacks BUIDL draft (title, description, track, links).
- Mainnet deploy: NOT included — separate costed step, needs Danny's explicit approval.

## 7. Risks (from RESEARCH.md §7)
- R1 HSP sandbox organizer-gated → mitigated by adapter + guide-faithful implementation; organizer outreach in parallel (D4).
- R2 no USDC on 230315 / 230315 unreachable → chain 133 + mock USDC (D2/D3).
- R3 mainnet deploy mandatory to win/claim, costs real money → gated, costed separately.
- AgentSettle already submitted → differentiation front-and-center in README first paragraph + video opening.

## 8. KOREKSI 30 Nov 20:06 WIB (parent, riset lanjutan browser + curl live) — MENGGANTIKAN D2/D3/R2 di atas

- **Target chain PINDAH: 133 → 230315.** Chain 230315 HIDUP: explorer benar **https://testnet-explorer.hskchain.net/** (Blockscout; block ~36.428.596, 2 dtk/blok, ~49,8K tx/hari; API v2 stats terverifikasi live dari sandbox 20:07 — gas price 1,88 Gwei). Faucet benar **https://faucet.hskchain.net/faucet** — **1 test HSK per alamat per 24 jam**. URL di RESEARCH.md (`testnet.hashkeyscan.io`, `testnet.hashkeychain`) MATI (DNS tidak resolve).
- **RPC 230315 BELUM DITEMUKAN dari sandbox (20:07):** `https://testnet.hashkeychain/rpc` (chainlist) tidak menjawab dari sandbox (koneksi gagal, sama seperti RESEARCH.md §3); kandidat `https://testnet.hashkeychain.net/rpc`, `https://rpc.testnet.hashkeychain/rpc`, `https://rpc.hskchain.net`, `https://testnet-rpc.hskchain.net` semuanya kosong; proxy eth-rpc explorer (`/api/eth-rpc`) mengembalikan `{"result": null}` untuk `eth_chainId` — bukan RPC kerja. **Tugas builder kontrak: cari RPC 230315 yang benar** (cek docs.hskchain.net network tables, HashFans, chainlist live) dan catat di sini + di DEPLOYED-230315.md. Chain 133 tetap fallback bila RPC 230315 tidak ketemu (RPC 133 `https://testnet.hsk.xyz` live, chainId 0x85) — tapi JANGAN deploy final di 133 tanpa kabari parent.
- **Faucet 1 HSK/24 jam/alamat:** bila kurang untuk deploy + demo (deploy 3 kontrak + puluhan tx demo di gas ~2 Gwei — 1 HSK sangat cukup secara nominal), strategi multi-alamat test keypair (satu alamat per agen) — laporkan bila tetap kurang.
- **HSP QA sandbox BUKAN Coordinator/API key:** dari guide DoraHacks (agentic-payment-guide + tab Testnet Faucet & Tokens), HSP QA itu **PINNED KE ETHEREUM SEPOLIA** untuk pembayaran USDC (USDC Sepolia `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`); HSK testnet cuma buat gas/deploy. Akses QA lewat **IP ALLOWLIST** (tim kasih IP-nya, HSP Ops allowlist; endpoint MCP `https://mcp-qa.hashkeymerchant.com/`). App Key/Secret dikelola server, tidak perlu diminta.
- **JALUR ALLOWLIST TIDAK DITEMPUH — jangan buang waktu:** (a) egress IP sandbox MUTER tiap request (ifconfig.me `2606:54c1:1:516::26a:d3` vs halaman Cloudflare `2606:54c1:1:9ba::62:10d` — beda); IP allowlist butuh IP stabil, kita tidak punya. (b) `mcp-qa.hashkeymerchant.com/health` dari sandbox curl = HTTP 403 Cloudflare-blocked. (c) Q&A DoraHacks: tim Track 2 lain sudah minta allowlist sejak 23 Nov dan SEMUANYA 0 balasan.
- **Desain adapter: get_chain_config-driven** (jangan hardcode chain/token — guide bilang pakai nilai dari `get_chain_config`). Di README/submission tulis transparan: QA allowlist tidak dapat diakses tanpa IP statis; adapter mengikuti wire protocol HSP persis dari guide resmi; bila kredensial/allowlist datang, swap adapter satu file.
- Kanal organizer (untuk parent): grup Telegram support https://t.me/+o8jNDBE_cf44NWFl + Q&A https://dorahacks.io/hackathon/hskchainseoul/qa.

## 8.1 HASIL BURUAN RPC 230315 (builder kontrak, 30 Nov ~20:10–20:15 WIB) — TIDAK ADA RPC PUBLIK

- **Tidak ada satu pun RPC publik 230315 di sumber mana pun** (docs, HashFans, chainlist live, web search,
  probe langsung semua kandidat host). Satu-satunya permukaan 230315 yang hidup: explorer API v2
  (read-only) + halaman faucet.
- **Bukti identitas chain:** di tinggi 36428512, RPC 133 (`testnet.hsk.xyz`, `testnet.hashkeychain.net`)
  kembalikan hash blok `0xffcb77af…`, sedangkan explorer API v2 kembalikan `0xd7f9d4d9…` — tinggi sama,
  hash beda = dua chain berbeda. Explorer mengindeks 230315; semua RPC yang bisa dijangkau melayani 133.
- **`https://testnet.hashkeychain.net` (root, tanpa `/rpc`) ADALAH RPC — tapi chain 133** (`eth_chainId`
  `0x85`, hash blok identik dengan `testnet.hsk.xyz`). Jangan tertukar: ini BUKAN RPC 230315.
- **Proxy eth-rpc explorer (`/api/eth-rpc`) BISA broadcast** (`eth_sendRawTransaction` didukung, dibuktikan
  error "failed to decode signed transaction" untuk bytes sampah; `eth_estimateGas` jalan dengan 2 param)
  — **tapi proxy itu terhubung ke node 133** (hash blok via proxy = hash 133). Deploy lewat proxy = deploy ke
  133. JANGAN dipakai untuk deploy final 230315. `eth_chainId` di proxy kembalikan `{"result": null}`.
- **Faucet (`faucet.hskchain.net`) TIDAK BISA via curl:** backend `https://faucet-api.hashkeychain.net`,
  claim `POST /api/faucet/drip` + **reCAPTCHA v2** (site key `6Lfzh00qAAAAAJe7RsbZBypLTlQ6zXOpke9IKRBc`,
  HMAC-signed). Butuh browser: connect wallet + selesaikan captcha. Detail + alamat deployer ada di
  `contracts/DEPLOYED-230315.md` §1 Blocker B.
- **Deploy script sudah tervalidasi di anvil lokal chainId 230315** (3 kontrak + wiring + mint 1000 mUSDC;
  total gas 6.380.346 ≈ 0,0128 tHSK @2 Gwei — 1 tHSK dari faucet sangat cukup). Begitu RPC 230315 + gas
  didapat, deploy = satu perintah `forge script` (lihat `contracts/DEPLOYED-230315.md` §2).
- Opsi RPC cadangan: akun gratis GetBlock (HSk testnet endpoint; belum terverifikasi apakah 133/230315),
  atau minta URL RPC ke organizer. Fallback 133 HANYA dengan OK eksplisit parent.
