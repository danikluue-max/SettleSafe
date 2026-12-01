/**
 * Verifier agent — INDEPENDENT. Reads ONLY two files:
 *   1. the delivery artifact (what the seller produced), and
 *   2. the milestone criteria text (what was agreed).
 * It shares NO state, variables, or memory with the buyer/seller
 * processes. Its decision is the only key that releases or refunds a
 * milestone (DESIGN.md §2.3).
 *
 * Run as its own process (separate keypair, `keys/verifier.key`):
 *   npm run verifier -- --job jobs/job-1.json --milestone 0 \
 *     --artifact artifacts/job-1-m0.txt --out verdicts/job-1-m0.json
 *
 * Checks (each reported in the verdict, pass/fail):
 *   1. artifact-exists — the file exists and is non-empty.
 *   2. length-adequate — word count >= MIN_WORDS (default 150; the
 *      demo artifact targets ~300 words).
 *   3. criteria-relevant — the artifact mentions at least one
 *      significant keyword from the criteria (stopwords excluded).
 *   4. checklist-explicit — the artifact contains at least one
 *      explicit checklist/structure marker (a "Conclusion" section
 *      or a numbered/bulleted list) proving it is a finished note,
 *      not a pasted blob.
 *   5. not-garbage — not empty, not repeated-character filler, and
 *      not a single repeated word.
 * ACCEPT requires ALL checks to pass. Anything else is REJECT with a
 * rationale naming the failed checks.
 *
 * On-chain: verify(jobId, milestoneIdx, accept, rationaleHash) +
 * recordReceipt(...) run ONLY when SETTLESAFE_ONCHAIN=1 and addresses
 * are real; otherwise the verdict JSON is written and the on-chain
 * calls are logged as deferred. Never fakes a tx hash.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { hashUtf8 } from '../hsp/mandate.js';
import { arg, logStep, parseArgs, readJobFile } from './common.js';
import { loadAccount } from '../keys.js';
import { isOnchainConfigured } from '../config.js';
import { EscrowClient, NotDeployedError } from '../escrow.js';
import type { Hex } from 'viem';

export const MIN_WORDS = 150;

const STOPWORDS = new Set(
  'a an the and or of to in on for with by is are was were be been this that it its as at from into per vs via milestone deliver agreed artifact note write research'.split(' '),
);

export interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
}

export interface DeliveryVerdict {
  decision: 'ACCEPT' | 'REJECT';
  checks: CheckResult[];
  rationale: string;
  rationaleHash: Hex;
  artifactWords: number;
  artifactHash: Hex;
}

/** Pure check function — unit-testable without keys, chain, or files
 *  beyond the two inputs. */
export function checkDelivery(artifactText: string, criteria: string): DeliveryVerdict {
  const checks: CheckResult[] = [];
  const words = artifactText.trim() === '' ? [] : artifactText.trim().split(/\s+/);
  const artifactHash = hashUtf8(artifactText);

  // 1. exists / non-empty
  checks.push({
    name: 'artifact-exists',
    pass: artifactText.trim().length > 0,
    detail: artifactText.trim().length > 0 ? `${artifactText.length} bytes` : 'artifact is empty',
  });

  // 2. length adequate
  checks.push({
    name: 'length-adequate',
    pass: words.length >= MIN_WORDS,
    detail: `${words.length} words (min ${MIN_WORDS})`,
  });

  // 3. criteria-relevant: ≥1 significant criteria keyword appears
  const criteriaWords = [...new Set(
    criteria.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !STOPWORDS.has(w)),
  )];
  const lower = artifactText.toLowerCase();
  const hits = criteriaWords.filter((w) => lower.includes(w));
  checks.push({
    name: 'criteria-relevant',
    pass: hits.length > 0,
    detail:
      criteriaWords.length === 0
        ? 'criteria has no significant keywords to match'
        : `${hits.length}/${criteriaWords.length} criteria keywords found (${hits.slice(0, 5).join(', ') || 'none'})`,
  });

  // 4. explicit structure: a Conclusion section or a list
  const hasConclusion = /conclusion/i.test(artifactText);
  const hasList = /(^|\n)\s*(\d+[.)]|[-*])\s+\S/m.test(artifactText);
  checks.push({
    name: 'checklist-explicit',
    pass: hasConclusion || hasList,
    detail: hasConclusion ? 'has Conclusion section' : hasList ? 'has list items' : 'no Conclusion section and no list — unstructured blob',
  });

  // 5. not garbage: no long repeated-char run, no single-word repeat
  const repeatedChars = /(.)\1{19,}/.test(artifactText);
  const uniqueWords = new Set(words.map((w) => w.toLowerCase()));
  const singleWordRepeat = words.length > 10 && uniqueWords.size <= 2;
  checks.push({
    name: 'not-garbage',
    pass: !repeatedChars && !singleWordRepeat,
    detail: repeatedChars
      ? 'contains a run of 20+ repeated characters'
      : singleWordRepeat
        ? `only ${uniqueWords.size} unique words across ${words.length} words`
        : `${uniqueWords.size} unique words across ${words.length} words`,
  });

  const failed = checks.filter((c) => !c.pass);
  const decision = failed.length === 0 ? 'ACCEPT' : 'REJECT';
  const rationale =
    decision === 'ACCEPT'
      ? `ACCEPT: all ${checks.length} checks passed (${checks.map((c) => c.name).join(', ')}).`
      : `REJECT: ${failed.length} check(s) failed: ${failed.map((c) => `${c.name} (${c.detail})`).join('; ')}.`;
  return {
    decision,
    checks,
    rationale,
    rationaleHash: hashUtf8(rationale),
    artifactWords: words.length,
    artifactHash,
  };
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<DeliveryVerdict & { txHash: string | null }> {
  const args = parseArgs(argv);
  const jobPath = arg(args, 'job');
  const milestoneIdx = Number(arg(args, 'milestone', '0'));
  const artifactPath = arg(args, 'artifact');
  const outPath = arg(args, 'out', `verdicts/job-m${milestoneIdx}.json`);

  const job = readJobFile(jobPath);
  const milestone = job.milestones[milestoneIdx];
  if (!milestone) throw new Error(`Job ${jobPath} has no milestone ${milestoneIdx}.`);

  const verifier = loadAccount('verifier');
  if (verifier.address.toLowerCase() !== job.verifier.toLowerCase()) {
    throw new Error(`verifier key ${verifier.address} does not match job verifier ${job.verifier} — refusing to verify as the wrong agent.`);
  }

  // INDEPENDENCE: only these two inputs are read — the artifact file
  // and the criteria text from the job file. Nothing else.
  if (!existsSync(artifactPath)) {
    throw new Error(`Artifact not found: ${artifactPath} — verifier cannot check what does not exist.`);
  }
  const artifactText = readFileSync(artifactPath, 'utf8');
  logStep('VERIFIER', `verifier=${verifier.address} milestone=${milestoneIdx} artifact=${artifactPath}`);

  const verdict = checkDelivery(artifactText, milestone.criteria);
  for (const c of verdict.checks) {
    logStep('VERIFIER', `check ${c.name}: ${c.pass ? 'PASS' : 'FAIL'} — ${c.detail}`);
  }
  logStep('VERIFIER', `${verdict.decision} — ${verdict.rationale} rationaleHash=${verdict.rationaleHash}`);

  mkdirSync(dirname(outPath), { recursive: true });
  let txHash: string | null = null;
  if (isOnchainConfigured() && job.jobId !== null && job.mandateHash) {
    const escrow = new EscrowClient(verifier);
    try {
      const accept = verdict.decision === 'ACCEPT';
      txHash = await escrow.verify(BigInt(job.jobId), BigInt(milestoneIdx), accept, verdict.rationaleHash);
      logStep('VERIFIER', `verify on-chain (${accept ? 'ACCEPT→release' : 'REJECT→refund'}): tx=${txHash}`);
      // NOTE (escrow.ts A2): the receipt is recorded by the ESCROW
      // itself inside verify(ACCEPT) — ReceiptRegistry.recordReceipt
      // is onlyOwner(escrow) and takes bytes32("ACCEPT"). The
      // verifier NEVER calls it directly. Read it back instead:
      if (accept) {
        const receipt = await escrow.getReceipt(BigInt(job.jobId), BigInt(milestoneIdx));
        logStep(
          'VERIFIER',
          receipt
            ? `receipt recorded by escrow: mandateHash=${receipt.mandateHash} amount=${receipt.amount} decision=${receipt.verifierDecision}`
            : 'receipt not yet visible (escrow records it in the same verify tx — re-read after confirmation)',
        );
      }
    } catch (e) {
      if (e instanceof NotDeployedError) logStep('VERIFIER', `OFFLINE — ${e.message}`);
      else throw e;
    }
  } else {
    logStep('VERIFIER', 'OFFLINE — on-chain verify deferred (no on-chain job yet).');
  }
  writeFileSync(
    outPath,
    JSON.stringify({ ...verdict, txHash, job: jobPath, milestone: milestoneIdx, artifact: artifactPath, verifier: verifier.address }, null, 2),
  );
  logStep('VERIFIER', `verdict written: ${outPath}`);
  return { ...verdict, txHash };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
