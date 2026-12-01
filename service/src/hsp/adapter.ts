/**
 * HSP Adapter — the ONE file swapped when the real @hsp/sdk lands.
 *
 * Interface (guide §4: one-call pay() + independent verify()):
 *   pay()     — build + sign mandate, register with Coordinator,
 *               broadcast the ERC-20 transfer from the payer's OWN
 *               wallet (zero-custody), ask the Coordinator to observe,
 *               return a handle with paymentId (= mandateHash) + txHash.
 *   observe() — ask the Coordinator to observe a settlement tx.
 *   status()  — GET /payments/:id.
 *   verify()  — local HSPVerifier check (never trust the Coordinator's
 *               word alone, guide §6).
 *
 * Two implementations:
 *   LocalHspAdapter — NOW. Talks to the local Coordinator stub
 *     (in-process or over HTTP) + local verifier + viem wallet client.
 *     Settlement = the buyer's own wallet broadcasting the ERC-20
 *     transfer. In SettleSafe the transfer's recipient is the
 *     MilestoneEscrow contract (funding), NOT the seller directly —
 *     the escrow releases to the seller per milestone after the
 *     verifier ACCEPTs. Use `payToEscrow()` for that path.
 *   RealHspAdapter — LATER. STUB ONLY: it throws NotConfiguredError
 *     until HSP_COORDINATOR_URL + HSP_API_KEY are set AND the
 *     organizer's @hsp/sdk repo is available (guide §12: the SDK is
 *     "distributed as a repository for the hackathon (not yet on
 *     npm)"). The commented code inside shows EXACTLY where
 *     `new HSPClient(...)` goes — no fake integration is claimed.
 */
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { CHAIN, CHAIN_ID, EXPLORER_URL, HSP_COORDINATOR_URL, RPC_URL, PINNED_ADAPTER_ADDRESS } from '../config.js';
import { mandateHash, signMandate, CAPS, type Mandate, type SignedMandate } from './mandate.js';
import { LocalCoordinator, serializeMandate } from './coordinator.js';
import { HSPVerifier, type Attestation, type Receipt, type Verdict } from './verifier.js';

export const ERC20_ABI = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
]);

export interface PayParams {
  to: `0x${string}`;
  token: `0x${string}`;
  amount: bigint;
  chainId?: bigint;
  nonce?: bigint;
  expiry?: bigint;
  requiredCapabilities?: string[];
}

export interface PayHandle {
  paymentId: Hex;
  txHash: Hex;
  status: string;
  mandate: Mandate;
  signature: Hex;
}

export interface HspAdapter {
  readonly kind: string;
  pay(params: PayParams): Promise<PayHandle>;
  observe(paymentId: Hex, txHash: Hex): Promise<{ status: string; outcomeClass?: string }>;
  status(paymentId: Hex): Promise<Record<string, unknown>>;
  verify(mandate: Mandate, receipt: Receipt | null, attestations?: Attestation[]): Promise<Verdict>;
}

export class NotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotConfiguredError';
  }
}

function defaultExpiry(): bigint {
  return BigInt(Math.floor(Date.now() / 1000) + 3600);
}

/** Minimal chain object for viem (no viem preset ships HSK; values
 *  flow from the CHAINS table in config.ts). */
export function hskTestnetChain() {
  return {
    id: CHAIN_ID,
    name: CHAIN.name,
    nativeCurrency: { name: 'HSK', symbol: 'tHSK', decimals: 18 },
    rpcUrls: { default: { http: [RPC_URL] } },
    blockExplorers: {
      default: { name: 'HSK Explorer', url: EXPLORER_URL },
    },
  } as const;
}

// ---------------------------------------------------------------------------
// Local adapter (used now)
// ---------------------------------------------------------------------------

export interface LocalAdapterOptions {
  account: PrivateKeyAccount;
  /** In-process coordinator (default) or leave unset to talk HTTP. */
  coordinator?: LocalCoordinator;
  coordinatorUrl?: string;
  /** Adapter address to pin for verification. Defaults to the
   *  coordinator's own adapter address (in-process) or
   *  PINNED_ADAPTER_ADDRESS from config (HTTP mode). */
  pinnedAdapterAddress?: `0x${string}`;
  publicClient?: PublicClient;
  walletClient?: WalletClient;
}

export class LocalHspAdapter implements HspAdapter {
  readonly kind = 'local';
  private readonly account: PrivateKeyAccount;
  private readonly coordinator?: LocalCoordinator;
  private readonly coordinatorUrl: string;
  private readonly pinnedAdapterAddress: `0x${string}`;
  private readonly publicClient: PublicClient;
  private readonly walletClient: WalletClient;
  private nonceCounter = 0n;

  constructor(opts: LocalAdapterOptions) {
    this.account = opts.account;
    this.coordinator = opts.coordinator;
    this.coordinatorUrl = opts.coordinatorUrl ?? HSP_COORDINATOR_URL;
    this.pinnedAdapterAddress =
      opts.pinnedAdapterAddress ??
      (opts.coordinator
        ? opts.coordinator.adapterAddress
        : PINNED_ADAPTER_ADDRESS);
    const chain = hskTestnetChain();
    this.publicClient =
      opts.publicClient ??
      (createPublicClient({ chain, transport: http(RPC_URL) }) as unknown as PublicClient);
    this.walletClient =
      opts.walletClient ??
      (createWalletClient({ account: this.account, chain, transport: http(RPC_URL) }) as unknown as WalletClient);
  }

  /** Build + sign the mandate (payer = this account). */
  async buildSignedMandate(params: PayParams): Promise<SignedMandate> {
    const mandate: Omit<Mandate, 'payer'> = {
      recipient: params.to,
      token: params.token,
      amount: params.amount,
      chainId: params.chainId ?? BigInt(CHAIN_ID),
      // Local nonce: wall-clock-based + counter so parallel demo runs
      // never collide. The Coordinator ALSO rejects reused nonces.
      nonce: params.nonce ?? BigInt(Date.now()) * 1000n + this.nonceCounter++,
      expiry: params.expiry ?? defaultExpiry(),
      requiredCapabilities: params.requiredCapabilities ?? [],
    };
    return signMandate(this.account, mandate);
  }

  async pay(params: PayParams): Promise<PayHandle> {
    const signed = await this.buildSignedMandate(params);
    await this.register(signed);
    // Zero-custody settlement: the payer's OWN wallet broadcasts the
    // ERC-20 transfer (guide §1, §4). No service ever holds funds.
    const txHash = await this.walletClient.writeContract({
      address: params.token,
      abi: ERC20_ABI,
      functionName: 'transfer',
      args: [params.to, params.amount],
      account: this.account,
      chain: hskTestnetChain(),
    } as never);
    const observed = await this.observe(signed.mandateHash, txHash as Hex);
    return {
      paymentId: signed.mandateHash,
      txHash: txHash as Hex,
      status: observed.status,
      mandate: signed.mandate,
      signature: signed.signature,
    };
  }

  async register(signed: SignedMandate): Promise<void> {
    if (this.coordinator) {
      const { status, body } = await this.coordinator.registerPayment({
        mandate: signed.mandate,
        signature: signed.signature,
      });
      if (status >= 400) throw new Error(`coordinator register failed: ${JSON.stringify(body)}`);
      return;
    }
    const res = await fetch(`${this.coordinatorUrl}/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mandate: serializeMandate(signed.mandate),
        signature: signed.signature,
      }),
    });
    if (!res.ok) throw new Error(`coordinator register failed: ${res.status} ${await res.text()}`);
  }

  async observe(paymentId: Hex, txHash: Hex) {
    if (this.coordinator) {
      const { body } = await this.coordinator.observePayment(paymentId, { txHash });
      return { status: body.status as string, outcomeClass: body.outcomeClass as string | undefined };
    }
    const res = await fetch(`${this.coordinatorUrl}/payments/${paymentId}/observe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ txHash }),
    });
    const body = (await res.json()) as { status: string; outcomeClass?: string };
    return { status: body.status, outcomeClass: body.outcomeClass };
  }

  async status(paymentId: Hex): Promise<Record<string, unknown>> {
    if (this.coordinator) {
      return this.coordinator.getPayment(paymentId).body;
    }
    const res = await fetch(`${this.coordinatorUrl}/payments/${paymentId}`);
    return (await res.json()) as Record<string, unknown>;
  }

  async verify(mandate: Mandate, receipt: Receipt | null, attestations: Attestation[] = []): Promise<Verdict> {
    const verifier = new HSPVerifier({ adapterAddress: this.pinnedAdapterAddress });
    return verifier.verify(mandate, receipt, attestations);
  }
}

// ---------------------------------------------------------------------------
// Real adapter (STUB — do not use until the organizer ships the SDK)
// ---------------------------------------------------------------------------

export class RealHspAdapter implements HspAdapter {
  readonly kind = 'real';
  constructor() {
    const url = process.env.HSP_COORDINATOR_URL;
    const key = process.env.HSP_API_KEY;
    if (!url || !key) {
      throw new NotConfiguredError(
        'RealHspAdapter not configured — set HSP_COORDINATOR_URL + HSP_API_KEY ' +
          '(organizer-issued, guide §12; none public as of 30 Nov 2026).',
      );
    }
    throw new NotConfiguredError(
      'RealHspAdapter not configured — @hsp/sdk is not available: the SDK is ' +
        'distributed as a repository by the organizer (guide §4/§12, "not yet ' +
        'on npm") and no repo link is public yet. When it lands, wire it in ' +
        'HERE (see the commented HSPClient sketch below) and flip ' +
        'HSP_ADAPTER=real. Do NOT claim a live Coordinator integration ' +
        'until that swap is done and a real payment settles.',
    );
  }

  // --- Where HSPClient goes when the organizer's SDK repo lands --------
  // import { HSPClient } from '@hsp/sdk';
  // import { resolveChain } from '@hsp/core/chains/index';
  // const chain = resolveChain('hashkey-testnet');
  // const hsp = new HSPClient({
  //   coordinatorUrl: process.env.HSP_COORDINATOR_URL!,
  //   apiKey: process.env.HSP_API_KEY!,
  //   signer: { kind: 'privateKey', privateKey: process.env.HSP_PRIVATE_KEY as `0x${string}` },
  //   chain,
  // });
  // pay():    const handle = await hsp.pay({ to, amount }); return handle;
  // observe(): await hsp.observe(paymentId, txHash)  // per guide §9
  // status():  await hsp.status(paymentId)
  // verify():  new HSPVerifier({ chain, adapterAddress }).verify(...)
  // ----------------------------------------------------------------------

  async pay(): Promise<PayHandle> {
    throw new NotConfiguredError('RealHspAdapter is a stub — see constructor.');
  }
  async observe(): Promise<{ status: string }> {
    throw new NotConfiguredError('RealHspAdapter is a stub — see constructor.');
  }
  async status(): Promise<Record<string, unknown>> {
    throw new NotConfiguredError('RealHspAdapter is a stub — see constructor.');
  }
  async verify(): Promise<Verdict> {
    throw new NotConfiguredError('RealHspAdapter is a stub — see constructor.');
  }
}

/** Factory: HSP_ADAPTER=local (default) | real. The swap is one env
 *  var / one call site — everything else talks to `HspAdapter`. */
export function createAdapter(account: PrivateKeyAccount, opts: Partial<LocalAdapterOptions> = {}): HspAdapter {
  if ((process.env.HSP_ADAPTER ?? 'local') === 'real') return new RealHspAdapter();
  return new LocalHspAdapter({ account, ...opts });
}

export { CAPS, mandateHash };
export type { SignedMandate };
