#!/usr/bin/env node
import { existsSync } from 'node:fs';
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
} from './migrate.js';
import { collectFacts, evaluate, renderReport } from './analyze.js';
import { ui, c, setQuiet, plural, hostOf, webUrlOf } from './output.js';

const SUPPORTED_SCHEMA_VERSION = 1;
const DEFAULT_API = 'https://hookify.to/api/v1';

const log = (msg) => console.log(`[Hookify] ${msg}`);

const checkLabel = (check) => check.label ?? check.id;

function readToken() {
  return process.env.HOOKIFY_TOKEN ?? null;
}

async function sync() {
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
    ui.fail(
      'This project token is no longer valid.',
      'It may have been revoked, or the project was deleted.',
    );
    const removed = clearManagedHooks(gitDir, HOOK_TYPES);
    clearCache(gitDir);
    if (removed.length > 0) {
      ui.info(`Removed the Hookify-managed hooks: ${removed.join(', ')}`);
    }
    ui.warn(`If the project still exists, get a fresh HOOKIFY_TOKEN: ${webUrl}`);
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

  for (const hookName of HOOK_TYPES) {
    const checks = manifest.hooks[hookName] ?? [];

    if (checks.length > 0) {
      let result;

      try {
        result = installHook(gitDir, hookName, manifest.project.name, checks);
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
  const answer = await rl.question(question);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

async function runAnalyze() {
  const root = repoRoot();
  if (!root) {
    log('Not a git repository. Run this inside your project.');
    process.exitCode = 1;
    return;
  }

  const gitDir = resolveGitDir();
  const facts = collectFacts(root, { gitDir });
  const findings = evaluate(facts);
  const lines = renderReport(facts, findings);

  for (const line of lines) {
    log(line);
  }
}

async function migrateOxfmt() {
  const root = repoRoot();

  if (!root) {
    log('Not a git repository. Run this inside your project.');
    process.exitCode = 1;
    return;
  }

  if (!isWorkingTreeClean(root)) {
    log('Working tree has uncommitted changes. Commit or stash them before migrating.');
    process.exitCode = 1;
    return;
  }

  if (currentBranchExists(root, MIGRATION_BRANCH)) {
    log(`Branch ${MIGRATION_BRANCH} already exists. Delete it or finish that migration first.`);
    process.exitCode = 1;
    return;
  }

  if (!existsSync(join(root, 'package.json'))) {
    log('No package.json found — oxfmt needs somewhere to be installed.');
    process.exitCode = 1;
    return;
  }

  const originalRef = currentRef(root);

  const rollback = () => {
    try {
      rollbackMigration(root, originalRef);
      log(`Rolled back: back on ${originalRef}, ${MIGRATION_BRANCH} removed.`);
      if (!isWorkingTreeClean(root)) {
        log('Note: some other changes in the working tree were left untouched (see `git status`).');
      }
    } catch (error) {
      log(`Automatic rollback failed: ${error.message}`);
      log(`Clean up by hand: git reset --hard && git checkout ${originalRef} && git branch -D ${MIGRATION_BRANCH}`);
    }
  };

  log(`Creating branch ${MIGRATION_BRANCH}...`);
  createMigrationBranch(root);

  log('Running oxfmt --migrate prettier...');
  try {
    log(runPrettierMigration(root).trim());
  } catch (error) {
    log(`Prettier migration failed: ${error.message}`);
    rollback();
    process.exitCode = 1;
    return;
  }

  if (usedOrganizeImports(root)) {
    const result = enableSortImports(root);
    if (result === 'enabled') {
      log('prettier-plugin-organize-imports was in use — enabled oxfmt "sortImports" to keep imports sorted.');
    } else if (result !== 'already-set') {
      log(`Could not enable "sortImports" automatically (${result} .oxfmtrc.json) — add \`"sortImports": true\` yourself.`);
    }
  }

  try {
    const { installed, manager } = installOxcPackages(root, undefined, ['oxfmt']);
    if (installed.length > 0) {
      log(`Installed ${installed.join(' + ')} as devDependencies (${manager}).`);
    } else {
      log('oxfmt is already installed.');
    }
  } catch (error) {
    log(`Installing oxfmt failed: ${error.message}`);
    rollback();
    process.exitCode = 1;
    return;
  }

  try {
    formatGeneratedConfigs(root);
  } catch (error) {
    log(`Could not format the generated config files (${error.message}) — run \`npx oxfmt\` on them.`);
  }

  let stat;
  try {
    stageMigrationFiles(root);
    stat = stagedStat(root).trim();
  } catch (error) {
    log(`Could not stage the migration changes: ${error.message}`);
    rollback();
    process.exitCode = 1;
    return;
  }

  if (!stat) {
    log('The migration tools changed nothing — nothing to commit.');
    rollback();
    return;
  }

  log('--- Changes (staged) ---');
  log(stat);

  const confirmed = await askYesNo(`Commit these changes to ${MIGRATION_BRANCH}? (y/N) `);
  if (!confirmed) {
    log('Not committed.');
    rollback();
    return;
  }

  try {
    commitMigration(root, undefined, COMMIT_MESSAGE_OXFMT);
  } catch {
    log(`The commit was rejected (see the output above). The changes are still staged on ${MIGRATION_BRANCH}.`);
    log('Fix the cause and run `git commit`, or `git commit --no-verify` if a hook is what blocked it.');
    process.exitCode = 1;
    return;
  }

  log('Committed. Before you merge:');
  log('  1. Format the codebase with `npx oxfmt` and commit that separately.');
  log('  2. Switch this project\'s checks to oxfmt in the Hookify dashboard, then `hookify sync`.');
  log('  3. Prettier is left installed — remove it once you are happy with the result.');
  log('Then publish the branch:');
  log(`  git push -u origin ${MIGRATION_BRANCH}`);
}

const command = process.argv[2];
const subcommand = process.argv[3];

setQuiet(process.argv.includes('--quiet') || process.argv.includes('-q'));
const verbose = process.argv.includes('--verbose') || process.argv.includes('-v');

if (command === 'sync') {
  await sync();
} else if (command === 'analyze') {
  await runAnalyze();
} else if (command === 'migrate' && subcommand === 'oxfmt') {
  await migrateOxfmt();
} else if (command === 'migrate') {
  log('Usage: hookify migrate oxfmt');
  process.exitCode = 1;
} else {
  console.log('Usage: hookify sync [--quiet|--verbose] | hookify analyze | hookify migrate oxfmt');
  process.exitCode = command ? 1 : 0;
}