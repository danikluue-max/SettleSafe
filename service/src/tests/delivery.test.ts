/** Verifier agent checks (delivery vs criteria) + seller artifact. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDelivery } from '../agents/verifier.js';
import { buildArtifact } from '../agents/seller.js';

const CRITERIA =
  'Milestone 1: 300-word research note on HSK testnet USDC, sources cited, Conclusion section';

test('good artifact ACCEPTs all checks', () => {
  const artifact = buildArtifact('Research note on HSK testnet USDC', CRITERIA, 0);
  assert.ok(artifact.split(/\s+/).length >= 150, 'demo artifact should be >= 150 words');
  const v = checkDelivery(artifact, CRITERIA);
  assert.equal(v.decision, 'ACCEPT');
  assert.ok(v.checks.every((c) => c.pass));
});

test('empty artifact REJECTs (artifact-exists + length fail)', () => {
  const v = checkDelivery('', CRITERIA);
  assert.equal(v.decision, 'REJECT');
  assert.ok(v.checks.find((c) => c.name === 'artifact-exists' && !c.pass));
  assert.ok(v.checks.find((c) => c.name === 'length-adequate' && !c.pass));
});

test('garbage filler REJECTs (not-garbage + relevance fail)', () => {
  const v = checkDelivery('asdf '.repeat(200), CRITERIA);
  assert.equal(v.decision, 'REJECT');
  assert.ok(v.checks.find((c) => c.name === 'not-garbage' && !c.pass));
});

test('short but relevant note REJECTs on length only', () => {
  const v = checkDelivery('HSK testnet USDC research note. Conclusion: it works.', CRITERIA);
  assert.equal(v.decision, 'REJECT');
  assert.ok(v.checks.find((c) => c.name === 'length-adequate' && !c.pass));
});

test('long off-topic note REJECTs on relevance', () => {
  const filler = 'The history of maritime navigation and the evolution of sailing ships across centuries. '.repeat(12);
  const v = checkDelivery(filler, CRITERIA);
  assert.equal(v.decision, 'REJECT');
  assert.ok(v.checks.find((c) => c.name === 'criteria-relevant' && !c.pass));
});
