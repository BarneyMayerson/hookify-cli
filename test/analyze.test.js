import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { analyze } from '../src/analyze.js';

function tempProject(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hookify-analyze-'));
  for (const [name, content] of Object.entries(files)) {
    const full = join(dir, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

function fakeExec(responses = {}) {
  return (cmd, args) => {
    const key = [cmd, ...args].join(' ');
    const response = responses[key];
    if (response instanceof Error) throw response;
    return response ?? '';
  };
}

describe('analyze', () => {
  test('detects unused eslint config with no references and stale git history', () => {
    const dir = tempProject({
      'eslint.config.js': 'export default [];',
      'package.json': { devDependencies: { eslint: '^9.0.0' } },
    });

    const exec = fakeExec({
      'git log -1 --format=%cI -- eslint.config.js': '2024-01-15T10:00:00Z\n',
    });

    const result = analyze(dir, exec);

    assert.equal(result.eslint.configs.length, 1);
    assert.equal(result.eslint.declared, true);
    assert.equal(result.eslint.references.any, false);
    assert.equal(result.eslint.probablyUnused, true);
  });

  test('detects prettier referenced in a script', () => {
    const dir = tempProject({
      '.prettierrc': '{"semi": false}',
      'package.json': {
        scripts: { format: 'prettier --write .' },
        devDependencies: { prettier: '^3.0.0' },
      },
    });

    const result = analyze(dir, fakeExec());

    assert.equal(result.prettier.references.scripts, true);
    assert.equal(result.prettier.probablyUnused, false);
  });

  test('detects reference in GitHub workflow', () => {
    const dir = tempProject({
      'eslint.config.js': '',
      '.github/workflows/ci.yml': 'run: npx eslint .',
    });

    const result = analyze(dir, fakeExec());

    assert.equal(result.eslint.references.ci, true);
    assert.ok(result.eslint.references.details.some((d) => d.includes('ci.yml')));
  });

  test('reports existing oxfmt', () => {
    const dir = tempProject({
      'package.json': { devDependencies: { oxfmt: '^0.1.0' } },
      '.oxfmtrc.json': '{}',
    });

    const result = analyze(dir);

    assert.equal(result.oxc.oxfmt, true);
  });

  test('reuses detectPackageManager', () => {
    const dir = tempProject({
      'package.json': { packageManager: 'pnpm@9.0.0' },
      'pnpm-lock.yaml': '',
    });

    assert.equal(analyze(dir).packageManager, 'pnpm');
  });
});