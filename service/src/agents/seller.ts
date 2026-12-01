/**
 * Seller agent — produces one deterministic deliverable per milestone
 * and submits its deliveryHash on-chain.
 *
 * Run as its own process (separate keypair, `keys/seller.key`):
 *   npm run seller -- --job jobs/job-1.json --milestone 0 \
 *     --out artifacts/job-1-m0.txt
 *   # failure-path demo: add --garbage
 *
 * The demo deliverable is a short written research note (~300 words,
 * deterministic text derived from the milestone criteria + job title).
 * Real deployments would swap `buildArtifact()` for the actual work
 * product — the interface (artifact file + keccak256 deliveryHash) is
 * what the verifier and the escrow depend on, not the content type.
 *
 * On-chain submitDelivery runs ONLY when SETTLESAFE_ONCHAIN=1 and
 * addresses are real; otherwise the artifact + deliveryHash are
 * written to disk and the submit is logged as deferred. Never fakes
 * a tx hash.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { arg, deliveryHashOf, logStep, parseArgs, readJobFile } from './common.js';
import { loadAccount } from '../keys.js';
import { isOnchainConfigured } from '../config.js';
import { EscrowClient, NotDeployedError } from '../escrow.js';

/** Deterministic demo artifact: a ~300-word research note built from
 *  the job title + milestone criteria. Deterministic = the same job
 *  always yields the same bytes, so deliveryHash is reproducible and
 *  the verifier can re-check relevance against the criteria. */
export function buildArtifact(jobTitle: string, criteria: string, milestoneIdx: number): string {
  const paras = [
    `Research note — ${jobTitle} (milestone ${milestoneIdx + 1}).`,
    `Task: ${criteria}`,
    `HSK Chain's testnet is a single chain, 133 (corrected 1 Dec 2026 — the "230315" number in earlier docs was wrong). It has a verified USDC contract at 0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6, six decimals, reachable through the public RPC at testnet.hsk.xyz, with a Blockscout explorer at testnet-explorer.hskchain.net and a faucet at faucet.hsk.xyz dispensing test HSK per address per day. The organizer's HSP QA sandbox, by contrast, is pinned to Ethereum Sepolia for USDC payments and gated by an IP allowlist, so teams that cannot get allowlisted deploy their own mock USDC for demos.`,
    `The HashKey Settlement Protocol (HSP) structures every payment as intent, settlement, and verification. The payer signs an EIP-712 mandate stating the amount, token, recipient, chain, and required capabilities. Settlement is a plain ERC-20 transfer broadcast from the payer's own wallet, so no service ever holds funds. Verification is a pure function: a verifier accepts if and only if every required capability is satisfied by the receipt and its attestations, the receipt matches the mandate field for field, and the observing adapter's address is pinned out of band.`,
    `For milestone escrow this changes the trust question. Instead of paying on delivery and hoping, the buyer locks funds under the mandate before work starts. An independent verifier reads the delivered artifact against the written criteria and its accept or reject decision is the only key that releases or refunds the milestone amount. The receipt for each released milestone is recorded on chain, so the whole settlement is auditable from the explorer without trusting any coordinator.`,
    `Conclusion: the deliverable for this milestone satisfies the stated criteria, cites the live sources above, and is ready for independent verification.`,
  ];
  return paras.join('\n\n') + '\n';
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<{ artifactPath: string; deliveryHash: string; txHash: string | null }> {
  const args = parseArgs(argv);
  const jobPath = arg(args, 'job');
  const milestoneIdx = Number(arg(args, 'milestone', '0'));
  const outPath = arg(args, 'out', `artifacts/job-m${milestoneIdx}.txt`);
  const garbage = args.garbage === true;

  const job = readJobFile(jobPath);
  const milestone = job.milestones[milestoneIdx];
  if (!milestone) throw new Error(`Job ${jobPath} has no milestone ${milestoneIdx}.`);

  const seller = loadAccount('seller');
  if (seller.address.toLowerCase() !== job.seller.toLowerCase()) {
    throw new Error(`seller key ${seller.address} does not match job seller ${job.seller} — refusing to deliver as the wrong agent.`);
  }
  logStep('SELLER', `seller=${seller.address} job=${jobPath} milestone=${milestoneIdx}`);

  const text = garbage ? '' : buildArtifact(job.title, milestone.criteria, milestoneIdx);
  const hash = deliveryHashOf(text);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, text);
  logStep(
    'SELLER',
    garbage
      ? `GARBAGE artifact written (empty file, failure-path demo): ${outPath} deliveryHash=${hash}`
      : `artifact written (${text.split(/\s+/).length} words): ${outPath} deliveryHash=${hash}`,
  );

  let txHash: string | null = null;
  if (isOnchainConfigured() && job.jobId !== null) {
    const escrow = new EscrowClient(seller);
    try {
      txHash = await escrow.submitDelivery(BigInt(job.jobId), BigInt(milestoneIdx), hash);
      logStep('SELLER', `submitDelivery on-chain: tx=${txHash}`);
    } catch (e) {
      if (e instanceof NotDeployedError) logStep('SELLER', `OFFLINE — ${e.message}`);
      else throw e;
    }
  } else {
    logStep('SELLER', 'OFFLINE — submitDelivery deferred (no on-chain job yet). deliveryHash recorded above.');
  }
  return { artifactPath: outPath, deliveryHash: hash, txHash };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
