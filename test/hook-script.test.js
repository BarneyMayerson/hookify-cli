import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { detectTool, installHint, installHook, renderHook } from '../src/hooks.js';

const posixOnly = { skip: process.platform === 'win32' && 'needs a POSIX sh' };

// A composer-style check: vendor/bin/<name> --test
const check = (name) => ({ id: name, run: `vendor/bin/${name} --test` });

// A fake tool: leaves a marker file so a test can tell whether it ran.
const fakeTool = (name, { exitCode = 0, output = '' } = {}) =>
  `touch "ran-${name}"\n${output ? `echo '${output}'\n` : ''}exit ${exitCode}`;

/**
 * Installs a hook into a scratch project and executes it with `sh`, the way
 * git would: from the working tree root, with the hook arguments appended.
 */
function runHook(checks, { files = {}, args = [], hookName = 'pre-commit', options, env = {} } = {}) {
  const project = mkdtempSync(join(tmpdir(), 'hookify-proj-'));
  const gitDir = join(project, '.git');
  mkdirSync(join(gitDir, 'hooks'), { recursive: true });

  for (const [path, body] of Object.entries(files)) {
    const full = join(project, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, `#!/bin/sh\n${body}\n`);
    chmodSync(full, 0o755);
  }

  installHook(gitDir, hookName, 'Acme', checks, options);

  const result = spawnSync('sh', [join(gitDir, 'hooks', hookName), ...args], {
    cwd: project,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', LC_ALL: 'en_US.UTF-8', ...env },
  });

  return { ...result, project };
}

describe('detectTool', () => {
  // Keep these commands in sync with ChecksCatalog::all() on the server.
  const cases = [
    ['vendor/bin/pint --dirty --test', { kind: 'composer', name: 'pint', path: 'vendor/bin/pint' }],
    ['vendor/bin/phpstan analyse --no-progress', { kind: 'composer', name: 'phpstan', path: 'vendor/bin/phpstan' }],
    ['npx --no-install oxlint --deny-warnings', { kind: 'node', name: 'oxlint', path: 'node_modules/.bin/oxlint' }],
    ['npx --no-install oxfmt --check .', { kind: 'node', name: 'oxfmt', path: 'node_modules/.bin/oxfmt' }],
    ['npx --no-install commitlint --edit "$1"', { kind: 'node', name: 'commitlint', path: 'node_modules/.bin/commitlint' }],
    ['gitleaks protect --staged --redact', { kind: 'system', name: 'gitleaks' }],
    ['mago lint --staged', { kind: 'system', name: 'mago' }],
    ['mago fmt --check', { kind: 'system', name: 'mago' }],
    ['mago analyze --staged', { kind: 'system', name: 'mago' }],
    // A plain npx downloads the tool on demand, so it can never be "missing".
    ['npx prettier --check .', null],
    // Nothing that could be interpolated into the generated shell is accepted.
    ['vendor/bin/$(whoami) --test', null],
    ['npx --no-install "evil name" .', null],
  ];

  for (const [run, expected] of cases) {
    test(run, () => assert.deepEqual(detectTool(run), expected));
  }
});

describe('installHint', () => {
  test('composer tools map to their package', () => {
    assert.equal(installHint({ kind: 'composer', name: 'pint' }), 'composer require --dev laravel/pint');
    assert.equal(installHint({ kind: 'composer', name: 'phpstan' }), 'composer require --dev phpstan/phpstan');
  });

  test('node tools follow the package manager', () => {
    const tool = { kind: 'node', name: 'oxlint' };

    assert.equal(installHint(tool, 'npm'), 'npm install -D oxlint');
    assert.equal(installHint(tool, 'pnpm'), 'pnpm add -D oxlint');
    assert.equal(installHint(tool, 'yarn'), 'yarn add -D oxlint');
    assert.equal(installHint(tool, 'bun'), 'bun add -d oxlint');
  });

  test('commitlint is installed through @commitlint/cli', () => {
    assert.equal(installHint({ kind: 'node', name: 'commitlint' }, 'npm'), 'npm install -D @commitlint/cli');
  });

  test('mago must be on the PATH, pinned, and is not satisfied by vendor/bin/mago', () => {
    const hint = installHint({ kind: 'system', name: 'mago' });

    assert.match(hint, /mago\.carthage\.software/);
    assert.match(hint, /pin its version/);
    assert.match(hint, /PATH/);
  });

  test('no hint can break out of the single quotes it is placed in', () => {
    const tools = [
      { kind: 'composer', name: 'pint' },
      { kind: 'composer', name: 'phpstan' },
      { kind: 'composer', name: 'unknown' },
      { kind: 'node', name: 'oxlint' },
      { kind: 'node', name: 'commitlint' },
      { kind: 'system', name: 'gitleaks' },
      { kind: 'system', name: 'mago' },
      { kind: 'system', name: 'unknown' },
    ];

    for (const tool of tools) {
      for (const packageManager of ['npm', 'pnpm', 'yarn', 'bun']) {
        assert.doesNotMatch(installHint(tool, packageManager), /'/, `${tool.kind}:${tool.name}`);
      }
    }
  });

  test('system binaries cannot be installed by a package manager', () => {
    assert.match(installHint({ kind: 'system', name: 'gitleaks' }), /gitleaks/);
    assert.equal(installHint({ kind: 'system', name: 'mytool' }), 'install mytool on your system');
  });
});

describe('renderHook structure', () => {
  test('wraps each command in a function and runs it through hookify_run', () => {
    const script = renderHook('pre-commit', 'Acme', [{ id: 'pint', run: 'vendor/bin/pint --test' }]);

    assert.match(script, /hookify_check_0\(\) \{\n {2}vendor\/bin\/pint --test\n\}/);
    assert.match(script, /hookify_run 'pint' hookify_check_0 "\$@"/);
  });

  test('checks every tool before running any of them', () => {
    const script = renderHook('pre-commit', 'Acme', [check('one'), check('two')]);

    const lastPreflight = script.lastIndexOf('|| hookify_missing');
    const firstRun = script.indexOf('hookify_run \'');

    assert.ok(lastPreflight !== -1 && firstRun !== -1);
    assert.ok(lastPreflight < firstRun);
  });

  test('skips the node_modules check under Yarn Plug\'n\'Play', () => {
    const script = renderHook('pre-commit', 'Acme', [
      { id: 'oxlint', run: 'npx --no-install oxlint --deny-warnings' },
    ]);

    assert.match(script, /\[ -x 'node_modules\/\.bin\/oxlint' \] \|\| \[ -e \.pnp\.cjs \] \|\| hookify_missing/);
  });

  test('reports a tool shared by several checks only once', () => {
    const script = renderHook('pre-commit', 'Acme', [
      { id: 'mago-lint', run: 'mago lint --staged' },
      { id: 'mago-fmt', run: 'mago fmt --check' },
      { id: 'mago-analyze', run: 'mago analyze --staged' },
      { id: 'gitleaks', run: 'gitleaks protect --staged --redact' },
    ]);

    assert.equal(script.match(/hookify_missing 'mago'/g).length, 1);
    assert.equal(script.match(/hookify_missing 'gitleaks'/g).length, 1);
    // All three checks still run.
    assert.equal(script.match(/^hookify_run 'mago-/gm).length, 3);
  });

  test('gives a plain `npx tool` no pre-flight check', () => {
    const script = renderHook('pre-commit', 'Acme', [{ id: 'prettier', run: 'npx prettier --check .' }]);

    assert.doesNotMatch(script, /hookify_missing 'prettier'/);
  });

  test('refuses a check id that could break out of the shell quoting', () => {
    assert.throws(
      () => renderHook('pre-commit', 'Acme', [{ id: "x'; rm -rf ~; '", run: 'true' }]),
      /unsafe id/,
    );
  });
});

describe('installHook (additions)', () => {
  test('creates the hooks directory when the repository has none', () => {
    const gitDir = mkdtempSync(join(tmpdir(), 'hookify-'));

    installHook(gitDir, 'pre-commit', 'Acme', [check('pint')]);

    assert.ok(existsSync(join(gitDir, 'hooks', 'pre-commit')));
  });

  test('marks the hook executable', posixOnly, () => {
    const gitDir = mkdtempSync(join(tmpdir(), 'hookify-'));

    installHook(gitDir, 'pre-commit', 'Acme', [check('pint')]);

    assert.equal(statSync(join(gitDir, 'hooks', 'pre-commit')).mode & 0o111, 0o111);
  });

  test('passes the package manager through to the install hint', () => {
    const gitDir = mkdtempSync(join(tmpdir(), 'hookify-'));

    installHook(gitDir, 'pre-commit', 'Acme', [{ id: 'oxlint', run: 'npx --no-install oxlint .' }], {
      packageManager: 'yarn',
    });

    assert.match(readFileSync(join(gitDir, 'hooks', 'pre-commit'), 'utf8'), /yarn add -D oxlint/);
  });
});

describe('generated hook, executed', posixOnly, () => {
  test('a passing check prints one line and hides the tool output', () => {
    const result = runHook([check('pint')], {
      files: { 'vendor/bin/pint': fakeTool('pint', { output: 'very noisy output' }) },
    });

    assert.equal(result.status, 0);
    assert.match(result.stdout, /✔ pint/);
    assert.doesNotMatch(result.stdout + result.stderr, /very noisy output/);
  });

  test('a failing check shows its own output, aborts and skips the rest', () => {
    const result = runHook([check('first'), check('second'), check('third')], {
      files: {
        'vendor/bin/first': fakeTool('first'),
        'vendor/bin/second': fakeTool('second', { exitCode: 1, output: 'Undefined variable' }),
        'vendor/bin/third': fakeTool('third'),
      },
    });

    assert.equal(result.status, 1);
    assert.match(result.stdout, /✔ first/);
    assert.match(result.stderr, /✖ second/);
    assert.match(result.stderr, /Undefined variable/);
    assert.match(result.stderr, /Commit aborted/);
    assert.equal(existsSync(join(result.project, 'ran-third')), false);
  });

  test('reports every missing tool and runs nothing', () => {
    const result = runHook([check('present'), check('absent'), check('gone')], {
      files: { 'vendor/bin/present': fakeTool('present') },
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /absent is not installed/);
    assert.match(result.stderr, /gone is not installed/);
    assert.equal(existsSync(join(result.project, 'ran-present')), false);
  });

  test('a missing tool shared by several checks is reported once', () => {
    const result = runHook([
      { id: 'one', run: 'absent-tool --first' },
      { id: 'two', run: 'absent-tool --second' },
    ]);

    assert.equal(result.status, 1);
    assert.equal(result.stderr.match(/absent-tool is not installed/g).length, 1);
    assert.match(result.stderr, /Commit aborted/);
  });

  test('runs the three mago checks with the arguments from the catalog', () => {
    const bin = mkdtempSync(join(tmpdir(), 'hookify-bin-'));
    const mago = join(bin, 'mago');
    writeFileSync(mago, '#!/bin/sh\nprintf \'%s\\n\' "$*" >> mago-calls\nexit 0\n');
    chmodSync(mago, 0o755);

    const result = runHook(
      [
        { id: 'mago-lint', run: 'mago lint --staged' },
        { id: 'mago-fmt', run: 'mago fmt --check' },
        { id: 'mago-analyze', run: 'mago analyze --staged' },
      ],
      { env: { PATH: `${bin}:${process.env.PATH}` } },
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /✔ mago-lint/);
    assert.match(result.stdout, /✔ mago-fmt/);
    assert.match(result.stdout, /✔ mago-analyze/);
    assert.equal(
      readFileSync(join(result.project, 'mago-calls'), 'utf8'),
      'lint --staged\nfmt --check\nanalyze --staged\n',
    );
  });

  test('a failing mago check shows its own output and stops the commit', () => {
    const bin = mkdtempSync(join(tmpdir(), 'hookify-bin-'));
    const mago = join(bin, 'mago');
    writeFileSync(mago, '#!/bin/sh\n[ "$1" = analyze ] && { echo "error: mixed type"; exit 1; }\nexit 0\n');
    chmodSync(mago, 0o755);

    const result = runHook(
      [
        { id: 'mago-lint', run: 'mago lint --staged' },
        { id: 'mago-analyze', run: 'mago analyze --staged' },
      ],
      { env: { PATH: `${bin}:${process.env.PATH}` } },
    );

    assert.equal(result.status, 1);
    assert.match(result.stdout, /✔ mago-lint/);
    assert.match(result.stderr, /✖ mago-analyze/);
    assert.match(result.stderr, /error: mixed type/);
  });

  const magoOnMinimalPath =
    spawnSync('sh', ['-c', 'PATH=/usr/bin:/bin command -v mago'], { encoding: 'utf8' }).status === 0;

  test(
    'a Composer-only install (vendor/bin/mago) does not satisfy a check that runs `mago`',
    { skip: magoOnMinimalPath && 'a real mago is on the minimal PATH' },
    () => {
      const result = runHook([{ id: 'mago-lint', run: 'mago lint --staged' }], {
        files: { 'vendor/bin/mago': fakeTool('mago') },
        env: { PATH: '/usr/bin:/bin' },
      });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /mago is not installed/);
      assert.match(result.stderr, /must be on your PATH/);
      assert.equal(existsSync(join(result.project, 'ran-mago')), false);
    },
  );

  test('the install hint follows the project package manager', () => {
    const result = runHook([{ id: 'oxlint', run: 'npx --no-install oxlint --deny-warnings' }], {
      options: { packageManager: 'pnpm' },
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /pnpm add -D oxlint/);
  });

  test('forwards the hook arguments to the checks', () => {
    const checks = [{ id: 'msg', run: 'test "$1" = "COMMIT_EDITMSG"' }];

    assert.equal(runHook(checks, { hookName: 'commit-msg', args: ['COMMIT_EDITMSG'] }).status, 0);
    assert.equal(runHook(checks, { hookName: 'commit-msg', args: ['other'] }).status, 1);
  });

  test('removes its temporary file', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'hookify-tmp-'));

    runHook([check('pint')], {
      files: { 'vendor/bin/pint': fakeTool('pint') },
      env: { TMPDIR: tmp },
    });

    assert.deepEqual(readdirSync(tmp), []);
  });

  test('is valid shell for every command in the catalog', () => {
    // Keep in sync with ChecksCatalog::all() on the server.
    const commands = [
      'vendor/bin/pint --dirty --test',
      'vendor/bin/phpstan analyse --no-progress',
      'npx --no-install oxlint --deny-warnings',
      'npx --no-install oxfmt --check .',
      'npx --no-install eslint .',
      'npx --no-install prettier --check .',
      'gitleaks protect --staged --redact',
      'mago lint --staged',
      'mago fmt --check',
      'mago analyze --staged',
      'npx --no-install commitlint --edit "$1"',
    ];
    const script = renderHook(
      'pre-commit',
      'Acme',
      commands.map((run, i) => ({ id: `check${i}`, run })),
    );

    const dir = mkdtempSync(join(tmpdir(), 'hookify-sh-'));
    const path = join(dir, 'hook');
    writeFileSync(path, script);

    const result = spawnSync('sh', ['-n', path], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  });
});