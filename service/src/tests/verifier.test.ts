/** Local HSPVerifier — the subset rule + structural checks. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { mandateHash, type Mandate } from '../hsp/mandate.js';
import { verify, type Receipt } from '../hsp/verifier.js';

const ADAPTER = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as `0x${string}`;
const TOKEN = '0x2222222222222222222222222222222222222222';
const PAYER = '0x1111111111111111111111111111111111111111';
const RECIPIENT = '0x3333333333333333333333333333333333333333';

function mandate(over: Partial<Mandate> = {}): Mandate {
  return {
    payer: PAYER,
    recipient: RECIPIENT,
    token: TOKEN,
    amount: 1_000_000n,
    chainId: 133n,
    nonce: 7n,
    expiry: BigInt(Math.floor(Date.now() / 1000) + 3600),
    requiredCapabilities: [],
    ...over,
  };
}

function receiptFor(m: Mandate, over: Partial<Receipt> = {}): Receipt {
  return {
    mandateHash: mandateHash(m),
    txHash: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
    from: m.payer,
    to: m.recipient,
    token: m.token,
    amount: m.amount,
    chainId: m.chainId,
    adapterAddress: ADAPTER,
    satisfiedCapabilities: ['proves:settlement-verified'],
    ...over,
  };
}

const POLICY = { adapterAddress: ADAPTER };

test('ACCEPT: public payment, empty required set, matching receipt', async () => {
  const m = mandate();
  const v = await verify(m, receiptFor(m), [], POLICY);
  assert.equal(v.outcomeClass, 'ACCEPT');
  assert.equal(v.ok, true);
});

test('POLICY: compliant mandate without KYC/sanctions attestations', async () => {
  const m = mandate({ requiredCapabilities: ['attests:kyc', 'attests:sanctions'] });
  const v = await verify(m, receiptFor(m), [], POLICY);
  assert.equal(v.outcomeClass, 'POLICY');
  assert.deepEqual(v.missingCapabilities, ['attests:kyc', 'attests:sanctions']);
});

test('ACCEPT: compliant mandate satisfied by trusted-issuer attestations', async () => {
  const issuer = '0x4444444444444444444444444444444444444444';
  const m = mandate({ requiredCapabilities: ['attests:kyc', 'attests:sanctions'] });
  const v = await verify(
    m,
    receiptFor(m),
    [
      { capability: 'attests:kyc', issuer, subject: PAYER },
      { capability: 'attests:sanctions', issuer, subject: PAYER },
    ],
    { adapterAddress: ADAPTER, trustedIssuers: [issuer] },
  );
  assert.equal(v.outcomeClass, 'ACCEPT');
});

test('POLICY: attestation from an UNTRUSTED issuer does not satisfy', async () => {
  const m = mandate({ requiredCapabilities: ['attests:kyc'] });
  const v = await verify(
    m,
    receiptFor(m),
    [{ capability: 'attests:kyc', issuer: '0x5555555555555555555555555555555555555555', subject: PAYER }],
    { adapterAddress: ADAPTER, trustedIssuers: ['0x4444444444444444444444444444444444444444'] },
  );
  assert.equal(v.outcomeClass, 'POLICY');
});

test('RETRYABLE: no receipt yet', async () => {
  const v = await verify(mandate(), null, [], POLICY);
  assert.equal(v.outcomeClass, 'RETRYABLE');
});

test('PERMANENT: receipt amount mismatch', async () => {
  const m = mandate();
  const v = await verify(m, receiptFor(m, { amount: 999n }), [], POLICY);
  assert.equal(v.outcomeClass, 'PERMANENT');
});

test('PERMANENT: receipt from the wrong adapter (pin enforced)', async () => {
  const m = mandate();
  const v = await verify(m, receiptFor(m, { adapterAddress: '0x6666666666666666666666666666666666666666' }), [], POLICY);
  assert.equal(v.outcomeClass, 'PERMANENT');
});

test('PERMANENT: expired mandate', async () => {
  const m = mandate({ expiry: BigInt(Math.floor(Date.now() / 1000) - 60) });
  const v = await verify(m, receiptFor(m), [], POLICY);
  assert.equal(v.outcomeClass, 'PERMANENT');
});

test('PERMANENT: no adapter pinned — fail closed', async () => {
  const m = mandate();
  const v = await verify(m, receiptFor(m), [], {
    adapterAddress: '0x0000000000000000000000000000000000000000',
  });
  assert.equal(v.outcomeClass, 'PERMANENT');
});

test('PERMANENT: receipt for a different mandate', async () => {
  const m = mandate();
  const other = mandate({ nonce: 99n });
  const v = await verify(m, receiptFor(other), [], POLICY);
  assert.equal(v.outcomeClass, 'PERMANENT');
});

test('ACCEPT: receipt signed by the pinned adapter recovers correctly', async () => {
  // Build a receipt signed with a real adapter key via the coordinator's
  // canonical encoding — proves the sign/verify round-trip works.
  const adapterKey = generatePrivateKey();
  const adapterAccount = privateKeyToAccount(adapterKey);
  const { LocalCoordinator } = await import('../hsp/coordinator.js');
  const coord = new LocalCoordinator({ adapterAccount });
  const { signMandate } = await import('../hsp/mandate.js');
  const payer = privateKeyToAccount(generatePrivateKey());
  const signed = await signMandate(payer, {
    recipient: RECIPIENT,
    token: TOKEN,
    amount: 1_000_000n,
    chainId: 133n,
    nonce: 1n,
    expiry: BigInt(Math.floor(Date.now() / 1000) + 3600),
    requiredCapabilities: [],
  });
  await coord.registerPayment({ mandate: signed.mandate, signature: signed.signature });
  const txHash = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd';
  await coord.observePayment(signed.mandateHash, { txHash });
  const rec = coord.getPayment(signed.mandateHash).body.receipt as unknown as Receipt;
  assert.ok(rec.signature, 'receipt should carry an adapter signature');
  const v = await verify(signed.mandate, rec, [], { adapterAddress: adapterAccount.address });
  assert.equal(v.outcomeClass, 'ACCEPT');
});
