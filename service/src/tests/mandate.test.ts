/** Mandate signing / verification — no chain needed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  mandateHash,
  signMandate,
  verifyMandateSignature,
  CAPS,
  type Mandate,
} from '../hsp/mandate.js';

function baseMandate(): Omit<Mandate, 'payer'> {
  return {
    recipient: '0x1111111111111111111111111111111111111111',
    token: '0x2222222222222222222222222222222222222222',
    amount: 2_000_000n,
    chainId: 133n,
    nonce: 1n,
    expiry: BigInt(Math.floor(Date.now() / 1000) + 3600),
    requiredCapabilities: [],
  };
}

test('signMandate: signature recovers to payer; paymentId is deterministic', async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const signed = await signMandate(account, baseMandate());
  assert.equal(signed.mandate.payer, account.address);
  assert.equal(signed.mandateHash, mandateHash(signed.mandate));
  const { valid, signer } = await verifyMandateSignature(signed);
  assert.equal(valid, true);
  assert.equal(signer.toLowerCase(), account.address.toLowerCase());
});

test('signMandate: tampering with the amount breaks the signature', async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const signed = await signMandate(account, baseMandate());
  const tampered = { ...signed, mandate: { ...signed.mandate, amount: 1n } };
  const { valid } = await verifyMandateSignature(tampered);
  assert.equal(valid, false);
});

test('mandateHash: same mandate, same hash; different nonce, different hash', async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const a = await signMandate(account, baseMandate());
  const b = await signMandate(account, { ...baseMandate(), nonce: 2n });
  assert.equal(a.mandateHash, mandateHash(a.mandate));
  assert.notEqual(a.mandateHash, b.mandateHash);
});

test('capability strings use the guide verb:object:version form', () => {
  assert.equal(CAPS.settlementVerified, 'proves:settlement-verified');
  assert.equal(CAPS.kyc, 'attests:kyc');
  assert.equal(CAPS.sanctions, 'attests:sanctions');
});
