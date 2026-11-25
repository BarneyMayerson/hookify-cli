import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { assertSafeTarget, hashContent, planConfig } from '../src/configs-plan.js';

const v1 = '{"preset":"laravel"}\n';
const v2 = '{"preset":"psr12"}\n';

/** @type {import('../src/configs-plan.js').RemoteConfig} */
const remote = {
  tool: 'pint',
  path: 'pint.json',
  revision: 2,
  hash: hashContent(v2),
  knownHashes: [hashContent(v1)],
  content: v2,
};

describe('planConfig', () => {
  it('creates a missing file', () => {
    assert.deepEqual(planConfig(remote, null), { kind: 'create' });
  });

  it('reports up-to-date for identical content', () => {
    assert.deepEqual(planConfig(remote, v2), { kind: 'up-to-date' });
  });

  it('ignores CRLF differences', () => {
    assert.deepEqual(planConfig(remote, v2.replaceAll('\n', '\r\n')), { kind: 'up-to-date' });
  });

  it('updates an unmodified older revision', () => {
    assert.deepEqual(planConfig(remote, v1), { kind: 'update' });
  });

  it('flags a hand-edited file as a conflict', () => {
    assert.deepEqual(planConfig(remote, '{"preset":"custom"}\n'), { kind: 'conflict' });
  });
});

describe('assertSafeTarget', () => {
  it('accepts the allowlisted path', () => {
    assert.doesNotThrow(() => assertSafeTarget(remote));
  });

  it('rejects a path outside the allowlist', () => {
    assert.throws(() => assertSafeTarget({ ...remote, path: '../../.bashrc' }));
  });

  it('rejects an unknown tool', () => {
    assert.throws(() => assertSafeTarget({ ...remote, tool: 'bashrc' }));
  });

  it('rejects inherited object keys as tool ids', () => {
    assert.throws(() => assertSafeTarget({ ...remote, tool: 'constructor' }));
  });
});