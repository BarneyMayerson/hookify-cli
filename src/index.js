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
  runEslintMigration,
  runPrettierMigration,
  usedOrganizeImports,
  enableSortImports,
  installOxcPackages,
  formatGeneratedConfigs,
  stageMigrationFiles,
  stagedStat,
  commitMigration,
  rollbackMigration,
  COMMIT_MESSAGE,
  COMMIT_MESSAGE_OXFMT,
} from './migrate.js';
import { collectFacts, evaluate, renderReport } from './analyze.js';

const SUPPORTED_SCHEMA_VERSION = 1;
const DEFAULT_API = 'https://hookify.dev/api/v1';

const log = (msg) => console.log(`[Hookify] ${msg}`);

function readToken() {
  return process.env.HOOKIFY_TOKEN ?? null;
}

async function sync() {
  const gitDir = resolveGitDir();
  const root = repoRoot();

  if (!gitDir || !root) {
    log('Not a git repository. Run this inside your project.');
    process.exitCode = 1;
    return;
  }

  const nested = detectMonorepo(root);
  if (nested.length > 0) {
    log(`Monorepo detected (${nested.length} nested manifests) — not supported yet.`);
    log('v1.0 assumes a single root composer.json/package.json. See roadmap.');
    process.exitCode = 1;
    return;
  }

  const token = readToken();
  if (!token) {
    log('Missing HOOKIFY_TOKEN. Get it from your project page.');
    process.exitCode = 1;
    return;
  }

  const apiBase = process.env.HOOKIFY_API ?? DEFAULT_API;
  const { manifest, source, error } = await resolveManifest(gitDir, () =>
    fetchManifest(apiBase, token),
  );

  if (error instanceof UnauthorizedError) {
    log('This project token is no longer valid — it may have been revoked or the project deleted.');
    const removed = clearManagedHooks(gitDir, HOOK_TYPES);
    clearCache(gitDir);
    if (removed.length > 0) {
      log(`Removed the Hookify-managed hook(s): ${removed.join(', ')}.`);
    }
    log('Get a fresh HOOKIFY_TOKEN from the project page if it still exists.');
    process.exitCode = 1;
    return;
  }

  if (source === 'none') {
    log('First-time setup requires internet. Skipping checks.');
    if (error) log(`Reason: ${error.message}`);
    return;
  }

  if (source === 'cache' && error) {
    log(`Offline — using last cached config. Reason: ${error.message}`);
  }

  if (manifest.schema_version !== SUPPORTED_SCHEMA_VERSION) {
    log(
      `Manifest schema v${manifest.schema_version} is not supported by this CLI ` +
        `(expects v${SUPPORTED_SCHEMA_VERSION}). Please update.`,
    );
    process.exitCode = 1;
    return;
  }

  let installedAny = false;

  for (const hookName of HOOK_TYPES) {
    const checks = manifest.hooks[hookName] ?? [];

    if (checks.length > 0) {
      installedAny = true;
      const { action, backupPath } = installHook(gitDir, hookName, manifest.project.name, checks);

      if (action === 'backup-and-replace') {
        log(`An existing ${hookName} hook was backed up to ${backupPath}`);
      }

      log(`${hookName} hook installed (${checks.length} checks).`);
    } else if (removeManagedHook(gitDir, hookName)) {
      log(`${hookName} hook removed (0 checks enabled).`);
    }
  }

  if (!installedAny) {
    log('No checks enabled for this project.');
  }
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

/**
 * @deprecated Use `hookify migrate oxfmt` instead.
 */
async function migrate() {
  log('Warning: `hookify migrate` is deprecated.');
  log('Use `hookify migrate oxfmt` for the formatter.');
  log('For the linter, run `npx @oxlint/migrate` manually and review the result.');
  log('');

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

  if (!existsSync(join(root, 'eslint.config.js'))) {
    log('No eslint.config.js found — only the flat config format is supported for now.');
    process.exitCode = 1;
    return;
  }

  if (!existsSync(join(root, 'package.json'))) {
    log('No package.json found — oxlint and oxfmt need somewhere to be installed.');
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

  log('Running @oxlint/migrate...');
  try {
    log(runEslintMigration(root).trim());
  } catch (error) {
    log(`ESLint migration failed: ${error.message}`);
    rollback();
    process.exitCode = 1;
    return;
  }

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
    const { installed, manager } = installOxcPackages(root);
    if (installed.length > 0) {
      log(`Installed ${installed.join(' + ')} as devDependencies (${manager}).`);
    } else {
      log('oxlint and oxfmt are already installed.');
    }
  } catch (error) {
    log(`Installing oxlint/oxfmt failed: ${error.message}`);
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
    commitMigration(root, undefined, COMMIT_MESSAGE);
  } catch {
    log(`The commit was rejected (see the output above). The changes are still staged on ${MIGRATION_BRANCH}.`);
    log('Fix the cause and run `git commit`, or `git commit --no-verify` if a hook is what blocked it.');
    process.exitCode = 1;
    return;
  }

  log('Committed. Before you merge:');
  log('  1. Format the codebase with `npx oxfmt` and commit that separately — your formatting may');
  log('     shift slightly (imports can be reordered if sortImports is on).');
  log('  2. Switch this project\'s checks to oxlint/oxfmt in the Hookify dashboard, then `hookify sync`.');
  log('  3. ESLint and Prettier are left installed — remove them once you are happy with the result.');
  log('Then publish the branch:');
  log(`  git push -u origin ${MIGRATION_BRANCH}`);
  log('(Hookify will be able to open the PR for you automatically in a future version.)');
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

if (command === 'sync') {
  await sync();
} else if (command === 'analyze') {
  await runAnalyze();
} else if (command === 'migrate') {
  if (subcommand === 'oxfmt') {
    await migrateOxfmt();
  } else if (!subcommand) {
    await migrate();
  } else {
    log(`Unknown migrate target: ${subcommand}`);
    log('Usage: hookify migrate oxfmt');
    process.exitCode = 1;
  }
} else {
  console.log('Usage: hookify sync | hookify analyze | hookify migrate oxfmt');
  process.exitCode = command ? 1 : 0;
}