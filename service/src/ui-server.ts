/**
 * SettleSafe — UI server (HSK Track 2 demo UI).
 *
 * Serves the conversational web UI in `service/ui/` (static, no build
 * step, no CDN) on http://127.0.0.1:3000 and exposes a small JSON API
 * that wraps the existing agents (buyer / seller / verifier) and reads
 * LIVE on-chain state from the HSK testnet (chain 133) via viem.
 *
 *   npm run coordinator   # terminal 1 — local HSP Coordinator stub, :8787
 *   npm run ui            # terminal 2 — this server, :3000 (on-chain env preset)
 *
 * SECURITY — LOCAL DEMO ONLY. This server signs transactions with the
 * throwaway test keypairs in `service/keys/` and exposes write
 * endpoints with no auth. It binds 127.0.0.1 ONLY — never expose it
 * publicly, never point it at mainnet (177), never load real wallets.
 *
 * Every status shown in the UI comes from a live chain read
 * (getJob / getMilestone / getReceipt / jobCount / balances). The
 * only local data merged in is the job FILE metadata (title, criteria
 * text, mandate, tx hashes) — criteria text is never stored on-chain,
 * only its keccak256 hash is, so the file is the only place the
 * human-readable criteria live. Jobs without a local file (e.g. jobs
 * 0–1 from the pre-fix demo runs) render on-chain-only.
 */

// --- Env defaults for the deployed demo (overridable by the launcher).
// Must run BEFORE importing config/escrow/agents (ES imports hoist),
// hence the dynamic imports in main() below.
process.env.MILESTONE_ESCROW_ADDRESS ??=
  '0x52daF1D7bf0F92A35005627aC7aC169b5F2d528e';
process.env.RECEIPT_REGISTRY_ADDRESS ??=
  '0xFbeFC2a49C838f7e91B7b40Bee96CC3423D5AB02';
process.env.MOCK_USDC_ADDRESS ??=
  '0x65409569FA7cdbF5CDceb8462FEc1C0AF5858F36';
process.env.SETTLESAFE_ONCHAIN ??= '1';
process.env.SETTLESAFE_COORDINATOR_MODE ??= 'http';

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Hex, PublicClient } from 'viem';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVICE_DIR = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const UI_DIR = join(SERVICE_DIR, 'ui');
const PORT = Number(process.env.SETTLESAFE_UI_PORT ?? 3000);
const HOST = '127.0.0.1';

const STATUS_LABELS = ['PENDING', 'FUNDED', 'DELIVERED', 'RELEASED', 'REFUNDED'] as const;

function shortAddr(a: string): string {
  return a.length > 13 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

function fmtMusdc(raw: bigint): string {
  const whole = raw / 1_000_000n;
  const frac = raw % 1_000_000n;
  return frac === 0n ? `${whole}` : `${whole}.${frac.toString().padStart(6, '0').replace(/0+$/, '')}`;
}

function fmtHsk(wei: bigint): string {
  const whole = wei / 10n ** 18n;
  const frac = (wei % 10n ** 18n) / 10n ** 14n; // 4 decimals
  return `${whole}.${frac.toString().padStart(4, '0')}`;
}

function decodeBytes32(b: string): string {
  try {
    const hex = b.startsWith('0x') ? b.slice(2) : b;
    const bytes = Buffer.from(hex.replace(/(00)+$/, ''), 'hex');
    const s = bytes.toString('utf8');
    return /^[\x20-\x7e]+$/.test(s) && s.length > 0 ? s : b;
  } catch {
    return b;
  }
}

async function main(): Promise<void> {
  const { createPublicClient, http, parseAbi } = await import('viem');
  const {
    CHAIN_ID,
    RPC_URL,
    EXPLORER_URL,
    DEPLOYED_ADDRESSES,
    HSP_COORDINATOR_URL,
    isOnchainConfigured,
  } = await import('./config.js');
  const { MILESTONE_ESCROW_ABI, RECEIPT_REGISTRY_ABI, ERC20_ABI_MIN } = await import('./escrow.js');
  const { hskTestnetChain } = await import('./hsp/adapter.js');
  const { loadAccount } = await import('./keys.js');
  const { main: buyerMain } = await import('./agents/buyer.js');
  const { main: sellerMain } = await import('./agents/seller.js');
  const { main: verifierMain } = await import('./agents/verifier.js');
  const { readJobFile, writeJobFile } = await import('./agents/common.js');

  const chain = hskTestnetChain();
  const publicClient = createPublicClient({ chain, transport: http(RPC_URL) }) as unknown as PublicClient;

  const JOB_COUNT_ABI = parseAbi(['function jobCount() view returns (uint256)']);

  const SELLER_ADDR = loadAccount('seller').address;
  const VERIFIER_ADDR = loadAccount('verifier').address;
  const BUYER_ADDR = loadAccount('buyer').address;

  // --- serialize all writes (one tx flow at a time) -------------------
  let writeQueue: Promise<unknown> = Promise.resolve();
  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const p = writeQueue.then(fn) as Promise<T>;
    writeQueue = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }

  // --- local job-file metadata (title/criteria/mandate/tx hashes) ----
  function jobFiles(): Map<string, Record<string, unknown>> {
    const out = new Map<string, Record<string, unknown>>();
    for (const dir of ['demo-output', 'jobs']) {
      const full = join(SERVICE_DIR, dir);
      if (!existsSync(full)) continue;
      for (const f of readdirSync(full)) {
        if (!f.endsWith('.json')) continue;
        try {
          const j = JSON.parse(readFileSync(join(full, f), 'utf8')) as Record<string, unknown>;
          if (j.jobId !== null && j.jobId !== undefined) out.set(String(j.jobId), { ...j, _file: `${dir}/${f}` });
        } catch {
          // ignore non-job JSON (verdict files live in verdicts/)
        }
      }
    }
    return out;
  }

  function artifactFiles(): { name: string; rel: string; bytes: number }[] {
    const out: { name: string; rel: string; bytes: number }[] = [];
    for (const dir of ['demo-output', 'artifacts']) {
      const full = join(SERVICE_DIR, dir);
      if (!existsSync(full)) continue;
      for (const f of readdirSync(full)) {
        if (!f.endsWith('.txt')) continue;
        try {
          const st = readFileSync(join(full, f), 'utf8');
          out.push({ name: f, rel: `${dir}/${f}`, bytes: st.length });
        } catch {
          // skip unreadable
        }
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  // --- live on-chain reads --------------------------------------------
  interface MilestoneView {
    idx: number;
    amount: string;
    amountMusdc: string;
    criteriaHash: string;
    criteria: string | null;
    deadline: number;
    deadlineIso: string;
    status: number;
    statusLabel: string;
    deliveryHash: string | null;
    rationaleHash: string | null;
    receipt: {
      mandateHash: string;
      amount: string;
      amountMusdc: string;
      decision: string;
      timestamp: number;
      timestampIso: string;
    } | null;
    txDeliver: string | null;
    txVerify: string | null;
  }

  async function readJob(jobId: bigint) {
    const meta = jobFiles().get(String(jobId));
    const [job, count] = await Promise.all([
      publicClient.readContract({
        address: DEPLOYED_ADDRESSES.milestoneEscrow,
        abi: MILESTONE_ESCROW_ABI,
        functionName: 'getJob',
        args: [jobId],
      } as never) as Promise<[string, string, string, string, boolean, bigint]>,
      publicClient.readContract({
        address: DEPLOYED_ADDRESSES.milestoneEscrow,
        abi: MILESTONE_ESCROW_ABI,
        functionName: 'milestoneCount',
        args: [jobId],
      } as never) as Promise<bigint>,
    ]);
    const milestones: MilestoneView[] = [];
    for (let i = 0n; i < count; i++) {
      const m = (await publicClient.readContract({
        address: DEPLOYED_ADDRESSES.milestoneEscrow,
        abi: MILESTONE_ESCROW_ABI,
        functionName: 'getMilestone',
        args: [jobId, i],
      } as never)) as [bigint, Hex, bigint, number, Hex, Hex];
      let receipt = null;
      try {
        const has = (await publicClient.readContract({
          address: DEPLOYED_ADDRESSES.receiptRegistry,
          abi: RECEIPT_REGISTRY_ABI,
          functionName: 'hasReceipt',
          args: [jobId, i],
        } as never)) as boolean;
        if (has) {
          const r = (await publicClient.readContract({
            address: DEPLOYED_ADDRESSES.receiptRegistry,
            abi: RECEIPT_REGISTRY_ABI,
            functionName: 'getReceipt',
            args: [jobId, i],
          } as never)) as [bigint, bigint, Hex, bigint, Hex, bigint];
          receipt = {
            mandateHash: r[2],
            amount: r[3].toString(),
            amountMusdc: fmtMusdc(r[3]),
            decision: decodeBytes32(r[4]),
            timestamp: Number(r[5]),
            timestampIso: new Date(Number(r[5]) * 1000).toISOString(),
          };
        }
      } catch {
        receipt = null;
      }
      const idx = Number(i);
      const metaMs = (meta?.milestones as { criteria?: string }[] | undefined)?.[idx];
      const txHashes = (meta?.txHashes as Record<string, string> | undefined) ?? {};
      milestones.push({
        idx,
        amount: m[0].toString(),
        amountMusdc: fmtMusdc(m[0]),
        criteriaHash: m[1],
        criteria: metaMs?.criteria ?? null,
        deadline: Number(m[2]),
        deadlineIso: new Date(Number(m[2]) * 1000).toISOString(),
        status: m[3],
        statusLabel: STATUS_LABELS[m[3]] ?? `UNKNOWN(${m[3]})`,
        deliveryHash: m[4] === '0x0000000000000000000000000000000000000000000000000000000000000000' ? null : m[4],
        rationaleHash: m[5] === '0x0000000000000000000000000000000000000000000000000000000000000000' ? null : m[5],
        receipt,
        txDeliver: txHashes[`deliver-m${idx}`] ?? null,
        txVerify: txHashes[`verify-m${idx}`] ?? null,
      });
    }
    const terminal = milestones.every((m) => m.status === 3 || m.status === 4);
    const released = milestones.filter((m) => m.status === 3).length;
    const refunded = milestones.filter((m) => m.status === 4).length;
    const jobStatus =
      milestones.length === 0
        ? 'EMPTY'
        : terminal
          ? released > 0 && refunded === 0
            ? 'SETTLED'
            : refunded > 0 && released === 0
              ? 'REFUNDED'
              : 'SETTLED (partial)'
          : milestones.some((m) => m.status === 2)
            ? 'DELIVERED'
            : 'FUNDED';
    return {
      jobId: jobId.toString(),
      buyer: job[0],
      seller: job[1],
      verifier: job[2],
      token: job[3],
      funded: job[4],
      totalAmount: job[5].toString(),
      totalMusdc: fmtMusdc(job[5]),
      status: jobStatus,
      title: (meta?.title as string | undefined) ?? null,
      mandateHash: (meta?.mandateHash as string | undefined) ?? null,
      mandate: (meta?.mandate as Record<string, unknown> | undefined) ?? null,
      txHashes: (meta?.txHashes as Record<string, string> | undefined) ?? {},
      createdAt: (meta?.createdAt as string | undefined) ?? null,
      jobFile: (meta?._file as string | undefined) ?? null,
      milestones,
    };
  }

  async function coordinatorUp(): Promise<boolean> {
    try {
      const res = await fetch(`${HSP_COORDINATOR_URL}/stats`, { signal: AbortSignal.timeout(3000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  // --- HTTP helpers ----------------------------------------------------
  function send(res: ServerResponse, code: number, body: unknown): void {
    const data = JSON.stringify(body);
    res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
    res.end(data);
  }

  function sendText(res: ServerResponse, code: number, text: string, type: string): void {
    res.writeHead(code, { 'content-type': type, 'content-length': Buffer.byteLength(text) });
    res.end(text);
  }

  async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new Error('Invalid JSON body');
    }
  }

  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  };

  // --- routes ----------------------------------------------------------
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      const path = url.pathname;

      // --- static UI ---
      if (req.method === 'GET' && !path.startsWith('/api/')) {
        const rel = path === '/' ? 'index.html' : path.slice(1);
        const file = resolve(join(UI_DIR, rel));
        if (!file.startsWith(UI_DIR) || !existsSync(file) || !file.endsWith(extname(file)) || extname(file) === '') {
          sendText(res, 404, 'Not found', 'text/plain');
          return;
        }
        const data = readFileSync(file);
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-length': data.length });
        res.end(data);
        return;
      }

      // --- GET /api/status ---
      if (req.method === 'GET' && path === '/api/status') {
        const [jobCount, block, coordUp] = await Promise.all([
          publicClient.readContract({
            address: DEPLOYED_ADDRESSES.milestoneEscrow,
            abi: JOB_COUNT_ABI,
            functionName: 'jobCount',
            args: [],
          } as never) as Promise<bigint>,
          publicClient.getBlockNumber(),
          coordinatorUp(),
        ]);
        const balances: Record<string, { tHsk: string; mUsdc: string }> = {};
        for (const [role, addr] of [
          ['buyer', BUYER_ADDR],
          ['seller', SELLER_ADDR],
          ['verifier', VERIFIER_ADDR],
        ] as const) {
          const [eth, usdc] = await Promise.all([
            publicClient.getBalance({ address: addr }),
            publicClient.readContract({
              address: DEPLOYED_ADDRESSES.mockUsdc,
              abi: ERC20_ABI_MIN,
              functionName: 'balanceOf',
              args: [addr],
            } as never) as Promise<bigint>,
          ]);
          balances[role] = { tHsk: fmtHsk(eth), mUsdc: fmtMusdc(usdc) };
        }
        send(res, 200, {
          chainId: CHAIN_ID,
          chainName: 'HSK Chain Testnet',
          rpcUrl: RPC_URL,
          explorerUrl: EXPLORER_URL,
          blockNumber: block.toString(),
          escrow: DEPLOYED_ADDRESSES.milestoneEscrow,
          receiptRegistry: DEPLOYED_ADDRESSES.receiptRegistry,
          mockUsdc: DEPLOYED_ADDRESSES.mockUsdc,
          onchainConfigured: isOnchainConfigured(),
          coordinatorUrl: HSP_COORDINATOR_URL,
          coordinatorUp: coordUp,
          jobCount: jobCount.toString(),
          agents: { buyer: BUYER_ADDR, seller: SELLER_ADDR, verifier: VERIFIER_ADDR },
          balances,
        });
        return;
      }

      // --- GET /api/jobs ---
      if (req.method === 'GET' && path === '/api/jobs') {
        const jobCount = (await publicClient.readContract({
          address: DEPLOYED_ADDRESSES.milestoneEscrow,
          abi: JOB_COUNT_ABI,
          functionName: 'jobCount',
          args: [],
        } as never)) as bigint;
        const jobs = [];
        for (let i = jobCount - 1n; i >= 0n; i--) jobs.push(await readJob(i));
        send(res, 200, { jobs });
        return;
      }

      // --- GET /api/job/:id ---
      const jobMatch = path.match(/^\/api\/job\/(\d+)$/);
      if (req.method === 'GET' && jobMatch) {
        send(res, 200, await readJob(BigInt(jobMatch[1])));
        return;
      }

      // --- GET /api/artifacts (+ ?name=rel for content) ---
      if (req.method === 'GET' && path === '/api/artifacts') {
        const name = url.searchParams.get('name');
        if (name) {
          const file = resolve(join(SERVICE_DIR, name));
          if (!file.startsWith(SERVICE_DIR) || !existsSync(file) || !file.endsWith('.txt')) {
            send(res, 404, { error: 'artifact not found' });
            return;
          }
          send(res, 200, { name, text: readFileSync(file, 'utf8') });
          return;
        }
        send(res, 200, { artifacts: artifactFiles() });
        return;
      }

      // --- GET /api/mandate/:paymentId (Coordinator proxy) ---
      const mandateMatch = path.match(/^\/api\/mandate\/(0x[0-9a-fA-F]+)$/);
      if (req.method === 'GET' && mandateMatch) {
        const id = mandateMatch[1];
        const [pay, explain] = await Promise.all([
          fetch(`${HSP_COORDINATOR_URL}/payments/${id}`).then((r) => r.json()).catch(() => null),
          fetch(`${HSP_COORDINATOR_URL}/payments/${id}/explain`).then((r) => r.json()).catch(() => null),
        ]);
        send(res, 200, { payment: pay, explain });
        return;
      }

      // --- POST /api/hire ---
      if (req.method === 'POST' && path === '/api/hire') {
        const body = await readBody(req);
        const title = String(body.title ?? 'SettleSafe demo job').slice(0, 200);
        const amounts = (body.amounts as number[] | undefined) ?? [1, 1];
        const criteria = (body.criteria as string[] | undefined) ?? [];
        if (!Array.isArray(amounts) || amounts.length === 0 || amounts.length > 5) {
          send(res, 400, { error: 'amounts must be 1–5 milestone amounts (mUSDC each)' });
          return;
        }
        if (amounts.some((a) => typeof a !== 'number' || !(a > 0) || a > 1000)) {
          send(res, 400, { error: 'each milestone amount must be a number 0 < x <= 1000 mUSDC' });
          return;
        }
        if (criteria.length > 0 && criteria.length !== amounts.length) {
          send(res, 400, { error: 'criteria count must match amounts count' });
          return;
        }
        if (!(await coordinatorUp())) {
          send(res, 503, { error: 'Local HSP Coordinator stub is not running on :8787 — start it first: npm run coordinator' });
          return;
        }
        const jobPath = `jobs/ui-${Date.now()}.json`;
        const result = await serialize(async () => {
          const argv = [
            '--seller', SELLER_ADDR,
            '--verifier', VERIFIER_ADDR,
            '--title', title,
            '--amounts', amounts.map((a) => String(Math.round(a * 1_000_000))).join(','),
            '--job', jobPath,
          ];
          for (const c of criteria) argv.push('--criteria', c);
          const job = await buyerMain(argv);
          return { job, jobPath };
        });
        send(res, 200, {
          jobId: result.job.jobId,
          jobPath: result.jobPath,
          title: result.job.title,
          mandateHash: result.job.mandateHash,
          txHashes: result.job.txHashes,
          status: result.job.status,
        });
        return;
      }

      // --- POST /api/deliver ---
      if (req.method === 'POST' && path === '/api/deliver') {
        const body = await readBody(req);
        const jobFile = String(body.jobFile ?? '');
        const milestone = Number(body.milestone ?? 0);
        const garbage = body.garbage === true;
        if (!jobFile || !/^(demo-output|jobs)\/[\w.-]+\.json$/.test(jobFile)) {
          send(res, 400, { error: 'jobFile must be a demo-output/*.json or jobs/*.json path' });
          return;
        }
        const job = readJobFile(join(SERVICE_DIR, jobFile));
        if (job.jobId === null) {
          send(res, 400, { error: 'job has no on-chain jobId yet' });
          return;
        }
        const outPath = `artifacts/ui-${job.jobId}-m${milestone}-${Date.now()}.txt`;
        const result = await serialize(async () => {
          const argv = ['--job', jobFile, '--milestone', String(milestone), '--out', outPath];
          if (garbage) argv.push('--garbage');
          const r = await sellerMain(argv);
          // record the tx + artifact in the job file for the dashboard
          const jf = readJobFile(join(SERVICE_DIR, jobFile));
          jf.txHashes = jf.txHashes ?? {};
          if (r.txHash) jf.txHashes[`deliver-m${milestone}`] = r.txHash;
          (jf as unknown as Record<string, unknown>).artifacts = {
            ...((jf as unknown as Record<string, unknown>).artifacts as Record<string, string> | undefined),
            [`m${milestone}`]: outPath,
          };
          writeJobFile(join(SERVICE_DIR, jobFile), jf);
          return r;
        });
        send(res, 200, {
          artifactPath: result.artifactPath,
          deliveryHash: result.deliveryHash,
          txHash: result.txHash,
          garbage,
        });
        return;
      }

      // --- POST /api/verify ---
      if (req.method === 'POST' && path === '/api/verify') {
        const body = await readBody(req);
        const jobFile = String(body.jobFile ?? '');
        const milestone = Number(body.milestone ?? 0);
        const artifact = String(body.artifact ?? '');
        if (!jobFile || !/^(demo-output|jobs)\/[\w.-]+\.json$/.test(jobFile)) {
          send(res, 400, { error: 'jobFile must be a demo-output/*.json or jobs/*.json path' });
          return;
        }
        if (!artifact || !/^(demo-output|artifacts)\/[\w.-]+\.txt$/.test(artifact)) {
          send(res, 400, { error: 'artifact must be a demo-output/*.txt or artifacts/*.txt path' });
          return;
        }
        const job = readJobFile(join(SERVICE_DIR, jobFile));
        if (job.jobId === null) {
          send(res, 400, { error: 'job has no on-chain jobId yet' });
          return;
        }
        const outPath = `verdicts/ui-${job.jobId}-m${milestone}-${Date.now()}.json`;
        const result = await serialize(async () => {
          const argv = ['--job', jobFile, '--milestone', String(milestone), '--artifact', artifact, '--out', outPath];
          const v = await verifierMain(argv);
          const jf = readJobFile(join(SERVICE_DIR, jobFile));
          jf.txHashes = jf.txHashes ?? {};
          if (v.txHash) jf.txHashes[`verify-m${milestone}`] = v.txHash;
          writeJobFile(join(SERVICE_DIR, jobFile), jf);
          return v;
        });
        send(res, 200, {
          decision: result.decision,
          checks: result.checks,
          rationale: result.rationale,
          rationaleHash: result.rationaleHash,
          artifactWords: result.artifactWords,
          txHash: result.txHash,
          verdictPath: outPath,
        });
        return;
      }

      send(res, 404, { error: `no route: ${req.method} ${path}` });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[ui-server]', msg);
      send(res, 500, { error: msg });
    }
  });

  mkdirSync(join(SERVICE_DIR, 'jobs'), { recursive: true });
  mkdirSync(join(SERVICE_DIR, 'artifacts'), { recursive: true });
  mkdirSync(join(SERVICE_DIR, 'verdicts'), { recursive: true });

  server.listen(PORT, HOST, () => {
    console.log(`[ui-server] SettleSafe UI on http://${HOST}:${PORT} — chain ${CHAIN_ID}, escrow ${DEPLOYED_ADDRESSES.milestoneEscrow}`);
    console.log(`[ui-server] onchain=${isOnchainConfigured()} coordinator=${HSP_COORDINATOR_URL}`);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
