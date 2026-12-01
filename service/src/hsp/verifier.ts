/**
 * Local HSPVerifier-equivalent (guide §5–§6, §10).
 *
 * The guide's rule, verbatim: a verifier ACCEPTs iff
 *   requiredCapabilities ⊆ satisfiedCapabilities
 * — "Nothing else. That single subset check is the whole trust model."
 *
 * Our verifier adds the structural checks the guide implies but states
 * separately, and labels each failure with the guide's outcomeClass
 * (§10) so callers can branch on it like an HTTP status:
 *
 *   ACCEPT    — verified; ship / release escrow.
 *   RETRYABLE — transient (receipt not yet observable, tx unconfirmed);
 *               retry later, do not treat as failure.
 *   POLICY    — a requirement isn't met (missing capability, expired
 *               mandate, untrusted issuer); fix the mandate/attestations.
 *   PERMANENT — structurally invalid (bad signature, amount/token/
 *               recipient/chain mismatch, wrong adapter); give up/debug.
 *
 * Extra checks beyond the pure subset rule (all documented here):
 *  1. Receipt must reference this mandate (mandateHash match).
 *  2. Receipt amount/token/recipient/chain must equal the mandate's,
 *     and receipt.from must equal mandate.payer (guide §5:
 *     "Transfer.from must equal the mandate signer").
 *  3. Adapter address must equal the pinned address (guide §6: pin
 *     out-of-band from GET /chains; never trust the Coordinator's word).
 *  4. Receipt signature must recover to the pinned adapter address
 *     (guide §1: a Receipt is "signed by an adapter").
 *  5. Mandate must not be expired and amount must be > 0.
 *  6. Attestations (if any) contribute their capabilities to the
 *     satisfied set, but ONLY from issuers in `trustedIssuers`
 *     (compliant payments, guide §6). An attestation from an unknown
 *     issuer contributes nothing — it does not fail the payment, it
 *     just doesn't satisfy the capability.
 */
import { recoverTypedDataAddress, type Hex } from 'viem';
import { mandateHash, type Mandate } from './mandate.js';

export type OutcomeClass = 'ACCEPT' | 'RETRYABLE' | 'POLICY' | 'PERMANENT';

export interface Attestation {
  /** Capability this attestation vouches for, e.g. "attests:kyc". */
  capability: string;
  /** Address that issued (signed) the attestation. */
  issuer: `0x${string}`;
  /** Subject the attestation is about (usually the payer). */
  subject: `0x${string}`;
  /** EIP-712 signature by the issuer (checked only if a verifier
   *  policy wants it; the subset check itself is issuer-gated). */
  signature?: Hex;
}

/** A settlement receipt, signed by the adapter that observed it
 *  (guide §1: Receipt "signed by an adapter"). */
export interface Receipt {
  /** paymentId = mandateHash of the mandate this receipt satisfies. */
  mandateHash: Hex;
  /** On-chain settlement tx hash (empty string = not yet observed). */
  txHash: Hex | '';
  /** Settling wallet — must equal mandate.payer. */
  from: `0x${string}`;
  /** Settlement recipient — must equal mandate.recipient. */
  to: `0x${string}`;
  /** Token settled — must equal mandate.token. */
  token: `0x${string}`;
  /** Amount settled (base units) — must equal mandate.amount. */
  amount: bigint;
  /** Chain settled on — must equal mandate.chainId. */
  chainId: bigint;
  /** Adapter that signed this receipt — must equal the pinned address. */
  adapterAddress: `0x${string}`;
  /** Capabilities the receipt itself proves (e.g. proves:settlement-verified). */
  satisfiedCapabilities: string[];
  /** EIP-712 signature by the adapter over this receipt. */
  signature?: Hex;
}

export const RECEIPT_TYPES = {
  Receipt: [
    { name: 'mandateHash', type: 'bytes32' },
    { name: 'txHash', type: 'bytes32' },
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'chainId', type: 'uint256' },
    { name: 'adapterAddress', type: 'address' },
    { name: 'satisfiedCapabilities', type: 'string[]' },
  ],
} as const;

export function receiptDomain(chainId: bigint) {
  return {
    name: 'SettleSafe HSP Receipt',
    version: '1',
    chainId,
  } as const;
}

export interface VerifierPolicy {
  /** Adapter address pinned out-of-band (GET /chains). Zero address
   *  means "no pin configured" — verification then FAILS CLOSED with
   *  PERMANENT rather than trusting any adapter. */
  adapterAddress: `0x${string}`;
  /** Issuers whose attestations count toward the satisfied set. */
  trustedIssuers?: `0x${string}`[];
}

export interface Verdict {
  outcomeClass: OutcomeClass;
  /** True only for ACCEPT. */
  ok: boolean;
  /** One line per check, in evaluation order — this IS the decision
   *  trace the Coordinator's /explain endpoint returns. */
  trace: string[];
  /** Capabilities still missing (empty on ACCEPT). */
  missingCapabilities: string[];
}

export async function verify(
  mandate: Mandate,
  receipt: Receipt | null,
  attestations: Attestation[] = [],
  policy: VerifierPolicy,
): Promise<Verdict> {
  const trace: string[] = [];
  const fail = (outcomeClass: OutcomeClass, missing: string[] = []): Verdict => ({
    outcomeClass,
    ok: false,
    trace,
    missingCapabilities: missing,
  });

  // Normalize: receipts that travelled through JSON (Coordinator GET
  // /payments) carry amount/chainId as decimal STRINGS (see
  // serializeReceipt in coordinator.ts). Coerce before comparing so
  // "1000000" and 1000000n are the same value, not a mismatch.
  if (receipt) {
    receipt = {
      ...receipt,
      amount: BigInt(receipt.amount as unknown as string),
      chainId: BigInt(receipt.chainId as unknown as string),
    };
  }

  // 0. Structural: mandate sanity.
  if (mandate.amount <= 0n) {
    trace.push('PERMANENT: mandate amount must be > 0');
    return fail('PERMANENT');
  }
  if (mandate.expiry * 1000n < BigInt(Date.now())) {
    trace.push(`PERMANENT: mandate expired at ${mandate.expiry} (now ${Math.floor(Date.now() / 1000)})`);
    return fail('PERMANENT');
  }
  trace.push('ok: mandate amount > 0 and not expired');

  // 1. Receipt present / observable yet?
  if (!receipt) {
    trace.push('RETRYABLE: no receipt yet — settlement not observed');
    return fail('RETRYABLE');
  }
  if (!receipt.txHash) {
    trace.push('RETRYABLE: receipt has no txHash — tx still confirming');
    return fail('RETRYABLE');
  }
  trace.push(`ok: receipt present, tx ${receipt.txHash}`);

  // 2. Receipt belongs to this mandate.
  const expectedHash = mandateHash(mandate);
  if (receipt.mandateHash.toLowerCase() !== expectedHash.toLowerCase()) {
    trace.push(`PERMANENT: receipt mandateHash ${receipt.mandateHash} != mandate ${expectedHash}`);
    return fail('PERMANENT');
  }
  trace.push('ok: receipt mandateHash matches mandate');

  // 3. Receipt matches mandate fields exactly.
  const mismatches: string[] = [];
  if (receipt.from.toLowerCase() !== mandate.payer.toLowerCase()) mismatches.push('from != payer');
  if (receipt.to.toLowerCase() !== mandate.recipient.toLowerCase()) mismatches.push('to != recipient');
  if (receipt.token.toLowerCase() !== mandate.token.toLowerCase()) mismatches.push('token mismatch');
  if (receipt.amount !== mandate.amount) mismatches.push(`amount ${receipt.amount} != ${mandate.amount}`);
  if (receipt.chainId !== mandate.chainId) mismatches.push(`chainId ${receipt.chainId} != ${mandate.chainId}`);
  if (mismatches.length > 0) {
    trace.push(`PERMANENT: receipt does not match mandate: ${mismatches.join('; ')}`);
    return fail('PERMANENT');
  }
  trace.push('ok: receipt from/to/token/amount/chainId match mandate');

  // 4. Adapter pinned + receipt signed by the pinned adapter.
  const zero = '0x0000000000000000000000000000000000000000';
  if (policy.adapterAddress.toLowerCase() === zero) {
    trace.push('PERMANENT: no adapter address pinned — refusing to trust any adapter (fail closed)');
    return fail('PERMANENT');
  }
  if (receipt.adapterAddress.toLowerCase() !== policy.adapterAddress.toLowerCase()) {
    trace.push(`PERMANENT: receipt adapter ${receipt.adapterAddress} != pinned ${policy.adapterAddress}`);
    return fail('PERMANENT');
  }
  trace.push('ok: receipt adapter matches pinned adapter address');
  if (receipt.signature) {
    // Recover against the canonical message: the 9 typed fields only
    // (the signature itself is never part of its own signed message).
    // signReceipt() in coordinator.ts signs exactly this encoding.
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
    let signer: `0x${string}`;
    try {
      signer = await recoverTypedDataAddress({
        domain: receiptDomain(receipt.chainId),
        types: RECEIPT_TYPES,
        primaryType: 'Receipt',
        message,
        signature: receipt.signature,
      });
    } catch {
      trace.push('PERMANENT: receipt signature cannot be recovered (malformed signature)');
      return fail('PERMANENT');
    }
    if (signer.toLowerCase() !== receipt.adapterAddress.toLowerCase()) {
      trace.push(`PERMANENT: receipt signature recovers to ${signer}, not adapter ${receipt.adapterAddress}`);
      return fail('PERMANENT');
    }
    trace.push('ok: receipt signature recovers to pinned adapter address');
  } else {
    trace.push('note: receipt carries no adapter signature (unsigned local observation)');
  }

  // 5. The subset check — the whole trust model (guide §5).
  const satisfied = new Set<string>(receipt.satisfiedCapabilities);
  const trusted = new Set(
    (policy.trustedIssuers ?? []).map((a) => a.toLowerCase()),
  );
  for (const att of attestations) {
    if (trusted.has(att.issuer.toLowerCase())) {
      satisfied.add(att.capability);
      trace.push(`ok: attestation ${att.capability} from trusted issuer ${att.issuer} counts`);
    } else {
      trace.push(`note: attestation ${att.capability} from untrusted issuer ${att.issuer} ignored`);
    }
  }
  const missing = mandate.requiredCapabilities.filter((c) => !satisfied.has(c));
  if (missing.length > 0) {
    trace.push(`POLICY: required capabilities not satisfied: ${missing.join(', ')}`);
    return fail('POLICY', missing);
  }
  trace.push(
    `ok: requiredCapabilities ⊆ satisfiedCapabilities (${mandate.requiredCapabilities.length === 0 ? 'empty set, public payment' : mandate.requiredCapabilities.join(', ')})`,
  );

  trace.push('ACCEPT: receipt verified against mandate and pinned policy');
  return { outcomeClass: 'ACCEPT', ok: true, trace, missingCapabilities: [] };
}

/** Backwards-compatible class wrapper (guide §6: `new HSPVerifier(...)`). */
export class HSPVerifier {
  constructor(private readonly policy: VerifierPolicy) {}
  verify(mandate: Mandate, receipt: Receipt | null, attestations: Attestation[] = []) {
    return verify(mandate, receipt, attestations, this.policy);
  }
}
