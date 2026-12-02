import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { findShadows } from '../src/configs-shadows.js';

let root;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hookify-shadows-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('findShadows', () => {
  it('finds nothing in a clean repository', async () => {
    assert.deepEqual(await findShadows('phpstan', 'phpstan.neon', { root, env: {} }), []);
  });

  it('finds another file name of the same tool', async () => {
    await writeFile(join(root, 'phpstan.neon'), 'level: 5');

    assert.deepEqual(await findShadows('phpstan', 'phpstan.neon.dist', { root, env: {} }), [
      'phpstan.neon',
    ]);
  });

  it('does not count the managed file itself', async () => {
    await writeFile(join(root, 'phpstan.neon'), 'level: 5');

    assert.deepEqual(await findShadows('phpstan', 'phpstan.neon', { root, env: {} }), []);
  });

  it('ignores files that belong to other tools', async () => {
    await writeFile(join(root, 'pint.json'), '{}');

    assert.deepEqual(await findShadows('phpstan', 'phpstan.neon', { root, env: {} }), []);
  });

  it('finds the "prettier" key in package.json', async () => {
    await writeFile(join(root, 'package.json'), '{"name":"x","prettier":{"semi":false}}');

    assert.deepEqual(await findShadows('prettier', '.prettierrc.json', { root, env: {} }), [
      'package.json ("prettier" key)',
    ]);
  });

  it('ignores a package.json without the key, or one that is not valid JSON', async () => {
    await writeFile(join(root, 'package.json'), '{"name":"x"}');
    assert.deepEqual(await findShadows('prettier', '.prettierrc.json', { root, env: {} }), []);

    await writeFile(join(root, 'package.json'), '{broken');
    assert.deepEqual(await findShadows('prettier', '.prettierrc.json', { root, env: {} }), []);
  });

  it('reports a gitleaks environment variable that takes precedence', async () => {
    assert.deepEqual(
      await findShadows('gitleaks', '.gitleaks.toml', { root, env: { GITLEAKS_CONFIG: '/x.toml' } }),
      ['environment variable GITLEAKS_CONFIG'],
    );
    assert.deepEqual(
      await findShadows('gitleaks', '.gitleaks.toml', {
        root,
        env: { GITLEAKS_CONFIG_TOML: 'title = "x"' },
      }),
      ['environment variable GITLEAKS_CONFIG_TOML'],
    );
  });

  it('ignores an empty gitleaks environment variable', async () => {
    assert.deepEqual(
      await findShadows('gitleaks', '.gitleaks.toml', { root, env: { GITLEAKS_CONFIG: '' } }),
      [],
    );
  });

  it('does not apply tool-specific sources to other tools', async () => {
    await writeFile(join(root, 'package.json'), '{"prettier":{}}');

    assert.deepEqual(
      await findShadows('pint', 'pint.json', { root, env: { GITLEAKS_CONFIG: '/x.toml' } }),
      [],
    );
  });
});
