/**
 * On-chain escrow client (DESIGN.md §2.1).
 *
 * Function/state names are EXACTLY the design's — the contract builder
 * implements this interface, and this file is the consumer side of
 * that handshake:
 *   MilestoneEscrow:
 *     createJob(buyer, seller, verifier, token, milestones[])
 *       where milestone = { amount, criteriaHash, deadline }
 *     fund(jobId)
 *     submitDelivery(jobId, milestoneIdx, deliveryHash)
 *     verify(jobId, milestoneIdx, accept, rationaleHash)
 *   ReceiptRegistry:
 *     recordReceipt(jobId, milestoneIdx, mandateHash, amount,
 *                   verifierDecision)
 *
 * ASSUMPTIONS — VERIFIED against the real contracts on 30 Nov
 * (~20:15 WIB, read `contracts/src/*.sol` directly; earlier draft
 * assumptions A2/A3 corrected below):
 *  A1. CONFIRMED: `verify(accept=true)` releases the milestone amount
 *      to the seller AND records the receipt in ReceiptRegistry
 *      INTERNALLY; `accept=false` refunds the buyer INTERNALLY.
 *      There is no separate release() entry point. `refund(jobId,
 *      milestoneIdx)` exists but is ONLY the deadline-expiry path
 *      (callable by anyone once the deadline passed, for FUNDED or
 *      DELIVERED milestones never verified).
 *  A2. CORRECTED: `ReceiptRegistry.recordReceipt` takes
 *      `verifierDecision` as **bytes32** (`bytes32("ACCEPT")`), NOT
 *      bool — AND it is `onlyOwner`, where the owner IS the
 *      MilestoneEscrow. NOBODY else (not the verifier agent, not the
 *      service) may call it: the escrow calls it itself inside
 *      `verify(ACCEPT)`. This client therefore exposes recordReceipt
 *      ONLY as a read (`getReceipt`); the verifier agent must never
 *      attempt the write (it would revert).
 *  A3. CONFIRMED: `createJob` returns jobId; `JobCreated` emits jobId
 *      as the FIRST indexed topic, so the client parses it from
 *      `receipt.logs[].topics[1]`.
 *  A4. CONFIRMED: Milestone struct order is
 *      (amount, criteriaHash, deadline). criteriaHash = keccak256 of
 *      the milestone criteria text.
 *  A5. CONFIRMED: `fund(jobId)` pulls the full job total via
 *      allowance — the buyer must `approve(escrow, total)` first
 *      (this client does that). Only the buyer may call fund().
 *  A6. TWO DIFFERENT "mandate hashes" — do not confuse them:
 *      (i) the HSP mandateHash = EIP-712 hash of the signed mandate
 *      (off-chain paymentId, `src/hsp/mandate.ts`); (ii) the escrow's
 *      `jobMandateHash(jobId)` = keccak256(abi.encode(jobId, buyer,
 *      seller, verifier, token, total, chainId)), computed ON-CHAIN
 *      by createJob. The ReceiptRegistry records (ii), never (i).
 *      The service links them only via the job file (which stores
 *      both once the job exists on-chain).
 *  A7. DEPLOY REQUIREMENT: after deploying both contracts, the
 *      deployer MUST call `escrow.setReceiptRegistry(registry)` once
 *      (onlyOwner); until then every `verify(ACCEPT)` reverts with
 *      RegistryNotSet. The deploy script owns this step.
 *
 * While DEPLOYED_ADDRESSES are placeholders, every method throws
 * `NotDeployedError` — the agents catch it and continue in offline
 * mode instead of pretending a tx happened.
 */
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseAbi,
  toHex,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import {
  CHAIN_ID,
  DEPLOYED_ADDRESSES,
  RPC_URL,
  ZERO_ADDRESS,
  isOnchainConfigured,
} from './config.js';
import { hskTestnetChain } from './hsp/adapter.js';

export class NotDeployedError extends Error {
  constructor(what: string) {
    super(
      `${what}: contract address not deployed yet — DEPLOYED_ADDRESSES in ` +
        `src/config.ts is still a placeholder. Run in offline mode or wait ` +
        `for the contract builder's addresses.`,
    );
    this.name = 'NotDeployedError';
  }
}

export const MILESTONE_ESCROW_ABI = parseAbi([
  'function createJob(address buyer, address seller, address verifier, address token, (uint256 amount, bytes32 criteriaHash, uint256 deadline)[] milestones) returns (uint256)',
  'function fund(uint256 jobId)',
  'function submitDelivery(uint256 jobId, uint256 milestoneIdx, bytes32 deliveryHash)',
  'function verify(uint256 jobId, uint256 milestoneIdx, bool accept, bytes32 rationaleHash)',
  'function refund(uint256 jobId, uint256 milestoneIdx)',
  'function setReceiptRegistry(address registry)',
  'function jobMandateHash(uint256 jobId) view returns (bytes32)',
  'function milestoneCount(uint256 jobId) view returns (uint256)',
  'function getJob(uint256 jobId) view returns (address buyer, address seller, address verifier, address token, bool funded, uint256 totalAmount)',
  'function getMilestone(uint256 jobId, uint256 milestoneIdx) view returns (uint256 amount, bytes32 criteriaHash, uint256 deadline, uint8 status, bytes32 deliveryHash, bytes32 rationaleHash)',
]);

export const RECEIPT_REGISTRY_ABI = parseAbi([
  'function getReceipt(uint256 jobId, uint256 milestoneIdx) view returns (uint256 jobId, uint256 milestoneIdx, bytes32 mandateHash, uint256 amount, bytes32 verifierDecision, uint256 timestamp)',
  'function hasReceipt(uint256 jobId, uint256 milestoneIdx) view returns (bool)',
  'function receiptCount() view returns (uint256)',
]);

export const ERC20_ABI_MIN = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
]);

export interface MilestoneInput {
  amount: bigint;
  criteria: string;
  /** Unix seconds deadline. */
  deadline: bigint;
}

export interface MilestoneOnChain {
  amount: bigint;
  criteriaHash: Hex;
  deadline: bigint;
}

export function criteriaHash(criteria: string): Hex {
  return keccak256(toHex(criteria));
}

export function toOnChainMilestones(milestones: MilestoneInput[]): MilestoneOnChain[] {
  return milestones.map((m) => ({
    amount: m.amount,
    criteriaHash: criteriaHash(m.criteria),
    deadline: m.deadline,
  }));
}

export class EscrowClient {
  private readonly publicClient: PublicClient;
  private readonly walletClient: WalletClient;
  private readonly account: PrivateKeyAccount;

  constructor(account: PrivateKeyAccount) {
    this.account = account;
    const chain = hskTestnetChain();
    this.publicClient = createPublicClient({ chain, transport: http(RPC_URL) }) as unknown as PublicClient;
    this.walletClient = createWalletClient({ account, chain, transport: http(RPC_URL) }) as unknown as WalletClient;
  }

  get onchain(): boolean {
    return isOnchainConfigured();
  }

  private requireDeployed(): void {
    if (DEPLOYED_ADDRESSES.milestoneEscrow === ZERO_ADDRESS) {
      throw new NotDeployedError('MilestoneEscrow');
    }
  }

  async createJob(
    seller: `0x${string}`,
    verifier: `0x${string}`,
    token: `0x${string}`,
    milestones: MilestoneInput[],
  ): Promise<{ jobId: bigint; txHash: Hex }> {
    this.requireDeployed();
    const onChain = toOnChainMilestones(milestones);
    const { request } = await this.publicClient.simulateContract({
      address: DEPLOYED_ADDRESSES.milestoneEscrow,
      abi: MILESTONE_ESCROW_ABI,
      functionName: 'createJob',
      args: [this.account.address, seller, verifier, token, onChain],
      account: this.account,
    } as never);
    const txHash = await this.walletClient.writeContract(request as never);
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
    // A3: jobId is emitted as the FIRST indexed topic of JobCreated,
    // parsed from the receipt logs below.
    const jobId = this.parseJobIdFromReceipt(receipt);
    return { jobId, txHash };
  }

  /** Contract requirement (see A3): JobCreated event with jobId as
   *  its first indexed-or-data field. If the builder names it
   *  differently, update ONLY this parser. */
  private parseJobIdFromReceipt(receipt: { logs: { topics: Hex[]; data: Hex }[] }): bigint {
    for (const log of receipt.logs) {
      if (log.topics.length >= 2) {
        try {
          return BigInt(log.topics[1]);
        } catch {
          // not a jobId topic — keep scanning
        }
      }
    }
    throw new Error(
      'createJob receipt contains no JobCreated(jobId) log — the contract ' +
        'must emit JobCreated with jobId (see escrow.ts A3).',
    );
  }

  /** Approve escrow to pull `total`, then fund(jobId). */
  async fund(jobId: bigint, token: `0x${string}`, total: bigint): Promise<{ approveTx: Hex; fundTx: Hex }> {
    this.requireDeployed();
    const allowance = (await this.publicClient.readContract({
      address: token,
      abi: ERC20_ABI_MIN,
      functionName: 'allowance',
      args: [this.account.address, DEPLOYED_ADDRESSES.milestoneEscrow],
    } as never)) as bigint;
    let approveTx: Hex = '0x';
    if (allowance < total) {
      approveTx = (await this.walletClient.writeContract({
        address: token,
        abi: ERC20_ABI_MIN,
        functionName: 'approve',
        args: [DEPLOYED_ADDRESSES.milestoneEscrow, total],
        account: this.account,
        chain: hskTestnetChain(),
      } as never)) as Hex;
      await this.publicClient.waitForTransactionReceipt({ hash: approveTx });
    }
    const fundTx = (await this.walletClient.writeContract({
      address: DEPLOYED_ADDRESSES.milestoneEscrow,
      abi: MILESTONE_ESCROW_ABI,
      functionName: 'fund',
      args: [jobId],
      account: this.account,
      chain: hskTestnetChain(),
    } as never)) as Hex;
    // WAIT for the fund receipt before returning: the seller's
    // submitDelivery simulates against latest state, and on a ~2s-block
    // chain it reverts InvalidStatus(PENDING) if this tx is still in
    // the mempool. Same race bit the on-chain demo 1 Dec 2026 (two
    // runs failed at submitDelivery with InvalidStatus even though
    // the fund txs later succeeded). createJob + approve already wait;
    // fund must too.
    await this.publicClient.waitForTransactionReceipt({ hash: fundTx });
    return { approveTx, fundTx };
  }

  async submitDelivery(jobId: bigint, milestoneIdx: bigint, delivery: Hex): Promise<Hex> {
    this.requireDeployed();
    const tx = (await this.walletClient.writeContract({
      address: DEPLOYED_ADDRESSES.milestoneEscrow,
      abi: MILESTONE_ESCROW_ABI,
      functionName: 'submitDelivery',
      args: [jobId, milestoneIdx, delivery],
      account: this.account,
      chain: hskTestnetChain(),
    } as never)) as Hex;
    // Wait for mining: the verifier's verify() simulates right after
    // this and needs status DELIVERED (same race as fund(), 1 Dec 2026).
    await this.publicClient.waitForTransactionReceipt({ hash: tx });
    return tx;
  }

  /** verify() releases (accept=true) or refunds (accept=false)
   *  internally per assumption A1. */
  async verify(
    jobId: bigint,
    milestoneIdx: bigint,
    accept: boolean,
    rationale: Hex,
  ): Promise<Hex> {
    this.requireDeployed();
    const tx = (await this.walletClient.writeContract({
      address: DEPLOYED_ADDRESSES.milestoneEscrow,
      abi: MILESTONE_ESCROW_ABI,
      functionName: 'verify',
      args: [jobId, milestoneIdx, accept, rationale],
      account: this.account,
      chain: hskTestnetChain(),
    } as never)) as Hex;
    // Wait for mining: the next step reads the receipt / job status
    // (same race as fund()/submitDelivery, 1 Dec 2026).
    await this.publicClient.waitForTransactionReceipt({ hash: tx });
    return tx;
  }

  /** Deadline-expiry refund (A1): callable by anyone once the
   *  milestone deadline passed, for FUNDED/DELIVERED milestones that
   *  were never verified. NOT the reject path — REJECT refunds
   *  internally via verify(accept=false). */
  async refundDeadline(jobId: bigint, milestoneIdx: bigint): Promise<Hex> {
    this.requireDeployed();
    const tx = (await this.walletClient.writeContract({
      address: DEPLOYED_ADDRESSES.milestoneEscrow,
      abi: MILESTONE_ESCROW_ABI,
      functionName: 'refund',
      args: [jobId, milestoneIdx],
      account: this.account,
      chain: hskTestnetChain(),
    } as never)) as Hex;
    await this.publicClient.waitForTransactionReceipt({ hash: tx });
    return tx;
  }

  /** On-chain job identity hash (A6-ii) — computed by the escrow in
   *  createJob. This is what the ReceiptRegistry records; it is NOT
   *  the HSP EIP-712 mandateHash. */
  async jobMandateHash(jobId: bigint): Promise<Hex> {
    this.requireDeployed();
    return (await this.publicClient.readContract({
      address: DEPLOYED_ADDRESSES.milestoneEscrow,
      abi: MILESTONE_ESCROW_ABI,
      functionName: 'jobMandateHash',
      args: [jobId],
    } as never)) as Hex;
  }

  /** Read a recorded receipt (A2: the escrow is the only writer;
   *  everyone else reads). Returns null when no receipt exists. */
  async getReceipt(
    jobId: bigint,
    milestoneIdx: bigint,
  ): Promise<{
    jobId: bigint;
    milestoneIdx: bigint;
    mandateHash: Hex;
    amount: bigint;
    verifierDecision: Hex;
    timestamp: bigint;
  } | null> {
    if (DEPLOYED_ADDRESSES.receiptRegistry === ZERO_ADDRESS) {
      throw new NotDeployedError('ReceiptRegistry');
    }
    const has = (await this.publicClient.readContract({
      address: DEPLOYED_ADDRESSES.receiptRegistry,
      abi: RECEIPT_REGISTRY_ABI,
      functionName: 'hasReceipt',
      args: [jobId, milestoneIdx],
    } as never)) as boolean;
    if (!has) return null;
    const r = (await this.publicClient.readContract({
      address: DEPLOYED_ADDRESSES.receiptRegistry,
      abi: RECEIPT_REGISTRY_ABI,
      functionName: 'getReceipt',
      args: [jobId, milestoneIdx],
    } as never)) as [bigint, bigint, Hex, bigint, Hex, bigint];
    return {
      jobId: r[0],
      milestoneIdx: r[1],
      mandateHash: r[2],
      amount: r[3],
      verifierDecision: r[4],
      timestamp: r[5],
    };
  }
}

export { CHAIN_ID };
