/**
 * Local Coordinator stub (guide §9).
 *
 * This is a LOCAL stand-in for the organizer-hosted sandbox
 * Coordinator. It implements the guide's endpoints with the SAME
 * request/response shapes so the real Coordinator drops in later —
 * but it runs on this machine, signs observations with a local test
 * key, and observes NOTHING on-chain by itself: `observe` records the
 * tx hash the caller supplies and runs the local verifier over it.
 *
 * DO NOT present this as the live HSP Coordinator. The README says so
 * in plain language, and so does every response's `coordinator` field.
 *
 * Endpoints (guide §9):
 *   POST /payments                 register a signed mandate (+ attestations)
 *   POST /payments/:id/observe     ask to observe a settlement tx
 *   GET  /payments/:id             payment status + stored triple
 *   GET  /payments/:id/explain     label-resolved decision trace
 *   GET  /requirements?chain=      requirement advertisement
 *   GET  /chains                   chain registry + adapter address to pin
 *   GET  /stats                    public aggregate dashboard
 *
 * Status flow: REGISTERED → OBSERVED → SETTLED.
 * `observe` answers 202 while the tx is still confirming (guide §10);
 * here "confirming" means the caller has not supplied a txHash yet.
 * A payment becomes SETTLED only when the local verifier ACCEPTs the
 * receipt; a POLICY/PERMANENT verdict leaves it OBSERVED with the
 * decision attached (visible via /explain).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import {
  mandateHash,
  verifyMandateSignature,
  type Mandate,
  type SignedMandate,
} from './mandate.js';
import {
  RECEIPT_TYPES,
  receiptDomain,
  verify as verifyPayment,
  type Attestation,
  type Receipt,
  type Verdict,
} from './verifier.js';
import { CHAIN, CHAIN_ID, RPC_URL, PINNED_ADAPTER_ADDRESS } from '../config.js';

export type PaymentStatus = 'REGISTERED' | 'OBSERVED' | 'SETTLED';

export interface PaymentRecord {
  paymentId: Hex;
  status: PaymentStatus;
  mandate: Mandate;
  signature: Hex;
  attestations: Attestation[];
  receipt: Receipt | null;
  verdict: Verdict | null;
  txHash: Hex | '';
  createdAt: string;
  updatedAt: string;
}

export interface CoordinatorOptions {
  /** Account that signs receipts ("the adapter"). Defaults to an
   *  ephemeral throwaway if not given — the address is then reported
   *  by GET /chains and must be pinned by verifiers from THERE. */
  adapterAccount?: PrivateKeyAccount;
  chainId?: number;
  /** Capabilities the local adapter's receipts claim to prove. */
  adapterCapabilities?: string[];
}

export class LocalCoordinator {
  readonly chainId: number;
  readonly adapterAddress: `0x${string}`;
  private readonly adapterAccount?: PrivateKeyAccount;
  private readonly adapterCapabilities: string[];
  private readonly payments = new Map<string, PaymentRecord>();
  private readonly usedNonces = new Set<string>();

  constructor(opts: CoordinatorOptions = {}) {
    this.chainId = opts.chainId ?? CHAIN_ID;
    this.adapterAccount = opts.adapterAccount;
    this.adapterAddress =
      opts.adapterAccount?.address ??
      (PINNED_ADAPTER_ADDRESS !== '0x0000000000000000000000000000000000000000'
        ? PINNED_ADAPTER_ADDRESS
        : '0x0000000000000000000000000000000000000000');
    this.adapterCapabilities = opts.adapterCapabilities ?? [
      'proves:settlement-verified',
    ];
  }

  get coordinatorKind(): string {
    return 'local-stub (NOT the organizer HSP Coordinator)';
  }

  /** POST /payments — register a signed mandate. */
  async registerPayment(body: {
    mandate: Mandate;
    signature: Hex;
    attestations?: Attestation[];
  }): Promise<{ status: number; body: Record<string, unknown> }> {
    const { mandate, signature, attestations = [] } = body;
    if (!mandate || !signature) {
      return { status: 400, body: { error: 'mandate and signature are required' } };
    }
    const { valid } = await verifyMandateSignature({ mandate, signature, mandateHash: mandateHash(mandate) });
    if (!valid) {
      return { status: 400, body: { error: 'mandate signature does not recover to mandate.payer' } };
    }
    const paymentId = mandateHash(mandate);
    const nonceKey = `${mandate.payer.toLowerCase()}:${mandate.nonce}`;
    if (this.usedNonces.has(nonceKey)) {
      return { status: 409, body: { error: `nonce ${mandate.nonce} already used by payer ${mandate.payer}` } };
    }
    if (this.payments.has(paymentId)) {
      return { status: 409, body: { error: `payment ${paymentId} already registered` } };
    }
    this.usedNonces.add(nonceKey);
    const now = new Date().toISOString();
    this.payments.set(paymentId, {
      paymentId,
      status: 'REGISTERED',
      mandate,
      signature,
      attestations,
      receipt: null,
      verdict: null,
      txHash: '',
      createdAt: now,
      updatedAt: now,
    });
    return {
      status: 201,
      body: { paymentId, status: 'REGISTERED', coordinator: this.coordinatorKind },
    };
  }

  /**
   * POST /payments/:id/observe — observe a settlement tx.
   * Body: { txHash }. Without a txHash the answer is 202 (guide §10:
   * "observe answers 202 while the tx is still confirming").
   * With a txHash we build the adapter receipt, run the local verifier,
   * and move to SETTLED on ACCEPT.
   */
  async observePayment(
    paymentId: string,
    body: { txHash?: Hex },
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const rec = this.payments.get(paymentId.toLowerCase());
    if (!rec) return { status: 404, body: { error: `payment ${paymentId} not found` } };
    if (!body.txHash) {
      return {
        status: 202,
        body: { paymentId, status: rec.status, detail: 'tx still confirming — retry observe with txHash' },
      };
    }
    const receipt = await this.buildReceipt(rec, body.txHash);
    rec.receipt = receipt;
    rec.txHash = body.txHash;
    rec.status = 'OBSERVED';
    rec.updatedAt = new Date().toISOString();
    const verdict = await verifyPayment(rec.mandate, receipt, rec.attestations, {
      adapterAddress: this.adapterAddress,
    });
    rec.verdict = verdict;
    if (verdict.ok) {
      rec.status = 'SETTLED';
      rec.updatedAt = new Date().toISOString();
    }
    return {
      status: 200,
      body: {
        paymentId,
        status: rec.status,
        txHash: body.txHash,
        outcomeClass: verdict.outcomeClass,
        coordinator: this.coordinatorKind,
      },
    };
  }

  /** GET /payments/:id */
  getPayment(paymentId: string): { status: number; body: Record<string, unknown> } {
    const rec = this.payments.get(paymentId.toLowerCase());
    if (!rec) return { status: 404, body: { error: `payment ${paymentId} not found` } };
    return {
      status: 200,
      body: {
        paymentId: rec.paymentId,
        status: rec.status,
        txHash: rec.txHash || undefined,
        mandate: serializeMandate(rec.mandate),
        receipt: rec.receipt ? serializeReceipt(rec.receipt) : null,
        attestations: rec.attestations,
        outcomeClass: rec.verdict?.outcomeClass ?? null,
        coordinator: this.coordinatorKind,
      },
    };
  }

  /** GET /payments/:id/explain — label-resolved decision trace. */
  explainPayment(paymentId: string): { status: number; body: Record<string, unknown> } {
    const rec = this.payments.get(paymentId.toLowerCase());
    if (!rec) return { status: 404, body: { error: `payment ${paymentId} not found` } };
    return {
      status: 200,
      body: {
        paymentId: rec.paymentId,
        status: rec.status,
        outcomeClass: rec.verdict?.outcomeClass ?? 'RETRYABLE',
        trace: rec.verdict?.trace ?? [
          'RETRYABLE: no receipt yet — settlement not observed',
        ],
        missingCapabilities: rec.verdict?.missingCapabilities ?? [],
        coordinator: this.coordinatorKind,
      },
    };
  }

  /** GET /requirements?chain= — requirement advertisement. */
  requirements(chain?: string): Record<string, unknown> {
    const chainId = chain ? Number(chain) : this.chainId;
    return {
      chain: chainId,
      chainName: CHAIN.name,
      requiredCapabilities: [],
      note: 'Public payment profile: empty required set. Compliant profile would require attests:kyc + attests:sanctions (guide §5).',
      coordinator: this.coordinatorKind,
    };
  }

  /** GET /chains — chain registry + adapter address to pin. */
  chains(): Record<string, unknown> {
    return {
      chains: [
        {
          chainId: this.chainId,
          name: CHAIN.name,
          rpcUrl: RPC_URL,
          adapterAddress: this.adapterAddress,
        },
      ],
      pinFromHere: 'Pin adapterAddress out-of-band for independent verification (guide §6).',
      coordinator: this.coordinatorKind,
    };
  }

  /** GET /stats — public aggregate dashboard. */
  stats(): Record<string, unknown> {
    const byStatus: Record<string, number> = {};
    for (const rec of this.payments.values()) {
      byStatus[rec.status] = (byStatus[rec.status] ?? 0) + 1;
    }
    return {
      totalPayments: this.payments.size,
      byStatus,
      chainId: this.chainId,
      coordinator: this.coordinatorKind,
    };
  }

  /** Build + (if an adapter key is configured) sign the receipt.
   *  This is the SINGLE place receipts are signed, using the canonical
   *  9-field encoding the verifier recovers against. */
  private async buildReceipt(rec: PaymentRecord, txHash: Hex): Promise<Receipt> {
    const receipt: Receipt = {
      mandateHash: rec.paymentId,
      txHash,
      from: rec.mandate.payer,
      to: rec.mandate.recipient,
      token: rec.mandate.token,
      amount: rec.mandate.amount,
      chainId: rec.mandate.chainId,
      adapterAddress: this.adapterAddress,
      satisfiedCapabilities: [...this.adapterCapabilities],
    };
    if (this.adapterAccount) {
      const message = {
        mandateHash: receipt.mandateHash,
        txHash: receipt.txHash as Hex,
        from: receipt.from,
        to: receipt.to,
        token: receipt.token,
        amount: receipt.amount,
        chainId: receipt.chainId,
        adapterAddress: receipt.adapterAddress,
        satisfiedCapabilities: receipt.satisfiedCapabilities,
      };
      receipt.signature = await this.adapterAccount.signTypedData({
        domain: receiptDomain(receipt.chainId),
        types: RECEIPT_TYPES,
        primaryType: 'Receipt',
        message,
      });
    }
    return receipt;
  }
}

/** JSON-safe serialization (bigints → decimal strings). */
export function serializeMandate(m: Mandate): Record<string, unknown> {
  return { ...m, amount: m.amount.toString(), chainId: m.chainId.toString(), nonce: m.nonce.toString(), expiry: m.expiry.toString() };
}
export function serializeReceipt(r: Receipt): Record<string, unknown> {
  return { ...r, amount: r.amount.toString(), chainId: r.chainId.toString() };
}

/** Parse a JSON mandate back (string amounts → bigint). Used by the
 *  HTTP server for POST /payments bodies. */
export function parseMandate(raw: Record<string, unknown>): Mandate {
  return {
    payer: raw.payer as `0x${string}`,
    recipient: raw.recipient as `0x${string}`,
    token: raw.token as `0x${string}`,
    amount: BigInt(raw.amount as string),
    chainId: BigInt(raw.chainId as string | number),
    nonce: BigInt(raw.nonce as string | number),
    expiry: BigInt(raw.expiry as string | number),
    requiredCapabilities: (raw.requiredCapabilities as string[]) ?? [],
  };
}

// ---------------------------------------------------------------------------
// HTTP server — the stub as a runnable process (`npm run coordinator`).
// No framework dependency: plain node:http, JSON in/out.
// ---------------------------------------------------------------------------

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

export function createCoordinatorServer(coordinator: LocalCoordinator) {
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      if (req.method === 'POST' && path === '/payments') {
        const body = await readJson(req);
        const { status, body: out } = await coordinator.registerPayment({
          mandate: parseMandate(body.mandate as Record<string, unknown>),
          signature: body.signature as Hex,
          attestations: (body.attestations as Attestation[]) ?? [],
        });
        return send(status, out);
      }
      const observeMatch = path.match(/^\/payments\/(0x[0-9a-fA-F]+)\/observe$/);
      if (req.method === 'POST' && observeMatch) {
        const body = await readJson(req);
        const { status, body: out } = await coordinator.observePayment(
          observeMatch[1],
          { txHash: body.txHash as Hex | undefined },
        );
        return send(status, out);
      }
      const explainMatch = path.match(/^\/payments\/(0x[0-9a-fA-F]+)\/explain$/);
      if (req.method === 'GET' && explainMatch) {
        const { status, body: out } = coordinator.explainPayment(explainMatch[1]);
        return send(status, out);
      }
      const getMatch = path.match(/^\/payments\/(0x[0-9a-fA-F]+)$/);
      if (req.method === 'GET' && getMatch) {
        const { status, body: out } = coordinator.getPayment(getMatch[1]);
        return send(status, out);
      }
      if (req.method === 'GET' && path === '/requirements') {
        return send(200, coordinator.requirements(url.searchParams.get('chain') ?? undefined));
      }
      if (req.method === 'GET' && path === '/chains') return send(200, coordinator.chains());
      if (req.method === 'GET' && path === '/stats') return send(200, coordinator.stats());
      if (req.method === 'GET' && path === '/docs') {
        return send(200, { note: 'Local Coordinator stub. See service/README.md — this is NOT the live HSP Coordinator.' });
      }
      return send(404, { error: `unknown route ${req.method} ${path}` });
    } catch (e) {
      return send(400, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  return server;
}

/** Standalone entry: `node dist/hsp/coordinator-server.js [port]`.
 *  The adapter key comes from SETTLESAFE_KEYS_DIR/adapter.key when
 *  present; without it the stub runs unsigned (receipts carry no
 *  signature — the verifier notes that and still checks everything
 *  else). */
export async function main(): Promise<void> {
  const { loadAccount } = await import('../keys.js');
  let adapterAccount: PrivateKeyAccount | undefined;
  try {
    adapterAccount = loadAccount('adapter');
  } catch {
    console.log('[coordinator] no adapter.key found — running UNSIGNED (receipts carry no adapter signature)');
  }
  const coordinator = new LocalCoordinator({ adapterAccount });
  const port = Number(process.argv[2] ?? process.env.HSP_COORDINATOR_PORT ?? 8787);
  const server = createCoordinatorServer(coordinator);
  server.listen(port, () => {
    console.log(`[coordinator] LOCAL HSP Coordinator stub listening on http://127.0.0.1:${port}`);
    console.log(`[coordinator] adapterAddress to pin: ${coordinator.adapterAddress}`);
    console.log('[coordinator] THIS IS A LOCAL STUB, not the organizer HSP Coordinator.');
  });
}
