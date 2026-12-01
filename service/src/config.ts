/**
 * SettleSafe — central configuration.
 *
 * ALL contract addresses are PLACEHOLDERS until the parallel contract
 * builder publishes the real deployment (chain 133). Swap them in here —
 * this is the ONLY file that carries deployed addresses; nothing else in
 * the service hardcodes a contract address.
 *
 * NEVER put a real wallet here. Agent keypairs live in `service/keys/`
 * (mode 600, never committed) and are loaded via `src/keys.ts`.
 */

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;

/** Chain table — ONE testnet: chain 133.
 *
 *  CORRECTION 1 Dec ~08:40 WIB (admin Ray Yoon, Telegram support
 *  group + live verification): the REAL HSK Chain Testnet is chain
 *  ID **133**, NOT 230315. Official docs
 *  https://docs.hskchain.net/docs/Build-on-HashKey-Chain/network-info
 *  list Testnet ChainID 133, RPC https://testnet.hsk.xyz, Explorer
 *  https://testnet-explorer.hskchain.net. eth_chainId on
 *  testnet.hsk.xyz = 0x85, and block 36428512's hash matches on the
 *  official RPC and the explorer proxy. The 230315 number from the
 *  first research pass was WRONG (stale/wrong testnet data) — it is
 *  removed from this table entirely; nothing in this repo targets
 *  230315 anymore. The earlier "two chains" reading (same height,
 *  different hash between RPC and explorer API v2) was a misread —
 *  there is one testnet, 133.
 *
 *  Mainnet (177) is NEVER a target for this service without Danny's
 *  explicit approval — do not point this config at 177.
 *
 *  HSP QA note: the organizer's HSP QA is Sepolia-pinned (USDC
 *  Sepolia 0x1c7D…7238) + IP-ALLOWLIST access via MCP
 *  mcp-qa.hashkeymerchant.com — NOT a Coordinator URL + API key.
 *  Allowlisting is impossible from this sandbox (egress IP rotates
 *  per request + mcp-qa 403s Cloudflare), and other Track 2 teams
 *  asking since 23 Nov got 0 replies in the DoraHacks Q&A. So: no
 *  live HSP path exists for us; the local adapter + mock USDC
 *  posture stands (see service/README.md). */
export const CHAINS = {
  133: {
    name: 'HashKey Chain Testnet',
    rpcUrl: 'https://testnet.hsk.xyz',
    explorerUrl: 'https://testnet-explorer.hskchain.net',
    faucetUrl: 'https://faucet.hsk.xyz/faucet',
    usdc: '0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6' as const, // verified live 30 Nov
  },
} as const;

export const CHAIN_ID = Number(process.env.HSK_CHAIN_ID ?? 133);
export const CHAIN = CHAINS[CHAIN_ID as keyof typeof CHAINS] ?? CHAINS[133];
export const RPC_URL = process.env.HSK_RPC_URL ?? CHAIN.rpcUrl;
export const EXPLORER_URL =
  process.env.HSK_EXPLORER_URL ?? CHAIN.explorerUrl;

/** get_chain_config-driven access (DESIGN.md §8): every module reads
 *  chainId / RPC / explorer / token from HERE, never from a hardcoded
 *  literal. Pass an explicit chainId to read another chain's config
 *  (e.g. the 133 fallback) without touching globals. */
export function getChainConfig(chainId: number = CHAIN_ID) {
  const c = CHAINS[chainId as keyof typeof CHAINS];
  if (!c) throw new Error(`Unknown chain ${chainId} — known: ${Object.keys(CHAINS).join(', ')}`);
  return { chainId, ...c };
}

/** HSP QA (organizer) — Sepolia-pinned, NOT HSK (DESIGN.md §8).
 *  Real HSP QA payments settle USDC on Ethereum Sepolia
 *  (0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238); HSK testnet is only
 *  for gas/deploy. Access is via IP ALLOWLIST (MCP
 *  https://mcp-qa.hashkeymerchant.com/) — NOT pursued: sandbox egress
 *  IP rotates per request, mcp-qa 403s Cloudflare from here, and
 *  Track 2 teams asking since 23 Nov got 0 replies. Documented here
 *  so nobody "fixes" the adapter by pointing it at Sepolia. */
export const HSP_QA_SEPOLIA_USDC =
  '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' as const;
export const HSP_QA_MCP_URL = 'https://mcp-qa.hashkeymerchant.com/' as const;

/**
 * Deployed contract addresses — PLACEHOLDER zero addresses.
 * The contract builder fills these in after deploying MilestoneEscrow,
 * ReceiptRegistry and MockUSDC on chain 133. `isOnchainConfigured()`
 * gates every on-chain call: while any address is zero, the agents and
 * the demo run in OFFLINE (simulated-settlement) mode and say so.
 */
export const DEPLOYED_ADDRESSES = {
  /** MilestoneEscrow — createJob / fund / submitDelivery / verify. */
  milestoneEscrow:
    (process.env.MILESTONE_ESCROW_ADDRESS ?? ZERO_ADDRESS) as `0x${string}`,
  /** ReceiptRegistry — recordReceipt per released milestone. */
  receiptRegistry:
    (process.env.RECEIPT_REGISTRY_ADDRESS ?? ZERO_ADDRESS) as `0x${string}`,
  /** MockUSDC (6 decimals, EIP-3009) deployed by the team. */
  mockUsdc:
    (process.env.MOCK_USDC_ADDRESS ?? ZERO_ADDRESS) as `0x${string}`,
} as const;

/** Real testnet USDC — on chain 133, verified live 30 Nov 2026
 *  (RESEARCH.md §2). The demo token is always MockUSDC (deployed
 *  by us); the real 133-USDC is documented here for reference and
 *  used only as a fallback settlement token when no MockUSDC is
 *  deployed yet. */
export const REAL_USDC_133 =
  '0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6' as const;

/** Token actually used for settlement.
 *  MockUSDC when deployed; the real 133-USDC ONLY when no MockUSDC
 *  is deployed yet; otherwise the zero-address placeholder (a mandate
 *  naming a token that does not exist on the target chain would be
 *  worse than an obvious placeholder — the buyer logs a warning). */
export const SETTLEMENT_TOKEN: `0x${string}` =
  DEPLOYED_ADDRESSES.mockUsdc !== ZERO_ADDRESS
    ? DEPLOYED_ADDRESSES.mockUsdc
    : CHAIN_ID === 133
      ? (REAL_USDC_133 as `0x${string}`)
      : (ZERO_ADDRESS as `0x${string}`);

/** HSP adapter selection: `local` (default, this repo) or `real`
 *  (throws NotConfigured until the organizer's @hsp/sdk + Coordinator
 *  credentials exist — see src/hsp/adapter.ts). */
export const HSP_ADAPTER = (process.env.HSP_ADAPTER ?? 'local') as
  | 'local'
  | 'real';

/** Local Coordinator stub base URL (in-process default) / real one. */
export const HSP_COORDINATOR_URL =
  process.env.HSP_COORDINATOR_URL ?? 'http://127.0.0.1:8787';

/** Adapter address pinned for independent verification (guide §6).
 *  PLACEHOLDER: replace with the address returned by
 *  GET <COORDINATOR_URL>/chains once a real Coordinator exists, or with
 *  the local adapter key's address when running the stub. */
export const PINNED_ADAPTER_ADDRESS =
  (process.env.HSP_PINNED_ADAPTER_ADDRESS ?? ZERO_ADDRESS) as `0x${string}`;

/** On-chain mode is ON only when explicitly requested AND all three
 *  contract addresses are real. Anything else => offline/simulated. */
export function isOnchainConfigured(): boolean {
  return (
    process.env.SETTLESAFE_ONCHAIN === '1' &&
    DEPLOYED_ADDRESSES.milestoneEscrow !== ZERO_ADDRESS &&
    DEPLOYED_ADDRESSES.receiptRegistry !== ZERO_ADDRESS &&
    DEPLOYED_ADDRESSES.mockUsdc !== ZERO_ADDRESS
  );
}
