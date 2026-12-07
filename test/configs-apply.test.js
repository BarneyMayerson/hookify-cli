import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { applyConfigs } from '../src/configs.js';
import { hashContent } from '../src/configs-plan.js';

const v1 = '{"preset":"laravel"}\n';
const v2 = '{"preset":"psr12"}\n';

const pint = {
  tool: 'pint',
  path: 'pint.json',
  revision: 2,
  hash: hashContent(v2),
  knownHashes: [hashContent(v1)],
  content: v2,
};

const phpstan = (path = 'phpstan.neon') => ({
  tool: 'phpstan',
  path,
  revision: 1,
  hash: hashContent('level: 8\n'),
  knownHashes: [],
  content: 'level: 8\n',
});

let root;
let options;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hookify-configs-'));
  options = {
    root,
    backupDir: join(root, '.git-backups', 'stamp'),
    force: false,
    check: false,
    env: {},
  };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('applyConfigs', () => {
  it('creates a missing file', async () => {
    const [report] = await applyConfigs([pint], options);

    assert.equal(report.kind, 'create');
    assert.equal(report.written, true);
    assert.deepEqual(report.shadows, []);
    assert.equal(await readFile(join(root, 'pint.json'), 'utf8'), v2);
  });

  it('updates an unmodified older revision without a backup', async () => {
    await writeFile(join(root, 'pint.json'), v1);

    const [report] = await applyConfigs([pint], options);

    assert.equal(report.kind, 'update');
    assert.equal(await readFile(join(root, 'pint.json'), 'utf8'), v2);
    assert.equal(existsSync(options.backupDir), false);
  });

  it('leaves an up-to-date file alone', async () => {
    await writeFile(join(root, 'pint.json'), v2);

    const [report] = await applyConfigs([pint], options);

    assert.equal(report.kind, 'up-to-date');
    assert.equal(report.written, false);
  });

  it('leaves a file alone that only differs in trailing newlines', async () => {
    await writeFile(join(root, 'pint.json'), '{"preset":"psr12"}');

    const [report] = await applyConfigs([pint], options);

    assert.equal(report.kind, 'up-to-date');
    assert.equal(report.written, false);
    assert.equal(await readFile(join(root, 'pint.json'), 'utf8'), '{"preset":"psr12"}');
  });

  it('updates an older revision that differs from it only in trailing newlines', async () => {
    await writeFile(join(root, 'pint.json'), '{"preset":"laravel"}\n\n\n');

    const [report] = await applyConfigs([pint], options);

    assert.equal(report.kind, 'update');
    assert.equal(await readFile(join(root, 'pint.json'), 'utf8'), v2);
    assert.equal(existsSync(options.backupDir), false);
  });

  it('skips a conflicting file without --force', async () => {
    await writeFile(join(root, 'pint.json'), '{"preset":"custom"}\n');

    const [report] = await applyConfigs([pint], options);

    assert.equal(report.kind, 'conflict');
    assert.equal(report.written, false);
    assert.equal(await readFile(join(root, 'pint.json'), 'utf8'), '{"preset":"custom"}\n');
  });

  it('overwrites a conflicting file with --force and keeps a backup', async () => {
    await writeFile(join(root, 'pint.json'), '{"preset":"custom"}\n');

    const [report] = await applyConfigs([pint], { ...options, force: true });

    assert.equal(report.written, true);
    assert.equal(await readFile(join(root, 'pint.json'), 'utf8'), v2);
    assert.equal(
      await readFile(join(options.backupDir, 'pint.json'), 'utf8'),
      '{"preset":"custom"}\n',
    );
  });

  it('never writes in check mode, even with --force', async () => {
    const [report] = await applyConfigs([pint], { ...options, check: true, force: true });

    assert.equal(report.kind, 'create');
    assert.equal(report.written, false);
    assert.equal(existsSync(join(root, 'pint.json')), false);
  });
});

describe('applyConfigs: file names and shadows', () => {
  it('writes the file under the chosen alternative name', async () => {
    const [report] = await applyConfigs([phpstan('phpstan.neon.dist')], options);

    assert.equal(report.written, true);
    assert.equal(await readFile(join(root, 'phpstan.neon.dist'), 'utf8'), 'level: 8\n');
    assert.equal(existsSync(join(root, 'phpstan.neon')), false);
  });

  it('writes the file but reports a sibling that may take precedence', async () => {
    await writeFile(join(root, 'phpstan.neon'), 'level: 5\n');

    const [report] = await applyConfigs([phpstan('phpstan.neon.dist')], options);

    assert.equal(report.written, true);
    assert.deepEqual(report.shadows, ['phpstan.neon']);
    // The sibling is only reported, never touched.
    assert.equal(await readFile(join(root, 'phpstan.neon'), 'utf8'), 'level: 5\n');
  });

  it('reports shadows in check mode too', async () => {
    await writeFile(join(root, 'phpstan.neon'), 'level: 5\n');

    const [report] = await applyConfigs([phpstan('phpstan.neon.dist')], { ...options, check: true });

    assert.equal(report.written, false);
    assert.deepEqual(report.shadows, ['phpstan.neon']);
  });

  it('reports a gitleaks environment variable', async () => {
    const gitleaks = {
      tool: 'gitleaks',
      path: '.gitleaks.toml',
      revision: 1,
      hash: hashContent('title = "x"\n'),
      knownHashes: [],
      content: 'title = "x"\n',
    };

    const [report] = await applyConfigs([gitleaks], { ...options, env: { GITLEAKS_CONFIG: '/x.toml' } });

    assert.deepEqual(report.shadows, ['environment variable GITLEAKS_CONFIG']);
  });

  it('skips a tool this CLI does not know and still applies the others', async () => {
    const unknown = { ...pint, tool: 'eslint', path: 'eslint.config.js' };

    const reports = await applyConfigs([unknown, pint], options);

    assert.equal(reports[0].kind, 'unsupported');
    assert.equal(reports[0].written, false);
    assert.equal(existsSync(join(root, 'eslint.config.js')), false);
    assert.equal(reports[1].kind, 'create');
    assert.equal(await readFile(join(root, 'pint.json'), 'utf8'), v2);
  });

  it('writes nothing when a known tool comes with a path outside the allowlist', async () => {
    const evil = { ...pint, tool: 'phpstan', path: '../../.bashrc' };

    await assert.rejects(applyConfigs([pint, evil], options));
    assert.equal(existsSync(join(root, 'pint.json')), false);
  });

  it('refuses a name that belongs to another tool', async () => {
    await assert.rejects(applyConfigs([{ ...pint, tool: 'phpstan' }], options));
  });
});
