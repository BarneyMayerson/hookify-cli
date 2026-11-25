import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { assertSafeTarget, planConfig } from './configs-plan.js';

/**
 * @typedef {import('./configs-plan.js').RemoteConfig} RemoteConfig
 * @typedef {import('./configs-plan.js').ConfigPlan} ConfigPlan
 *
 * @typedef {object} ApplyOptions
 * @property {string} root Repository root.
 * @property {string} backupDir Timestamped directory outside the working tree, e.g. <git-dir>/hookify/backups/<timestamp>.
 * @property {boolean} force Overwrite conflicting files (a backup is always made first).
 * @property {boolean} check Report only, never write.
 *
 * @typedef {object} ApplyReport
 * @property {string} tool
 * @property {string} path
 * @property {number} revision
 * @property {ConfigPlan['kind']} kind
 * @property {boolean} written
 */

async function readIfExists(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function backup(backupDir, relativePath, content) {
  const target = join(backupDir, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, 'utf8');
}

/**
 * Exit code is decided by the caller:
 *   --check       -> non-zero if any report.kind !== 'up-to-date'
 *   without force -> non-zero if any report.kind === 'conflict'
 *
 * @param {RemoteConfig[]} configs
 * @param {ApplyOptions} options
 * @returns {Promise<ApplyReport[]>}
 */
export async function applyConfigs(configs, options) {
  // Validate every target first so a bad entry never leaves a half-updated repository.
  for (const remote of configs) {
    assertSafeTarget(remote);
  }

  const reports = [];

  for (const remote of configs) {
    const target = join(options.root, remote.path);
    const local = await readIfExists(target);
    const { kind } = planConfig(remote, local);

    const shouldWrite =
      kind === 'create' || kind === 'update' || (kind === 'conflict' && options.force);

    let written = false;

    if (shouldWrite && !options.check) {
      if (kind === 'conflict' && local !== null) {
        await backup(options.backupDir, remote.path, local);
      }

      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, remote.content, 'utf8');
      written = true;
    }

    reports.push({ tool: remote.tool, path: remote.path, revision: remote.revision, kind, written });
  }

  return reports;
}