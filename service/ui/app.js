/* SettleSafe UI — vanilla JS, no external resources.
 * All state comes from the UI server's /api/* (live chain reads via viem).
 * Nothing on this page hardcodes a job, a tx hash, or a status. */

const $ = (id) => document.getElementById(id);
const short = (a) => (a && a.length > 13 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || '—');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let STATUS = null;
let JOBS = [];
let ARTIFACTS = [];
let busy = false;

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

function txLink(hash, label) {
  if (!hash) return '';
  const url = `${STATUS.explorerUrl}/tx/${hash}`;
  return `<a href="${url}" target="_blank" rel="noopener">${label || short(hash)} ↗</a>`;
}
function addrLink(addr) {
  return `<a href="${STATUS.explorerUrl}/address/${addr}" target="_blank" rel="noopener"><code>${short(addr)}</code> ↗</a>`;
}

/* ---------------- transcript ---------------- */
function addMsg(role, who, html) {
  const box = $('transcript');
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  div.innerHTML = `<span class="who">${esc(who)}</span>${html}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}
function sysMsg(html) { addMsg('system', 'System', html); }
function errMsg(who, e) { addMsg('error', who, `<p>${esc(e.message || String(e))}</p>`); }

/* ---------------- status / dashboard ---------------- */
async function loadStatus() {
  try {
    STATUS = await api('/api/status');
    $('coordDot').classList.toggle('on', !!STATUS.coordinatorUp);
    $('coordDot').title = STATUS.coordinatorUp
      ? 'Local HSP Coordinator stub — up on :8787'
      : 'Local HSP Coordinator stub — DOWN (start: npm run coordinator)';
    $('netText').textContent = `HSK Testnet · chain ${STATUS.chainId}`;
    $('blockText').textContent = `block ${Number(STATUS.blockNumber).toLocaleString('en-US')}`;
    $('jobsText').textContent = `${STATUS.jobCount} jobs on-chain`;
    $('escrowLink').href = `${STATUS.explorerUrl}/address/${STATUS.escrow}`;
    $('escrowLink').textContent = short(STATUS.escrow);
    $('registryLink').href = `${STATUS.explorerUrl}/address/${STATUS.receiptRegistry}`;
    $('registryLink').textContent = short(STATUS.receiptRegistry);
    $('usdcLink').href = `${STATUS.explorerUrl}/address/${STATUS.mockUsdc}`;
    $('usdcLink').textContent = short(STATUS.mockUsdc);
    const b = STATUS.balances;
    $('balances').innerHTML = ['buyer', 'seller', 'verifier'].map((r) => `
      <div class="bal"><b>${r} agent</b>
        <span class="v">${b[r].mUsdc} mUSDC</span><br>
        <span class="muted">${b[r].tHsk} tHSK · ${short(STATUS.agents[r])}</span>
      </div>`).join('');
    if (!STATUS.coordinatorUp) {
      sysMsg('⚠️ Local HSP Coordinator stub is <b>not running</b> on :8787 — hire requests will fail until you start it (<code>npm run coordinator</code> in another terminal). Dashboard reads still work.');
    }
  } catch (e) {
    sysMsg(`⚠️ Could not reach the UI server API: ${esc(e.message)} — is <code>npm run ui</code> running?`);
  }
}

function milestoneRow(job, m) {
  const crit = m.criteria ? `<div class="criteria">“${esc(m.criteria)}”</div>` : `<div class="criteria">criteria hash <code>${esc(m.criteriaHash)}</code> (text only in the local job file)</div>`;
  const links = [
    m.txDeliver ? txLink(m.txDeliver, 'delivery tx ↗') : '',
    m.txVerify ? txLink(m.txVerify, 'verify tx ↗') : '',
  ].filter(Boolean).join('');
  const receipt = m.receipt ? `
    <div class="receipt">🧾 <b>Receipt recorded on-chain</b> — ${esc(m.receipt.amountMusdc)} mUSDC ·
    decision <b>${esc(m.receipt.decision)}</b> · mandateHash <code>${esc(short(m.receipt.mandateHash))}</code> ·
    ${esc(new Date(m.receipt.timestampIso).toLocaleString())}</div>` : '';
  return `<div class="ms-row">
    <div class="left">
      <b>M${m.idx + 1}</b>
      <span>${esc(m.amountMusdc)} mUSDC</span>
      <span class="chip ${m.statusLabel}">${m.statusLabel}</span>
      <span class="muted">due ${esc(new Date(m.deadlineIso).toLocaleDateString())}</span>
      ${m.deliveryHash ? `<span class="hash">delivery <code>${esc(short(m.deliveryHash))}</code></span>` : ''}
    </div>
    <div class="txlinks">${links}</div>
  </div>${crit}${receipt}`;
}

function jobCard(job) {
  const tx = job.txHashes || {};
  const createLinks = [
    tx.createJob ? txLink(tx.createJob, 'createJob ↗') : '',
    tx.approve ? txLink(tx.approve, 'approve ↗') : '',
    tx.fund ? txLink(tx.fund, 'fund ↗') : '',
  ].filter(Boolean).join('');
  const mandateLine = job.mandateHash
    ? `<div class="meta">HSP mandate <code>${esc(short(job.mandateHash))}</code> ·
       buyer ${addrLink(job.buyer)} · seller ${addrLink(job.seller)} · verifier ${addrLink(job.verifier)}</div>`
    : `<div class="meta">buyer ${addrLink(job.buyer)} · seller ${addrLink(job.seller)} · verifier ${addrLink(job.verifier)}</div>`;
  return `<div class="job">
    <div class="job-head">
      <div>
        <h3>${esc(job.title || `Job #${job.jobId}`)}</h3>
        ${mandateLine}
        <div class="meta">Job #${esc(job.jobId)} · total ${esc(job.totalMusdc)} mUSDC · token ${addrLink(job.token)}</div>
      </div>
      <span class="chip ${job.status.split(' ')[0]}">${esc(job.status)}</span>
    </div>
    <div class="txlinks">${createLinks}</div>
    <div class="ms">${job.milestones.map((m) => milestoneRow(job, m)).join('')}</div>
  </div>`;
}

async function loadJobs() {
  try {
    const { jobs } = await api('/api/jobs');
    JOBS = jobs;
    $('jobs').innerHTML = jobs.length
      ? jobs.map(jobCard).join('')
      : '<p class="muted">No jobs on-chain yet — hire the seller to create the first one.</p>';
    refreshSelectors();
  } catch (e) {
    $('jobs').innerHTML = `<p class="muted">Could not load jobs: ${esc(e.message)}</p>`;
  }
}

async function loadArtifacts() {
  try {
    const { artifacts } = await api('/api/artifacts');
    ARTIFACTS = artifacts;
  } catch { ARTIFACTS = []; }
}

/* ---------------- role selectors ---------------- */
function refreshSelectors() {
  // Seller: jobs with FUNDED milestones
  const dj = $('deliverJob');
  const prevD = dj.value;
  const fundedJobs = JOBS.filter((j) => j.milestones.some((m) => m.statusLabel === 'FUNDED'));
  dj.innerHTML = fundedJobs.length
    ? fundedJobs.map((j) => `<option value="${esc(j.jobFile || '')}" data-id="${j.jobId}">Job #${j.jobId} — ${esc(j.title || 'untitled')} (${j.milestones.filter((m) => m.statusLabel === 'FUNDED').length} funded)</option>`).join('')
    : '<option value="">— no funded milestones —</option>';
  if ([...dj.options].some((o) => o.value === prevD)) dj.value = prevD;
  refreshDeliverMilestones();

  // Verifier: jobs with DELIVERED milestones
  const vj = $('verifyJob');
  const prevV = vj.value;
  const deliveredJobs = JOBS.filter((j) => j.milestones.some((m) => m.statusLabel === 'DELIVERED'));
  vj.innerHTML = deliveredJobs.length
    ? deliveredJobs.map((j) => `<option value="${esc(j.jobFile || '')}" data-id="${j.jobId}">Job #${j.jobId} — ${esc(j.title || 'untitled')} (${j.milestones.filter((m) => m.statusLabel === 'DELIVERED').length} delivered)</option>`).join('')
    : '<option value="">— no delivered milestones —</option>';
  if ([...vj.options].some((o) => o.value === prevV)) vj.value = prevV;
  refreshVerifyMilestones();
}

function refreshDeliverMilestones() {
  const jobId = $('deliverJob').selectedOptions[0]?.dataset.id;
  const job = JOBS.find((j) => j.jobId === jobId);
  const sel = $('deliverMilestone');
  const funded = job ? job.milestones.filter((m) => m.statusLabel === 'FUNDED') : [];
  sel.innerHTML = funded.map((m) => `<option value="${m.idx}">Milestone ${m.idx + 1} — ${esc(m.amountMusdc)} mUSDC</option>`).join('') || '<option value="">—</option>';
}

function refreshVerifyMilestones() {
  const jobId = $('verifyJob').selectedOptions[0]?.dataset.id;
  const job = JOBS.find((j) => j.jobId === jobId);
  const sel = $('verifyMilestone');
  const delivered = job ? job.milestones.filter((m) => m.statusLabel === 'DELIVERED') : [];
  sel.innerHTML = delivered.map((m) => `<option value="${m.idx}">Milestone ${m.idx + 1} — ${esc(m.amountMusdc)} mUSDC</option>`).join('') || '<option value="">—</option>';
  refreshVerifyArtifacts();
}

function refreshVerifyArtifacts() {
  const jobId = $('verifyJob').selectedOptions[0]?.dataset.id;
  const ms = $('verifyMilestone').value;
  const sel = $('verifyArtifact');
  const prev = sel.value;
  const options = ARTIFACTS.map((a) => `<option value="${esc(a.rel)}">${esc(a.name)} (${a.bytes} bytes)</option>`).join('');
  sel.innerHTML = options || '<option value="">— no artifacts —</option>';
  // Prefer the artifact this UI recorded for this milestone, else the demo-output one for the job.
  const job = JOBS.find((j) => j.jobId === jobId);
  const guess = ARTIFACTS.find((a) => a.name.includes(`-${jobId}-m${ms}`))
    || ARTIFACTS.find((a) => a.name.startsWith('job-happy') && jobId === '2' && a.name.includes(`m${ms}`))
    || ARTIFACTS.find((a) => a.name.startsWith('job-fail') && jobId === '3' && a.name.includes(`m${ms}`));
  if (guess) sel.value = guess.rel;
  else if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  showArtifactPreview();
}

async function showArtifactPreview() {
  const rel = $('verifyArtifact').value;
  const box = $('artifactPreview');
  if (!rel) { box.classList.add('hidden'); return; }
  try {
    const { text } = await api(`/api/artifacts?name=${encodeURIComponent(rel)}`);
    box.textContent = text.length === 0
      ? '(empty artifact — 0 bytes; this is the failure-path demo file)'
      : text.length > 3000 ? text.slice(0, 3000) + '\n… (truncated)' : text;
    box.classList.remove('hidden');
  } catch { box.classList.add('hidden'); }
}

/* ---------------- hire parsing ---------------- */
function parseHire(text) {
  const countMatch = text.match(/(\d+)\s*milestones?/i);
  const amountMatch = text.match(/(\d+(?:\.\d+)?)\s*musdc/i);
  const count = countMatch ? Math.min(5, Math.max(1, Number(countMatch[1]))) : 2;
  const amount = amountMatch ? Number(amountMatch[1]) : 1;
  let title = text
    .replace(/^(hi|hey|hello|please|hire|i want to hire|can you hire)[^a-z0-9]*/i, '')
    .replace(/hire (a |the )?seller( agent)?( to)?/i, '')
    .replace(/,?\s*\d+\s*milestones?( of[^,]*)?/i, '')
    .replace(/,?\s*\d+(?:\.\d+)?\s*musdc( each)?/i, '')
    .replace(/\s+/g, ' ').trim();
  title = title.replace(/^(to|for)\s+/i, '').replace(/[.,;]\s*$/, '').trim();
  if (!title) title = 'Research note on HSK testnet USDC';
  title = title.charAt(0).toUpperCase() + title.slice(1);
  return { title, count, amount };
}

/* ---------------- actions ---------------- */
function setBusy(b) {
  busy = b;
  for (const id of ['hireBtn', 'deliverBtn', 'verifyBtn']) $(id).disabled = b;
}

async function doHire(ev) {
  ev.preventDefault();
  if (busy) return;
  const parsed = parseHire($('hireText').value.trim());
  $('hireCount').value = parsed.count;
  $('hireAmount').value = parsed.amount;
  const criteria = $('hireCriteria').value.split('\n').map((s) => s.trim()).filter(Boolean);
  const useCriteria = criteria.length === parsed.count ? criteria : null;
  const finalCriteria = useCriteria || Array.from({ length: parsed.count }, (_, i) =>
    `Milestone ${i + 1}: ${parsed.title} — part ${i + 1} of ${parsed.count}, research note with sources cited, Conclusion section`);
  addMsg('buyer', 'Buyer agent', `<p>“${esc($('hireText').value.trim() || parsed.title)}”</p><p>Parsed: <b>${esc(parsed.title)}</b> · ${parsed.count} milestone(s) × ${parsed.amount} mUSDC.</p>`);
  setBusy(true);
  try {
    const r = await api('/api/hire', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: parsed.title, amounts: Array(parsed.count).fill(parsed.amount), criteria: finalCriteria }),
    });
    addMsg('buyer', 'Buyer agent', `<p>✅ Mandate signed — paymentId <code>${esc(r.mandateHash)}</code></p><p>Escrow job <b>#${esc(r.jobId)}</b> created and funded on-chain.</p><p>${txLink(r.txHashes.createJob, 'createJob ↗')} ${txLink(r.txHashes.fund, 'fund ↗')}</p>`);
    addMsg('system', 'System', `Job #${esc(r.jobId)} is now <b>FUNDED</b> — the seller can deliver milestone 1. Switch to the Seller tab.`);
    await refreshAll();
  } catch (e) { errMsg('Buyer agent', e); }
  setBusy(false);
}

async function doDeliver(ev) {
  ev.preventDefault();
  if (busy) return;
  const jobFile = $('deliverJob').value;
  const milestone = Number($('deliverMilestone').value);
  const garbage = $('deliverGarbage').checked;
  if (!jobFile) { errMsg('Seller agent', new Error('No funded milestone to deliver yet.')); return; }
  const job = JOBS.find((j) => j.jobFile === jobFile);
  setBusy(true);
  try {
    addMsg('seller', 'Seller agent', `<p>Working on Job #${esc(job?.jobId)} milestone ${milestone + 1}${garbage ? ' — <b>delivering an empty artifact (failure-path demo)</b>' : ''}…</p>`);
    const r = await api('/api/deliver', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobFile, milestone, garbage }),
    });
    addMsg('seller', 'Seller agent', `<p>✅ Artifact written (<code>${esc(r.artifactPath)}</code>) — deliveryHash <code>${esc(r.deliveryHash)}</code></p><p>${r.txHash ? txLink(r.txHash, 'submitDelivery ↗') : 'submitted off-chain (no tx)'}</p>`);
    addMsg('system', 'System', `Milestone ${milestone + 1} is now <b>DELIVERED</b> — the verifier can check it. Switch to the Verifier tab.`);
    // Load artifacts FIRST so the verifier dropdown is built from the fresh
    // list (incl. the artifact just written). refreshAll() before
    // loadArtifacts() let the auto-guess fall back to a stale first file
    // (e.g. an empty demo artifact) and wrongly REJECT a valid delivery.
    await loadArtifacts();
    await refreshAll();
  } catch (e) { errMsg('Seller agent', e); }
  setBusy(false);
}

async function doVerify(ev) {
  ev.preventDefault();
  if (busy) return;
  const jobFile = $('verifyJob').value;
  const milestone = Number($('verifyMilestone').value);
  const artifact = $('verifyArtifact').value;
  if (!jobFile || !artifact) { errMsg('Verifier agent', new Error('Pick a delivered milestone and its artifact first.')); return; }
  const job = JOBS.find((j) => j.jobFile === jobFile);
  setBusy(true);
  try {
    addMsg('verifier', 'Verifier agent', `<p>Checking Job #${esc(job?.jobId)} milestone ${milestone + 1} against its criteria — independently, no shared state with buyer/seller…</p>`);
    const r = await api('/api/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobFile, milestone, artifact }),
    });
    const checks = r.checks.map((c) => `<li><span class="${c.pass ? 'pass' : 'fail'}">${c.pass ? '✓' : '✗'}</span> <b>${esc(c.name)}</b> — ${esc(c.detail)}</li>`).join('');
    const outcome = r.decision === 'ACCEPT'
      ? `<p>✅ <b>ACCEPT</b> — all ${r.checks.length} checks passed. Funds released to the seller.</p>`
      : `<p>❌ <b>REJECT</b> — funds refunded to the buyer.</p>`;
    addMsg('verifier', 'Verifier agent', `${outcome}<ul class="checks">${checks}</ul><p>Rationale hash <code>${esc(r.rationaleHash)}</code>${r.txHash ? ` · ${txLink(r.txHash, 'verify tx ↗')}` : ''}</p>`);
    addMsg('system', 'System', r.decision === 'ACCEPT'
      ? `Milestone ${milestone + 1} <b>RELEASED</b> — receipt recorded in ReceiptRegistry (see dashboard).`
      : `Milestone ${milestone + 1} <b>REFUNDED</b> — buyer got the milestone amount back.`);
    await refreshAll();
  } catch (e) { errMsg('Verifier agent', e); }
  setBusy(false);
}

/* ---------------- wiring ---------------- */
async function refreshAll() {
  await loadStatus();
  await loadJobs();
}

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    const role = tab.dataset.role;
    $('form-buyer').classList.toggle('hidden', role !== 'buyer');
    $('form-seller').classList.toggle('hidden', role !== 'seller');
    $('form-verifier').classList.toggle('hidden', role !== 'verifier');
  });
});
$('form-buyer').addEventListener('submit', doHire);
$('form-seller').addEventListener('submit', doDeliver);
$('form-verifier').addEventListener('submit', doVerify);
$('deliverJob').addEventListener('change', refreshDeliverMilestones);
$('verifyJob').addEventListener('change', refreshVerifyMilestones);
$('verifyMilestone').addEventListener('change', refreshVerifyArtifacts);
$('verifyArtifact').addEventListener('change', showArtifactPreview);
$('refreshBtn').addEventListener('click', refreshAll);
$('hirePreset').addEventListener('click', () => {
  $('hireText').value = 'hire seller to write a 300-word research note on HSK testnet USDC, 2 milestones of 1 mUSDC each';
  $('hireCount').value = 2;
  $('hireAmount').value = 1;
  $('hireCriteria').value = 'Milestone 1: 300-word research note on HSK testnet USDC, sources cited, Conclusion section\nMilestone 2: comparison of HSK testnet 133 and Ethereum Sepolia (explorer, faucet, USDC), Conclusion section';
  $('hireText').focus();
});

(async function init() {
  addMsg('system', 'System', 'Welcome to <b>SettleSafe</b> — hire a seller agent, lock funds in escrow under an HSP mandate, and only release them when an independent verifier ACCEPTs the work. Everything on the right is read <b>live from chain 133</b>.');
  addMsg('buyer', 'Buyer agent', '<p>Hi — I can hire a seller for you. Tell me the job, how many milestones, and how much mUSDC each. Try the <b>Demo job preset</b>, or type your own request.</p>');
  await loadStatus();
  await loadArtifacts();
  await loadJobs();
  setInterval(loadJobs, 6000);
  setInterval(loadStatus, 20000);
})();
