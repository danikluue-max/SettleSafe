/**
 * Buyer agent — parses a hire intent, signs the HSP mandate, creates
 * + funds the escrow job, then watches status.
 *
 * Run as its own process (separate keypair, `keys/buyer.key`):
 *   npm run buyer -- --seller 0x... --verifier 0x... \
 *     --title "Research note on HSK testnet USDC" \
 *     --amounts 1000000,1000000 \
 *     --criteria "Milestone 1: 300-word note on HSK testnet USDC, sources cited" \
 *     --criteria "Milestone 2: comparison table HSK 133 vs Ethereum Sepolia" \
 *     --job jobs/job-1.json
 *
 * Amounts are token base units (mUSDC: 6 decimals, 1_000_000 = 1 mUSDC).
 * One --criteria per milestone, same order as --amounts.
 * The mandate's recipient is the ESCROW contract (funds lock there),
 * NOT the seller — the seller is paid by the escrow per milestone
 * after the verifier ACCEPTs (DESIGN.md §1).
 *
 * On-chain steps (createJob + fund) run ONLY when
 * SETTLESAFE_ONCHAIN=1 and DEPLOYED_ADDRESSES are real; otherwise the
 * agent writes the signed mandate + job file and logs
 * "OFFLINE — on-chain funding deferred". It never fakes a tx hash.
 */
import { loadAccount } from '../keys.js';
import {
  CHAIN_ID,
  DEPLOYED_ADDRESSES,
  SETTLEMENT_TOKEN,
  isOnchainConfigured,
} from '../config.js';
import { signMandate, type Mandate } from '../hsp/mandate.js';
import { EscrowClient, NotDeployedError } from '../escrow.js';
import { LocalCoordinator } from '../hsp/coordinator.js';
import { LocalHspAdapter } from '../hsp/adapter.js';
import {
  arg,
  logStep,
  parseArgs,
  writeJobFile,
  type JobFile,
  type JobMilestone,
} from './common.js';

export async function main(argv: string[] = process.argv.slice(2)): Promise<JobFile> {
  const args = parseArgs(argv);
  const seller = arg(args, 'seller') as `0x${string}`;
  const verifierAddr = arg(args, 'verifier') as `0x${string}`;
  const title = arg(args, 'title', 'SettleSafe demo job');
  const jobPath = arg(args, 'job', 'jobs/job-1.json');
  const amounts = arg(args, 'amounts', '1000000,1000000')
    .split(',')
    .map((s) => BigInt(s.trim()));
  const criteriaList = (Array.isArray(args.criteria) ? args.criteria : [args.criteria])
    .filter((c): c is string => typeof c === 'string');
  const criteria =
    criteriaList.length > 0
      ? criteriaList
      : amounts.map((_, i) => `Milestone ${i + 1}: deliver the agreed artifact for this milestone.`);
  if (criteria.length !== amounts.length) {
    throw new Error(`--amounts has ${amounts.length} entries but --criteria has ${criteria.length}; they must match.`);
  }

  const buyer = loadAccount('buyer');
  logStep('BUYER', `buyer=${buyer.address} seller=${seller} verifier=${verifierAddr} chain=${CHAIN_ID}`);

  const total = amounts.reduce((a, b) => a + b, 0n);
  const nowSec = Math.floor(Date.now() / 1000);
  const milestones: JobMilestone[] = amounts.map((amount, i) => ({
    idx: i,
    amount: amount.toString(),
    criteria: criteria[i],
    deadline: nowSec + 7 * 24 * 3600,
  }));

  // 1. HSP mandate: pay `total` of token to the ESCROW, public payment
  //    (empty requiredCapabilities — guide §5).
  const mandate: Omit<Mandate, 'payer'> = {
    recipient: DEPLOYED_ADDRESSES.milestoneEscrow,
    token: SETTLEMENT_TOKEN,
    amount: total,
    chainId: BigInt(CHAIN_ID),
    nonce: BigInt(Date.now()) * 1000n,
    expiry: BigInt(nowSec + 7 * 24 * 3600),
    requiredCapabilities: [],
  };
  const signed = await signMandate(buyer, mandate);
  logStep('BUYER', `mandate signed: paymentId=${signed.mandateHash} total=${total} token=${SETTLEMENT_TOKEN}`);
  if (SETTLEMENT_TOKEN === '0x0000000000000000000000000000000000000000') {
    logStep('BUYER', 'WARNING — settlement token is the zero-address placeholder: MockUSDC is not deployed yet on this chain. The mandate is structurally valid but names no real token; re-run after the contract builder deploys MockUSDC.');
  }

  // 2. Register the mandate with the local Coordinator.
  //    In-process by default (single-run demo); set
  //    SETTLESAFE_COORDINATOR_MODE=http to register against a running
  //    `npm run coordinator` server instead (multi-process runs — the
  //    in-process store dies with this process).
  let adapterAddr: `0x${string}` = '0x0000000000000000000000000000000000000000';
  let adapterAccount;
  try {
    adapterAccount = loadAccount('adapter');
    adapterAddr = adapterAccount.address;
  } catch {
    logStep('BUYER', 'no adapter.key — Coordinator receipts will be unsigned (verifier notes this)');
  }
  const useHttp = process.env.SETTLESAFE_COORDINATOR_MODE === 'http';
  const coordinator = useHttp ? undefined : new LocalCoordinator({ adapterAccount });
  const adapter = new LocalHspAdapter({ account: buyer, coordinator, pinnedAdapterAddress: adapterAddr });
  await adapter.register(signed);
  logStep('BUYER', `mandate registered with local Coordinator (${useHttp ? 'HTTP' : 'in-process'}, status REGISTERED)`);

  const job: JobFile = {
    jobId: null,
    title,
    buyer: buyer.address,
    seller,
    verifier: verifierAddr,
    token: SETTLEMENT_TOKEN,
    chainId: CHAIN_ID,
    escrow: DEPLOYED_ADDRESSES.milestoneEscrow,
    milestones,
    mandate: {
      ...signed.mandate,
      amount: signed.mandate.amount.toString(),
      chainId: signed.mandate.chainId.toString(),
      nonce: signed.mandate.nonce.toString(),
      expiry: signed.mandate.expiry.toString(),
    },
    signature: signed.signature,
    mandateHash: signed.mandateHash,
    txHashes: {},
    status: 'MANDATE_SIGNED',
    createdAt: new Date().toISOString(),
  };

  // 3. On-chain: createJob + approve + fund. Offline: defer, honestly.
  if (isOnchainConfigured()) {
    const escrow = new EscrowClient(buyer);
    try {
      const { jobId, txHash } = await escrow.createJob(
        seller,
        verifierAddr,
        SETTLEMENT_TOKEN,
        milestones.map((m) => ({ amount: BigInt(m.amount), criteria: m.criteria, deadline: BigInt(m.deadline) })),
      );
      job.jobId = jobId.toString();
      job.txHashes.createJob = txHash;
      logStep('BUYER', `createJob on-chain: jobId=${jobId} tx=${txHash}`);
      const { approveTx, fundTx } = await escrow.fund(jobId, SETTLEMENT_TOKEN, total);
      if (approveTx !== '0x') job.txHashes.approve = approveTx;
      job.txHashes.fund = fundTx;
      job.status = 'FUNDED';
      logStep('BUYER', `escrow funded: fund tx=${fundTx}`);
    } catch (e) {
      if (e instanceof NotDeployedError) {
        logStep('BUYER', `OFFLINE — ${e.message}`);
      } else throw e;
    }
  } else {
    logStep(
      'BUYER',
      'OFFLINE — on-chain funding deferred (SETTLESAFE_ONCHAIN != 1 or contract addresses are placeholders). ' +
        'Job file + signed mandate written; re-run with real addresses to fund.',
    );
  }

  writeJobFile(jobPath, job);
  logStep('BUYER', `job file written: ${jobPath} status=${job.status}`);
  return job;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
