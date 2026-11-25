import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { hashContent } from '../src/configs-plan.js';
import { applyConfigs } from '../src/configs.js';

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

let root;
let options;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hookify-configs-'));
  options = { root, backupDir: join(root, '.git-backups', 'stamp'), force: false, check: false };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('applyConfigs', () => {
  it('creates a missing file', async () => {
    const [report] = await applyConfigs([pint], options);

    assert.equal(report.kind, 'create');
    assert.equal(report.written, true);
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

  it('writes nothing when any target is unsafe', async () => {
    const evil = { ...pint, tool: 'phpstan', path: '../../.bashrc' };

    await assert.rejects(applyConfigs([pint, evil], options));
    assert.equal(existsSync(join(root, 'pint.json')), false);
  });
});