#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

import { installHook, removeManagedHook, clearManagedHooks, HOOK_TYPES } from './hooks.js';
import { resolveManifest, clearCache } from './cache.js';
import { resolveGitDir, repoRoot, detectMonorepo } from './repo.js';
import { fetchManifest, UnauthorizedError } from './api.js';
import {
  MIGRATION_BRANCH,
  isWorkingTreeClean,
  currentBranchExists,
  currentRef,
  createMigrationBranch,
  runPrettierMigration,
  usedOrganizeImports,
  enableSortImports,
  installOxcPackages,
  formatGeneratedConfigs,
  stageMigrationFiles,
  stagedStat,
  commitMigration,
  rollbackMigration,
  COMMIT_MESSAGE_OXFMT,
  detectPackageManager
} from './migrate.js';
import { collectFacts, evaluate, renderReport } from './analyze.js';
import { ui, c, setQuiet, plural, hostOf, webUrlOf } from './output.js';

const SUPPORTED_SCHEMA_VERSION = 1;
const DEFAULT_API = 'https://hookify.to/api/v1';
const USAGE =
  'Usage: hookify sync [--quiet|--verbose] | hookify analyze | hookify migrate oxfmt | hookify --version';

const cliVersion = () =>
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;


const checkLabel = (check) => check.label ?? check.id;

function readToken() {
  return process.env.HOOKIFY_TOKEN ?? null;
}

function handleRejectedToken(reason, { gitDir, apiBase, webUrl }) {
  if (reason === 'project_deleted') {
    ui.fail('This project no longer exists.', 'It was deleted in the Hookify dashboard.');
    const removed = clearManagedHooks(gitDir, HOOK_TYPES);
    clearCache(gitDir);
    if (removed.length > 0) {
      ui.info(`Removed the Hookify-managed hooks: ${removed.join(', ')}`);
    }
    return;
  }

  if (reason === 'token_revoked') {
    ui.fail('This project token was replaced.', [
      'Your installed hooks keep working, but they will not update until you use the new token.',
      `Copy it from the project page, or regenerate it again: ${webUrl}`,
    ]);
    return;
  }

  ui.fail('This token is not recognized.', [
    `Server used: ${hostOf(apiBase)}`,
    'Check HOOKIFY_TOKEN and HOOKIFY_API. A development token does not work against hookify.to.',
  ]);
}

async function sync() {
  setQuiet(process.argv.includes('--quiet') || process.argv.includes('-q'));
  const verbose = process.argv.includes('--verbose') || process.argv.includes('-v');

  const gitDir = resolveGitDir();
  const root = repoRoot();

  if (!gitDir || !root) {
    ui.fail('Not a git repository.', 'Run this command inside your project.');
    process.exitCode = 1;
    return;
  }

  const nested = detectMonorepo(root);
  if (nested.length > 0) {
    ui.fail(
      `Monorepo detected (${plural(nested.length, 'nested manifest')}), not supported yet.`,
      'v1.0 assumes a single root composer.json/package.json. See roadmap.',
    );
    process.exitCode = 1;
    return;
  }

  const apiBase = process.env.HOOKIFY_API ?? DEFAULT_API;
  const webUrl = webUrlOf(apiBase);

  const token = readToken();
  if (!token) {
    ui.fail('HOOKIFY_TOKEN is not set.', `Copy it from your project page: ${webUrl}`);
    process.exitCode = 1;
    return;
  }

  const { manifest, source, error } = await resolveManifest(gitDir, () =>
    fetchManifest(apiBase, token),
  );

  if (error instanceof UnauthorizedError) {
    handleRejectedToken(error.reason, { gitDir, apiBase, webUrl });
    process.exitCode = 1;
    return;
  }

  if (source === 'none') {
    ui.warn('First-time setup requires internet. Skipping checks.', error && `Reason: ${error.message}`);
    return;
  }

  if (manifest.schema_version !== SUPPORTED_SCHEMA_VERSION) {
    ui.fail(
      `Config schema v${manifest.schema_version} is not supported by this CLI (expects v${SUPPORTED_SCHEMA_VERSION}).`,
      'Update with: npx hookify-cli@latest sync',
    );
    process.exitCode = 1;
    return;
  }

  ui.heading(`Hookify · ${manifest.project.name}`);

  if (source === 'cache' && error) {
    ui.warn('Offline, using the last cached config.', `Reason: ${error.message}`);
  } else {
    ui.ok(`Config fetched from ${hostOf(apiBase)}`);
  }

  const installed = [];
  const packageManager = detectPackageManager(root);

  for (const hookName of HOOK_TYPES) {
    const checks = manifest.hooks[hookName] ?? [];

    if (checks.length > 0) {
      let result;

      try {
        result = installHook(gitDir, hookName, manifest.project.name, checks, { packageManager });
      } catch (err) {
        ui.fail(`Could not install the ${hookName} hook.`, err.message);
        process.exitCode = 1;
        return;
      }

      if (result.action === 'backup-and-replace') {
        ui.warn(`An existing ${hookName} hook was backed up.`, result.backupPath);
      }

      ui.ok(`${hookName} hook installed ${c.dim(`(${plural(checks.length, 'check')})`)}`);
      for (const check of checks) {
        ui.item(verbose ? `${checkLabel(check)} ${c.dim(check.run)}` : checkLabel(check));
      }
      installed.push(hookName);
    } else if (removeManagedHook(gitDir, hookName)) {
      ui.info(`${hookName} hook removed (no checks enabled)`);
    }
  }

  if (installed.length === 0) {
    ui.warn(
      'No checks are enabled for this project.',
      `Open the project Settings (${webUrl}), enable checks, then run sync again.`,
    );
    return;
  }

  ui.done(`${plural(installed.length, 'hook')} active.`);
}

async function askYesNo(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${c.cyan('?')} ${question} ${c.dim('(y/N)')} `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

async function runAnalyze() {
  const root = repoRoot();
  if (!root) {
    ui.fail('Not a git repository.', 'Run this command inside your project.');
    process.exitCode = 1;
    return;
  }

  const gitDir = resolveGitDir();
  const facts = collectFacts(root, { gitDir });
  const findings = evaluate(facts);
  const width = Math.min(process.stdout.columns || 80, 100);

  ui.heading('Hookify · analyze');
  console.log('');
  async function runAnalyze() {
    const root = repoRoot();
    if (!root) {
      ui.fail('Not a git repository.', 'Run this command inside your project.');
      process.exitCode = 1;
      return;
    }

    const gitDir = resolveGitDir();
    const facts = collectFacts(root, { gitDir });
    const findings = evaluate(facts);
    const width = Math.min(process.stdout.columns || 80, 100);

    ui.heading('Hookify · analyze');
    console.log('');
    for (const line of renderReport(facts, findings, { width })) {
      console.log(line);
    }
  }
  for (const line of renderReport(facts, findings, { width })) {
    console.log(line);
  }
}

async function migrateOxfmt() {
  const root = repoRoot();

  if (!root) {
    ui.fail('Not a git repository.', 'Run this command inside your project.');
    process.exitCode = 1;
    return;
  }

  if (!isWorkingTreeClean(root)) {
    ui.fail('Working tree has uncommitted changes.', 'Commit or stash them before migrating.');
    process.exitCode = 1;
    return;
  }

  if (currentBranchExists(root, MIGRATION_BRANCH)) {
    ui.fail(
      `Branch ${MIGRATION_BRANCH} already exists.`,
      'Delete it or finish that migration first.',
    );
    process.exitCode = 1;
    return;
  }

  if (!existsSync(join(root, 'package.json'))) {
    ui.fail('No package.json found.', 'oxfmt needs somewhere to be installed.');
    process.exitCode = 1;
    return;
  }

  const originalRef = currentRef(root);

  const rollback = () => {
    try {
      rollbackMigration(root, originalRef);
      ui.info(`Rolled back: back on ${originalRef}, ${MIGRATION_BRANCH} removed.`);
      if (!isWorkingTreeClean(root)) {
        ui.warn('Other changes in the working tree were left untouched.', 'See `git status`.');
      }
    } catch (error) {
      ui.fail('Automatic rollback failed.', error.message);
      ui.warn('Clean up by hand:');
      ui.cmd(`git reset --hard && git checkout ${originalRef} && git branch -D ${MIGRATION_BRANCH}`);
    }
  };

  ui.heading('Hookify · migrate Prettier to oxfmt');

  createMigrationBranch(root);
  ui.ok(`Created branch ${MIGRATION_BRANCH}`);

  ui.working('Running oxfmt --migrate prettier');
  try {
    const { stdout, stderr } = runPrettierMigration(root);
    ui.ok('Converted the Prettier config with oxfmt --migrate prettier');

    // The generated configs are formatted further below, so drop that hint.
    const report = stdout
      .split('\n')
      .filter((line) => line.trim() && !/may not be formatted yet/i.test(line));
    if (report.length > 0) ui.detail(report);

    // oxfmt reports what it could not migrate on stderr. Printed after the
    // report so the warning doesn't run into it visually.
    const notes = stderr
      .split('\n')
      .map((line) => line.trim().replace(/^-\s*/, ''))
      .filter((line) => line && !/^please review:?$/i.test(line));
    if (notes.length > 0) ui.warn('oxfmt could not migrate everything:', notes);
  } catch (error) {
    ui.fail('Prettier migration failed.', error.message);
    rollback();
    process.exitCode = 1;
    return;
  }

  if (usedOrganizeImports(root)) {
    const result = enableSortImports(root);
    if (result === 'enabled') {
      ui.ok('Enabled oxfmt "sortImports"', 'prettier-plugin-organize-imports was in use.');
    } else if (result !== 'already-set') {
      ui.warn(
        `Could not enable "sortImports" automatically (${result} .oxfmtrc.json).`,
        'Add `"sortImports": true` yourself.',
      );
    }
  }

  ui.working('Installing oxfmt');
  try {
    const { installed, manager } = installOxcPackages(root, undefined, ['oxfmt']);
    if (installed.length > 0) {
      ui.ok(`Installed ${installed.join(' + ')} as devDependencies ${c.dim(`(${manager})`)}`);
    } else {
      ui.info('oxfmt is already installed');
    }
  } catch (error) {
    ui.fail('Installing oxfmt failed.', error.message);
    rollback();
    process.exitCode = 1;
    return;
  }

  try {
    formatGeneratedConfigs(root);
  } catch (error) {
    ui.warn(
      'Could not format the generated config files.',
      `${error.message}. Run \`npx oxfmt\` on them.`,
    );
  }

  let stat;
  try {
    stageMigrationFiles(root);
    stat = stagedStat(root).trimEnd();
  } catch (error) {
    ui.fail('Could not stage the migration changes.', error.message);
    rollback();
    process.exitCode = 1;
    return;
  }

  if (!stat) {
    ui.info('The migration tools changed nothing, so there is nothing to commit.');
    rollback();
    return;
  }

  ui.section('Staged changes');
  ui.block(stat);
  console.log('');

  const confirmed = await askYesNo(`Commit these changes to ${MIGRATION_BRANCH}?`);
  if (!confirmed) {
    ui.info('Not committed.');
    rollback();
    return;
  }

  try {
    commitMigration(root, undefined, COMMIT_MESSAGE_OXFMT);
  } catch {
    ui.fail('The commit was rejected (see the output above).', [
      `The changes are still staged on ${MIGRATION_BRANCH}.`,
      'Fix the cause and run `git commit`, or `git commit --no-verify` if a hook blocked it.',
    ]);
    process.exitCode = 1;
    return;
  }

  ui.ok(`Committed to ${MIGRATION_BRANCH}`);

  ui.section('Before you merge');
  ui.step(1, 'Format the codebase with `npx oxfmt` and commit that separately.');
  ui.step(2, "Switch this project's checks to oxfmt in the Hookify dashboard, then run `npx hookify-cli sync`.");
  ui.step(3, 'Prettier is still installed. Remove it once you are happy with the result.');

  ui.section('Then publish the branch');
  ui.cmd(`git push -u origin ${MIGRATION_BRANCH}`);
}


const command = process.argv[2];
const subcommand = process.argv[3];

if (command === 'sync') {
  await sync();
} else if (command === 'analyze') {
  await runAnalyze();
} else if (command === 'migrate' && subcommand === 'oxfmt') {
  await migrateOxfmt();
} else if (command === 'migrate') {
  ui.fail('Unknown migration.', 'Usage: hookify migrate oxfmt');
  process.exitCode = 1;
} else if (command === '--version' || command === '-V') {
  console.log(cliVersion());
} else if (command === undefined || command === '--help' || command === '-h') {
  console.log(USAGE);
} else {
  ui.fail(`Unknown command: ${command}`, USAGE);
  process.exitCode = 1;
}