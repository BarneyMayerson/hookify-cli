import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// End-to-end: the real CLI process against a fake Hookify API and a scratch
// git repository. It covers the orchestration in `sync()`, which the unit
// tests of hooks.js and cache.js cannot see.
//
// The API answers every request with the current `manifest` / `status`, so
// the request path and headers are not checked here. If fetchManifest() needs
// a specific response shape, adjust `manifestBody()` below.

const CLI = fileURLToPath(new URL('../src/index.js', import.meta.url));

let server;
let port;
let status = 200;
let reason; // the `reason` of a 401 answer
let manifest;

const check = (id, run) => ({ id, run });

function setManifest(hooks) {
  status = 200;
  reason = undefined;
  manifest = {
    schema_version: 1,
    project: { id: 1, name: 'Acme' },
    hooks: { 'pre-commit': [], 'commit-msg': [], ...hooks },
  };
}

const manifestBody = () => (status === 200 ? manifest : { message: 'Unauthenticated.', reason });

before(async () => {
  server = createServer((req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(manifestBody()));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

after(() => server.close());

function newRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'hookify-e2e-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

// Asynchronous on purpose: spawnSync would block this process, and with it
// the fake API server that the CLI is waiting for.
function runSync(repo, args = []) {
  const env = {
    ...process.env,
    HOOKIFY_TOKEN: 'hk_test_token',
    HOOKIFY_API: `http://127.0.0.1:${port}/api/v1`,
    NO_COLOR: '1',
  };

  // `node --test` sets FORCE_COLOR for its children. Together with NO_COLOR,
  // Node prints a warning to stderr, which breaks the "prints nothing" test.
  delete env.FORCE_COLOR;

  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, 'sync', ...args],
      { cwd: repo, env },
      (error, stdout, stderr) => resolve({ status: error?.code ?? 0, stdout, stderr }),
    );
  });
}

const hookPath = (repo, name) => join(repo, '.git', 'hooks', name);

describe('hookify sync', () => {
  test('installs a hook and reports it', async () => {
    const repo = newRepo();
    setManifest({ 'pre-commit': [check('pint', 'vendor/bin/pint --test')] });

    const result = await runSync(repo);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /Hookify · Acme/);
    assert.match(result.stdout, /pre-commit hook installed \(1 check\)/);
    assert.ok(existsSync(hookPath(repo, 'pre-commit')));
  });

  test('removes a managed hook when every check of that type is disabled', async () => {
    const repo = newRepo();

    setManifest({ 'pre-commit': [check('pint', 'vendor/bin/pint --test')] });
    await runSync(repo);
    assert.ok(existsSync(hookPath(repo, 'pre-commit')));

    setManifest({ 'pre-commit': [] });
    const result = await runSync(repo);

    assert.equal(existsSync(hookPath(repo, 'pre-commit')), false);
    assert.match(result.stdout, /pre-commit hook removed/);
    assert.match(result.stderr, /No checks are enabled/);
  });

  test('a deleted project removes the managed hooks and fails', async () => {
    const repo = newRepo();
    setManifest({ 'pre-commit': [check('pint', 'vendor/bin/pint --test')] });
    await runSync(repo);

    status = 401;
    reason = 'project_deleted';
    const result = await runSync(repo);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /no longer exists/);
    assert.equal(existsSync(hookPath(repo, 'pre-commit')), false);
  });

  test('a replaced token keeps the hooks and says so', async () => {
    const repo = newRepo();
    setManifest({ 'pre-commit': [check('pint', 'vendor/bin/pint --test')] });
    await runSync(repo);

    status = 401;
    reason = 'token_revoked';
    const result = await runSync(repo);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /was replaced/);
    assert.ok(existsSync(hookPath(repo, 'pre-commit')));
  });

  test('an unrecognised token keeps the hooks', async () => {
    const repo = newRepo();
    setManifest({ 'pre-commit': [check('pint', 'vendor/bin/pint --test')] });
    await runSync(repo);

    status = 401;
    reason = undefined; // an older server sends no reason
    const result = await runSync(repo);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /not recognized/);
    assert.ok(existsSync(hookPath(repo, 'pre-commit')));
  });

  test('--quiet prints nothing when everything went well', async () => {
    const repo = newRepo();
    setManifest({ 'pre-commit': [check('pint', 'vendor/bin/pint --test')] });

    const result = await runSync(repo, ['--quiet']);

    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.ok(existsSync(hookPath(repo, 'pre-commit')));
  });

  test('--verbose shows the command of each check', async () => {
    const repo = newRepo();
    setManifest({ 'pre-commit': [check('pint', 'vendor/bin/pint --test')] });

    const result = await runSync(repo, ['--verbose']);

    assert.match(result.stdout, /pint vendor\/bin\/pint --test/);
  });
});