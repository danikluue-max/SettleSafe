/**
 * End-to-end demo runner (DESIGN.md §4).
 *
 *   npm run demo            — offline run (default; no chain needed)
 *   npm run demo:onchain    — on-chain run (requires SETTLESAFE_ONCHAIN=1
 *                             + real DEPLOYED_ADDRESSES + working RPC)
 *
 * OFFLINE MODE IS A SIMULATION, and it says so at every step:
 * on-chain calls (createJob/fund/submitDelivery/verify/recordReceipt)
 * are skipped because the contracts are not deployed yet, and the
 * Coordinator observe step uses a placeholder txHash. NOTHING here
 * pretends a transaction happened — every simulated transition is
 * logged as SIMULATED and the results file carries the same label.
 * The on-chain run (parent will trigger it once the contract builder
 * hands over addresses + a working 133 RPC) re-runs this same script
 * with SETTLESAFE_ONCHAIN=1 and records REAL tx hashes.
 *
 * (a) Happy path: hire, 2 milestones, 2 mUSDC total → mandate → fund
 *     → deliver m1 → verifier ACCEPT → release → deliver m2 →
 *     verifier ACCEPT → release → job SETTLED.
 * (b) Failure path: seller ships an empty artifact → verifier REJECT
 *     → refund to buyer.
 *
 * Keys: reads SETTLESAFE_KEYS_DIR (default service/keys). For local
 * testing, point it at a /tmp dir with throwaway buyer/seller/
 * verifier/adapter keypairs — never real wallets.
 *
 * Results: written to ~/workspace/hsk-track2/TEST-RESULTS.md
 * (workdir root, so the parent/coordinator finds it in one place).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Hex } from 'viem';
import { loadAccount } from './keys.js';
import { CHAIN_ID, DEPLOYED_ADDRESSES, isOnchainConfigured } from './config.js';
import { LocalCoordinator } from './hsp/coordinator.js';
import { LocalHspAdapter } from './hsp/adapter.js';
import { signedMandateFromJob, readJobFile, writeJobFile, logStep } from './agents/common.js';
import { main as buyerMain } from './agents/buyer.js';
import { main as sellerMain } from './agents/seller.js';
import { main as verifierMain } from './agents/verifier.js';

const WORKDIR = join(process.cwd(), '..'); // service/ -> hsk-track2/
const RESULTS_PATH = join(WORKDIR, 'TEST-RESULTS.md');
const OUT_DIR = join(process.cwd(), 'demo-output');

const lines: string[] = [];
function record(line: string): void {
  lines.push(line);
  console.log(line);
}

function fakeTxHash(seed: string): Hex {
  // Deterministic placeholder — clearly NOT a real tx (all zeros
  // except a seed-derived tail would still look real, so use the
  // explicit 0xSIM prefix pattern instead: not a valid hash, and
  // that is the point — it cannot be mistaken for an explorer link).
  void seed;
  return '0x0000000000000000000000000000000000000000000000000000000000000000';
}

async function runHappyPath(): Promise<void> {
  record('\n## (a) Happy path — 2 milestones, 2 mUSDC total');
  const buyer = loadAccount('buyer');
  const seller = loadAccount('seller');
  const verifier = loadAccount('verifier');
  const adapterAccount = loadAccount('adapter');
  const onchain = isOnchainConfigured();
  record(`- Mode: ${onchain ? 'ON-CHAIN (real txs)' : 'OFFLINE (simulated settlement — no chain, no txs)'}`);
  record(`- Chain: ${CHAIN_ID} | buyer=${buyer.address} seller=${seller.address} verifier=${verifier.address}`);

  const jobPath = join(OUT_DIR, 'job-happy.json');

  // 1. Buyer: mandate + (on-chain: createJob + fund).
  const job = await buyerMain([
    '--seller', seller.address,
    '--verifier', verifier.address,
    '--title', 'Research note on HSK testnet USDC',
    '--amounts', '1000000,1000000',
    '--criteria', 'Milestone 1: 300-word research note on HSK testnet USDC, sources cited, Conclusion section',
    '--criteria', 'Milestone 2: comparison of HSK testnet 133 and Ethereum Sepolia (explorer, faucet, USDC), Conclusion section',
    '--job', jobPath,
  ]);
  record(`- Mandate signed: paymentId=${job.mandateHash}`);
  if (!onchain) record('- Fund: SIMULATED — escrow funding deferred (contracts not deployed yet)');

  // 2. HSP observe/verify flow through the local Coordinator.
  //    Offline this uses a placeholder txHash (explicitly not a tx);
  //    on-chain the real fund tx hash from the job file is used.
  const signed = signedMandateFromJob(readJobFile(jobPath));
  if (!signed) throw new Error('job file has no signed mandate');
  const coordinator = new LocalCoordinator({ adapterAccount });
  const adapter = new LocalHspAdapter({
    account: buyer,
    coordinator,
    pinnedAdapterAddress: adapterAccount.address,
  });
  await adapter.register(signed);
  const fundTx = job.txHashes.fund as Hex | undefined;
  const observeTx = onchain && fundTx ? fundTx : fakeTxHash('happy');
  const observed = await adapter.observe(signed.mandateHash, observeTx);
  record(`- Coordinator observe: status=${observed.status} outcome=${observed.outcomeClass ?? 'n/a'}${onchain ? '' : ' (SIMULATED txHash 0x000…0 — placeholder, not a real transaction)'}`);
  const explain = coordinator.explainPayment(signed.mandateHash);
  const explainBody = explain.body as { trace: string[] };
  for (const t of explainBody.trace) record(`  - explain: ${t}`);

  // 3. Milestones: deliver → verify ACCEPT → release.
  for (let m = 0; m < 2; m++) {
    const artifact = join(OUT_DIR, `job-happy-m${m}.txt`);
    const { deliveryHash } = await sellerMain(['--job', jobPath, '--milestone', String(m), '--out', artifact]);
    record(`- Milestone ${m + 1}: delivered, deliveryHash=${deliveryHash}`);
    const verdict = await verifierMain([
      '--job', jobPath, '--milestone', String(m),
      '--artifact', artifact,
      '--out', join(OUT_DIR, `job-happy-m${m}-verdict.json`),
    ]);
    record(`- Milestone ${m + 1}: verifier ${verdict.decision} (${verdict.checks.filter((c) => c.pass).length}/${verdict.checks.length} checks pass) rationaleHash=${verdict.rationaleHash}`);
    if (verdict.decision !== 'ACCEPT') throw new Error(`happy path milestone ${m + 1} unexpectedly ${verdict.decision}`);
    record(`- Milestone ${m + 1}: release ${onchain ? 'on-chain (see verifier tx)' : 'SIMULATED — release happens on-chain via verify(ACCEPT) once deployed'}`);
  }

  const done = readJobFile(jobPath);
  done.status = 'SETTLED';
  writeJobFile(jobPath, done);
  record('- Job status: SETTLED (all milestones RELEASED)');
}

async function runFailurePath(): Promise<void> {
  record('\n## (b) Failure path — garbage artifact → REJECT → refund');
  const buyer = loadAccount('buyer');
  const seller = loadAccount('seller');
  const verifier = loadAccount('verifier');
  const onchain = isOnchainConfigured();
  const jobPath = join(OUT_DIR, 'job-fail.json');

  await buyerMain([
    '--seller', seller.address,
    '--verifier', verifier.address,
    '--title', 'Research note (failure-path demo)',
    '--amounts', '1000000',
    '--criteria', 'Milestone 1: 300-word research note on HSK testnet USDC, sources cited, Conclusion section',
    '--job', jobPath,
  ]);
  const { deliveryHash } = await sellerMain([
    '--job', jobPath, '--milestone', '0',
    '--out', join(OUT_DIR, 'job-fail-m0.txt'),
    '--garbage',
  ]);
  record(`- Seller shipped EMPTY artifact, deliveryHash=${deliveryHash}`);
  const verdict = await verifierMain([
    '--job', jobPath, '--milestone', '0',
    '--artifact', join(OUT_DIR, 'job-fail-m0.txt'),
    '--out', join(OUT_DIR, 'job-fail-m0-verdict.json'),
  ]);
  record(`- Verifier ${verdict.decision}: ${verdict.rationale}`);
  if (verdict.decision !== 'REJECT') throw new Error('failure path unexpectedly ACCEPTed a garbage artifact');
  record(`- Refund ${onchain ? 'on-chain (see verifier tx)' : 'SIMULATED — refund happens on-chain via verify(REJECT) once deployed'}`);
  const done = readJobFile(jobPath);
  done.status = 'REFUNDED';
  writeJobFile(jobPath, done);
  record('- Job status: REFUNDED (milestone 1 refunded to buyer)');
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  const started = new Date().toISOString();
  record(`# SettleSafe — TEST-RESULTS (service demo)`);
  record(``);
  record(`Run: ${started} | chain=${CHAIN_ID} | mode=${isOnchainConfigured() ? 'ON-CHAIN' : 'OFFLINE (simulated)'}`);
  record(`Escrow=${DEPLOYED_ADDRESSES.milestoneEscrow} ReceiptRegistry=${DEPLOYED_ADDRESSES.receiptRegistry} MockUSDC=${DEPLOYED_ADDRESSES.mockUsdc}`);
  record(``);
  record(`> OFFLINE runs simulate settlement: no real transactions exist yet.`);
  record(`> Re-run with SETTLESAFE_ONCHAIN=1 + real addresses + working 133 RPC for real tx hashes.`);

  try {
    await runHappyPath();
    await runFailurePath();
    record('\n## Result: PASS — happy path SETTLED, failure path REFUNDED');
  } catch (e) {
    record(`\n## Result: FAIL — ${e instanceof Error ? e.message : String(e)}`);
    writeFileSync(RESULTS_PATH, lines.join('\n') + '\n');
    throw e;
  }
  writeFileSync(RESULTS_PATH, lines.join('\n') + '\n');
  record(`\nResults written to ${RESULTS_PATH}`);
  logStep('DEMO', 'done');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
