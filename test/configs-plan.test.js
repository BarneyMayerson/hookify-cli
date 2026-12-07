import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ALLOWED_PATHS,
  allowedPaths,
  assertSafeTarget,
  hashContent,
  normalizeContent,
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

describe('trailing newlines and line endings', () => {
  const published = '{"preset":"laravel"}\n';
  const earlier = '{"preset":"psr12"}\n';

  /** @type {import('../src/configs-plan.js').RemoteConfig} */
  const current = {
    tool: 'pint',
    path: 'pint.json',
    revision: 2,
    hash: hashContent(published),
    knownHashes: [hashContent(earlier)],
    content: published,
  };

  it('treats a missing final newline as the same content', () => {
    assert.deepEqual(planConfig(current, '{"preset":"laravel"}'), { kind: 'up-to-date' });
  });

  it('treats extra trailing newlines as the same content', () => {
    assert.deepEqual(planConfig(current, '{"preset":"laravel"}\n\n\n'), { kind: 'up-to-date' });
  });

  it('treats CRLF with extra trailing newlines as the same content', () => {
    assert.deepEqual(planConfig(current, '{"preset":"laravel"}\r\n\r\n'), { kind: 'up-to-date' });
  });

  it('still recognises an older revision that only differs in trailing newlines', () => {
    assert.deepEqual(planConfig(current, '{"preset":"psr12"}'), { kind: 'update' });
    assert.deepEqual(planConfig(current, '{"preset":"psr12"}\r\n\r\n'), { kind: 'update' });
  });

  it('does not ignore blank lines inside the content or trailing spaces', () => {
    const yaml = { ...current, hash: hashContent('a:\n\nb: 1\n'), content: 'a:\n\nb: 1\n' };

    assert.deepEqual(planConfig(yaml, 'a:\nb: 1\n'), { kind: 'conflict' });
    assert.deepEqual(planConfig(yaml, 'a:\n\nb: 1 \n'), { kind: 'conflict' });
  });

  it('still reports a real difference as a conflict', () => {
    assert.deepEqual(planConfig(current, '{"preset":"custom"}\n'), { kind: 'conflict' });
  });

  it('stays linear on a huge file of newlines', () => {
    const started = performance.now();

    assert.equal(normalizeContent('\n'.repeat(5_000_000)), '\n');
    assert.ok(performance.now() - started < 1000);
  });
});

describe('shared vectors with the server', () => {
  // The same vectors are pinned in ConfigCatalogTest on the server (normalize() and hash()).
  // They must pass unchanged on both sides, or the two implementations have drifted.
  const vectors = [
    {
      name: "no trailing newline",
      input: "a",
      expected: "a\n",
      hash: "87428fc522803d31065e7bce3cf03fe475096631e5e07bbd7a0fde60c4cf25c7",
    },
    {
      name: "one trailing newline",
      input: "a\n",
      expected: "a\n",
      hash: "87428fc522803d31065e7bce3cf03fe475096631e5e07bbd7a0fde60c4cf25c7",
    },
    {
      name: "extra trailing newlines",
      input: "a\n\n\n",
      expected: "a\n",
      hash: "87428fc522803d31065e7bce3cf03fe475096631e5e07bbd7a0fde60c4cf25c7",
    },
    {
      name: "empty",
      input: "",
      expected: "\n",
      hash: "01ba4719c80b6fe911b091a7c05124b64eeece964e09c058ef8f9805daca546b",
    },
    {
      name: "only newlines",
      input: "\n\n",
      expected: "\n",
      hash: "01ba4719c80b6fe911b091a7c05124b64eeece964e09c058ef8f9805daca546b",
    },
    {
      name: "CRLF",
      input: "a\r\nb\r\n",
      expected: "a\nb\n",
      hash: "911169ddaaf146aff539f58c26c489af3b892dff0fe283c1c264c65ae5aa59a2",
    },
    {
      name: "CRLF with extra trailing newlines",
      input: "a\r\nb\r\n\r\n\r\n",
      expected: "a\nb\n",
      hash: "911169ddaaf146aff539f58c26c489af3b892dff0fe283c1c264c65ae5aa59a2",
    },
    {
      name: "inner blank lines are kept",
      input: "a\n\nb",
      expected: "a\n\nb\n",
      hash: "770423513bd0765c18e500000baec91976bcd8267a245437b32572665c6ac370",
    },
    {
      name: "trailing spaces are kept",
      input: "  a  \n",
      expected: "  a  \n",
      hash: "6baa90aeed94857b310dc08d43fcb8d3452b6fa24eb7ea5f6d65797f02f7b42a",
    },
    {
      name: "space-only last line is kept",
      input: "a \n \n",
      expected: "a \n \n",
      hash: "a7e7834cee1bde10a7d5cabd01c2bfc5e63bda2f339fa897bb043a0240ada7e0",
    },
    {
      name: "lone CR is not a line ending",
      input: "a\r",
      expected: "a\r\n",
      hash: "8e4621379786ef42a4fec155cd525c291dd7db3c1fde3478522f4f61c03fd1bd",
    },
    {
      name: "non-ASCII",
      input: "é\n",
      expected: "é\n",
      hash: "edd3a863872a04239eb29ad4bc12fc892b3d4ae57cc7e786a3697816f8e141c2",
    },
  ];

  for (const vector of vectors) {
    it(vector.name, () => {
      assert.equal(normalizeContent(vector.input), vector.expected);
      assert.equal(hashContent(vector.input), vector.hash);
    });
  }
});
