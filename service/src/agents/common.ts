/**
 * Shared helpers for the three agents (buyer / seller / verifier).
 *
 * The agents communicate ONLY through files on disk + the chain:
 *   - the job file (JSON: mandate, milestone criteria, addresses)
 *   - one artifact file per milestone (the seller's deliverable)
 *   - the verdict file (the verifier's decision)
 * No in-process shared state, no shared variables. The verifier in
 * particular reads ONLY the artifact file + the criteria text — it
 * never sees the buyer/seller's memory (DESIGN.md §2.3).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { keccak256, toHex, type Hex } from 'viem';
import type { Mandate, SignedMandate } from '../hsp/mandate.js';

export interface JobMilestone {
  idx: number;
  /** Amount in token base units (mUSDC: 6 decimals). */
  amount: string;
  criteria: string;
  /** Unix seconds deadline. */
  deadline: number;
}

export interface JobFile {
  jobId: string | null;
  title: string;
  buyer: `0x${string}`;
  seller: `0x${string}`;
  verifier: `0x${string}`;
  token: `0x${string}`;
  chainId: number;
  escrow: `0x${string}`;
  milestones: JobMilestone[];
  mandate: (Omit<Mandate, 'amount' | 'chainId' | 'nonce' | 'expiry'> & {
    amount: string;
    chainId: string;
    nonce: string;
    expiry: string;
  }) | null;
  signature: Hex | null;
  mandateHash: Hex | null;
  txHashes: Record<string, string>;
  status: string;
  createdAt: string;
}

export function writeJobFile(path: string, job: JobFile): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(job, null, 2));
}

export function readJobFile(path: string): JobFile {
  if (!existsSync(path)) throw new Error(`Job file not found: ${path}`);
  return JSON.parse(readFileSync(path, 'utf8')) as JobFile;
}

/** Rebuild the live Mandate object from a job file (bigints restored). */
export function mandateFromJob(job: JobFile): Mandate | null {
  if (!job.mandate) return null;
  const m = job.mandate;
  return {
    payer: m.payer,
    recipient: m.recipient,
    token: m.token,
    amount: BigInt(m.amount),
    chainId: BigInt(m.chainId),
    nonce: BigInt(m.nonce),
    expiry: BigInt(m.expiry),
    requiredCapabilities: m.requiredCapabilities,
  };
}

export function signedMandateFromJob(job: JobFile): SignedMandate | null {
  const mandate = mandateFromJob(job);
  if (!mandate || !job.signature || !job.mandateHash) return null;
  return { mandate, signature: job.signature, mandateHash: job.mandateHash };
}

/** Parse `--key value` / `--flag` CLI args. A flag given twice
 *  accumulates into an array (e.g. two `--criteria` values). */
export function parseArgs(argv: string[]): Record<string, string | boolean | string[]> {
  const out: Record<string, string | boolean | string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = true;
    } else {
      const prev = out[key];
      if (prev === undefined) out[key] = next;
      else if (Array.isArray(prev)) prev.push(next);
      else out[key] = [prev as string, next];
      i++;
    }
  }
  return out;
}

export function arg(args: Record<string, string | boolean | string[]>, name: string, fallback?: string): string {
  const v = args[name];
  if (typeof v === 'string') return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required argument --${name}`);
}

export function deliveryHashOf(text: string): Hex {
  return keccak256(toHex(text));
}

export function logStep(step: string, detail: string): void {
  console.log(`[${new Date().toISOString()}] ${step} — ${detail}`);
}
