/**
 * HSP Mandate — EIP-712 signed payment intent (guide §1, §5).
 *
 * Guide fidelity note (read this before "fixing" the struct):
 * The official HSP Developer Guide (`hsp-index.mdx`) defines a mandate
 * only in prose — "pay X of token T to Y on chain C, requiring
 * capabilities Z" — and does NOT publish an exact EIP-712 domain name,
 * version, or struct field list. The fields below are therefore OUR
 * faithful encoding of that prose, not a copy of an official wire
 * format (there is no public one yet). Where we had to choose, we
 * chose the most literal mapping and documented it:
 *
 * - Domain name: "SettleSafe HSP Mandate", version "1".
 *   The guide names no domain; "SettleSafe" alone would collide with
 *   nothing, but the longer name makes the intent explicit in wallets.
 *   If the organizer's SDK later publishes a domain, change ONLY
 *   `MANDATE_DOMAIN` here — every signer/verifier reads it from here.
 * - `requiredCapabilities`: `string[]` of `verb:object:version`
 *   capability strings (e.g. "proves:settlement-verified",
 *   "attests:kyc"). The guide writes capabilities in exactly this
 *   `verb:object:version` form (§5). EIP-712 encodes them as a
 *   dynamic `string[]`; `satisfiedCapabilities` on receipts uses the
 *   same strings so the subset check is a plain string comparison.
 * - `nonce`: per-payer replay guard (uint256). The guide does not
 *   name a nonce field, but a mandate without one is replayable, so
 *   we include it — same role as EIP-3009's nonce.
 * - `expiry`: unix seconds; a mandate past expiry MUST NOT verify
 *   (verifier returns PERMANENT). The guide does not name an expiry
 *   field either; we include it because escrow milestones have
 *   deadlines and a mandate must not outlive its job.
 * - `amount`: base units of `token` (USDC = 6 decimals, so
 *   1 mUSDC = 1_000_000n). `chainId` pins the chain — a mandate for
 *   chain 133 verifies on no other chain.
 *
 * paymentId = mandateHash = keccak256 of the EIP-712 typed-data hash
 * (guide §5: "paymentId equals the mandateHash").
 */
import {
  hashTypedData,
  keccak256,
  recoverTypedDataAddress,
  toHex,
  type Hex,
} from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';

export const MANDATE_DOMAIN_NAME = 'SettleSafe HSP Mandate';
export const MANDATE_DOMAIN_VERSION = '1';

/** EIP-712 type definition for a Mandate. */
export const MANDATE_TYPES = {
  Mandate: [
    { name: 'payer', type: 'address' },
    { name: 'recipient', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'chainId', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint256' },
    { name: 'requiredCapabilities', type: 'string[]' },
  ],
} as const;

export interface Mandate {
  /** Payer — MUST equal the settling wallet (Transfer.from == signer). */
  payer: `0x${string}`;
  /** Recipient of the settlement (for escrow jobs: the escrow contract). */
  recipient: `0x${string}`;
  /** ERC-20 token settled (MockUSDC / testnet USDC, 6 decimals). */
  token: `0x${string}`;
  /** Amount in token base units. */
  amount: bigint;
  /** Chain the settlement happens on (133 = HSK testnet). */
  chainId: bigint;
  /** Per-payer replay guard; Coordinator rejects a reused (payer, nonce). */
  nonce: bigint;
  /** Unix seconds; mandate is invalid after this. */
  expiry: bigint;
  /** Capabilities the payment requires, `verb:object:version` strings.
   *  Empty set = public payment (trivially satisfied, guide §5). */
  requiredCapabilities: string[];
}

export interface SignedMandate {
  mandate: Mandate;
  /** EIP-712 signature over the mandate, by `mandate.payer`. */
  signature: Hex;
  /** paymentId = mandateHash (guide §5). */
  mandateHash: Hex;
}

export function mandateDomain(chainId: bigint) {
  return {
    name: MANDATE_DOMAIN_NAME,
    version: MANDATE_DOMAIN_VERSION,
    chainId,
  } as const;
}

/** paymentId for a mandate: keccak256 of its EIP-712 typed-data hash.
 *  Deterministic — anyone recomputing it from the mandate gets the
 *  same id, which is what makes it a usable paymentId / lookup key. */
export function mandateHash(mandate: Mandate): Hex {
  return hashTypedData({
    domain: mandateDomain(mandate.chainId),
    types: MANDATE_TYPES,
    primaryType: 'Mandate',
    message: mandate,
  });
}

/** NOTE on the on-chain `mandateHash` argument for
 *  ReceiptRegistry.recordReceipt: the escrow lives on a single chain,
 *  so the contract takes the same EIP-712 `mandateHash()` above as its
 *  `mandateHash` argument. There is deliberately ONE hash — a second
 *  encoding would create two "mandate hashes" that could be confused.
 *  If the contract builder prefers an ABI-encoded hash instead, change
 *  it in exactly one place (here + the contract) and note it in
 *  TEST-RESULTS.md. */

/** Sign a mandate with a viem privateKey account (guide §5 signer
 *  backend `{ kind: 'privateKey' }` — demo/scripts). The `eip1193`
 *  browser-wallet path is documented in the guide but NOT used by the
 *  demo agents; a UI signer would call `signMandate` with a
 *  viemAccount-backed account instead — same wire signature. */
export async function signMandate(
  account: PrivateKeyAccount,
  mandate: Omit<Mandate, 'payer'> & { payer?: `0x${string}` },
): Promise<SignedMandate> {
  const full: Mandate = { ...mandate, payer: account.address };
  if (full.payer.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error('Mandate payer must equal the signing account address.');
  }
  const signature = await account.signTypedData({
    domain: mandateDomain(full.chainId),
    types: MANDATE_TYPES,
    primaryType: 'Mandate',
    message: full,
  });
  return { mandate: full, signature, mandateHash: mandateHash(full) };
}

/** Recover the signer of a signed mandate and check it is the payer. */
export async function verifyMandateSignature(
  signed: SignedMandate,
): Promise<{ signer: `0x${string}`; valid: boolean }> {
  let signer: `0x${string}`;
  try {
    signer = await recoverTypedDataAddress({
      domain: mandateDomain(signed.mandate.chainId),
      types: MANDATE_TYPES,
      primaryType: 'Mandate',
      message: signed.mandate,
      signature: signed.signature,
    });
  } catch {
    // Malformed signature (wrong length, garbage bytes) — not a
    // valid signature for this mandate, not an exception to propagate.
    return { signer: '0x0000000000000000000000000000000000000000', valid: false };
  }
  return {
    signer,
    valid: signer.toLowerCase() === signed.mandate.payer.toLowerCase(),
  };
}

/** Canonical capability strings used by SettleSafe. */
export const CAPS = {
  /** The settlement was observed on-chain (receipt proof). */
  settlementVerified: 'proves:settlement-verified',
  /** Issuer attests the subject passed KYC. */
  kyc: 'attests:kyc',
  /** Issuer attests the subject is not sanctioned. */
  sanctions: 'attests:sanctions',
} as const;

/** keccak256 of a delivery artifact's bytes — the `deliveryHash`
 *  submitted on-chain by the seller (DESIGN.md §2.1). */
export function deliveryHash(bytes: Uint8Array): Hex {
  return keccak256(bytes);
}

/** keccak256 of a UTF-8 string (rationale text, criteria text). */
export function hashUtf8(text: string): Hex {
  return keccak256(toHex(text));
}
