import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ciOutputs, readyEvent } from './ci-outputs.mjs';

const ready = { event: 'acceptance_ready', id: 'gh1-1-abc', tier: 'cloud', state: '/w/.wrangler/acceptance/gh1-1-abc/state.json', base_url: 'https://x' };

test('finds the ready event among build output', () => {
  const output = `> build\nvite building...\n{not json\n${JSON.stringify(ready)}\n`;
  assert.equal(readyEvent(output).state, ready.state);
});

test('fails without a ready event', () => {
  assert.throws(() => readyEvent('build ok\n{"event":"other"}\n'), /no acceptance_ready/);
});

test('prints state and worker, and nothing secret', () => {
  const state = { resources: { worker: 'oasis-acc-gh1-1-abc' }, control_token: 'secret-value', admin_secret: 'secret-value' };
  const out = ciOutputs(JSON.stringify(ready), () => JSON.stringify(state));
  assert.equal(out, `state=${ready.state}\nworker=oasis-acc-gh1-1-abc\n`);
  assert.doesNotMatch(out, /secret-value/);
});

test('omits worker for the local tier and rejects odd worker names', () => {
  assert.equal(ciOutputs(JSON.stringify(ready), () => '{}'), `state=${ready.state}\n`);
  assert.throws(() => ciOutputs(JSON.stringify(ready), () => JSON.stringify({ resources: { worker: 'owasp-oasis' } })), /unexpected worker/);
});
