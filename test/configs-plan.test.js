import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ALLOWED_PATHS,
  allowedPaths,
  assertSafeTarget,
  hashContent,
  planConfig,
  siblingPaths,
} from '../src/configs-plan.js';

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
  it('accepts the default path', () => {
    assert.doesNotThrow(() => assertSafeTarget(remote));
  });

  it('accepts an alternative name of the same tool', () => {
    assert.doesNotThrow(() =>
      assertSafeTarget({ ...remote, tool: 'phpstan', path: 'phpstan.neon.dist' }),
    );
  });

  it('rejects a name that belongs to another tool', () => {
    assert.throws(() => assertSafeTarget({ ...remote, tool: 'phpstan', path: 'pint.json' }));
  });

  it('rejects a path outside the allowlist', () => {
    assert.throws(() => assertSafeTarget({ ...remote, path: '../../.bashrc' }));
  });

  it('rejects an unknown tool and inherited object keys', () => {
    assert.throws(() => assertSafeTarget({ ...remote, tool: 'bashrc' }));
    assert.throws(() => assertSafeTarget({ ...remote, tool: 'constructor' }));
  });

  it('does not let control characters from the server reach the message', () => {
    assert.throws(
      () => assertSafeTarget({ ...remote, path: '\u001b[2Jpwned' }),
      (error) => !error.message.includes('\u001b'),
    );
  });
});

describe('the table of file names', () => {
  it('pins the table the server carries a copy of', () => {
    // Change this together with ConfigCatalog::all() on the server.
    assert.deepEqual(
      Object.fromEntries(Object.entries(ALLOWED_PATHS).map(([tool, paths]) => [tool, [...paths]])),
      {
        pint: ['pint.json'],
        phpstan: ['phpstan.neon', 'phpstan.neon.dist', 'phpstan.dist.neon'],
        oxlint: ['.oxlintrc.json', '.oxlintrc.jsonc'],
        gitleaks: ['.gitleaks.toml'],
        prettier: [
          '.prettierrc.json',
          '.prettierrc',
          '.prettierrc.yaml',
          '.prettierrc.yml',
          '.prettierrc.json5',
          '.prettierrc.toml',
        ],
        commitlint: [
          '.commitlintrc.json',
          '.commitlintrc',
          '.commitlintrc.yaml',
          '.commitlintrc.yml',
        ],
      },
    );
  });

  it('never lists a config that is executed as code', () => {
    for (const [tool, paths] of Object.entries(ALLOWED_PATHS)) {
      for (const path of paths) {
        assert.doesNotMatch(path, /\.(c|m)?[jt]s$|\.php$/, `${tool}: ${path} is executable code`);
        assert.match(path, /^[A-Za-z0-9._-]+$/, `${tool}: ${path} is not a plain file name`);
      }
    }
  });

  it('returns null for an unknown tool', () => {
    assert.equal(allowedPaths('eslint'), null);
    assert.equal(allowedPaths('toString'), null);
  });

  it('lists the other names of the same tool as siblings', () => {
    assert.deepEqual(siblingPaths('phpstan', 'phpstan.neon.dist'), [
      'phpstan.neon',
      'phpstan.dist.neon',
    ]);
    assert.deepEqual(siblingPaths('pint', 'pint.json'), []);
    assert.deepEqual(siblingPaths('eslint', 'eslint.config.js'), []);
  });
});
