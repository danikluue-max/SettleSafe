/** Local Coordinator stub — endpoint shapes + status flow. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { signMandate } from '../hsp/mandate.js';
import { LocalCoordinator } from '../hsp/coordinator.js';

async function registered(coord: LocalCoordinator) {
  const payer = privateKeyToAccount(generatePrivateKey());
  const signed = await signMandate(payer, {
    recipient: '0x3333333333333333333333333333333333333333',
    token: '0x2222222222222222222222222222222222222222',
    amount: 1_000_000n,
    chainId: 133n,
    nonce: 42n,
    expiry: BigInt(Math.floor(Date.now() / 1000) + 3600),
    requiredCapabilities: [],
  });
  const res = await coord.registerPayment({ mandate: signed.mandate, signature: signed.signature });
  assert.equal(res.status, 201);
  return { payer, signed };
}

test('register → REGISTERED; double register → 409; bad signature → 400', async () => {
  const coord = new LocalCoordinator({ adapterAccount: privateKeyToAccount(generatePrivateKey()) });
  const { signed } = await registered(coord);
  const again = await coord.registerPayment({ mandate: signed.mandate, signature: signed.signature });
  assert.equal(again.status, 409);
  const bad = await coord.registerPayment({
    mandate: signed.mandate,
    signature: '0xdeadbeef',
  });
  assert.equal(bad.status, 400);
});

test('observe without txHash → 202; with txHash → SETTLED; explain traces ACCEPT', async () => {
  const coord = new LocalCoordinator({ adapterAccount: privateKeyToAccount(generatePrivateKey()) });
  const { signed } = await registered(coord);
  const pending = await coord.observePayment(signed.mandateHash, {});
  assert.equal(pending.status, 202);
  const done = await coord.observePayment(signed.mandateHash, {
    txHash: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd',
  });
  assert.equal(done.status, 200);
  assert.equal(done.body.status, 'SETTLED');
  const explain = coord.explainPayment(signed.mandateHash);
  assert.equal(explain.body.outcomeClass, 'ACCEPT');
  const trace = explain.body.trace as string[];
  assert.ok(trace.some((t) => t.includes('ACCEPT')));
  const got = coord.getPayment(signed.mandateHash);
  assert.equal(got.body.status, 'SETTLED');
});

test('unknown payment → 404 on get/explain/observe', async () => {
  const coord = new LocalCoordinator();
  const id = '0x0000000000000000000000000000000000000000000000000000000000000001';
  assert.equal(coord.getPayment(id).status, 404);
  assert.equal(coord.explainPayment(id).status, 404);
  assert.equal((await coord.observePayment(id, {})).status, 404);
});

test('/chains pins the adapter address; /requirements + /stats shape', async () => {
  const adapterAccount = privateKeyToAccount(generatePrivateKey());
  const coord = new LocalCoordinator({ adapterAccount });
  const chains = coord.chains().chains as { adapterAddress: string }[];
  assert.equal(chains[0].adapterAddress.toLowerCase(), adapterAccount.address.toLowerCase());
  assert.equal(typeof coord.requirements('133').chain, 'number');
  assert.equal((coord.stats() as { totalPayments: number }).totalPayments, 0);
});
