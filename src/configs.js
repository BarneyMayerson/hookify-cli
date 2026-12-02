import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { allowedPaths, assertSafeTarget, planConfig } from './configs-plan.js';
import { findShadows } from './configs-shadows.js';

/**
 * @typedef {import('./configs-plan.js').RemoteConfig} RemoteConfig
 * @typedef {import('./configs-plan.js').ConfigPlan} ConfigPlan
 *
 * @typedef {object} ApplyOptions
 * @property {string} root Repository root.
 * @property {string} backupDir Timestamped directory outside the working tree, e.g. <git-dir>/hookify/backups/<timestamp>.
 * @property {boolean} force Overwrite conflicting files (a backup is always made first).
 * @property {boolean} check Report only, never write.
 * @property {Record<string, string | undefined>} [env] Environment to look at; defaults to process.env.
 *
 * @typedef {object} ApplyReport
 * @property {string} tool
 * @property {string} path
 * @property {number} revision
 * @property {ConfigPlan['kind'] | 'unsupported'} kind `unsupported`: this CLI does not know the tool.
 * @property {boolean} written
 * @property {string[]} shadows Other config sources of the same tool that may take precedence.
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
 *   --check       -> non-zero if any report.kind !== 'up-to-date' or any report has shadows
 *   without force -> non-zero if any report.kind is 'conflict' or 'unsupported', or has shadows
 *
 * A tool this CLI does not know is skipped, so a newer server never breaks an older CLI. A known
 * tool with a path outside the allowlist is refused, and then nothing is written at all.
 *
 * @param {RemoteConfig[]} configs
 * @param {ApplyOptions} options
 * @returns {Promise<ApplyReport[]>}
 */
export async function applyConfigs(configs, options) {
  const env = options.env ?? process.env;

  // Validate every target first so a bad entry never leaves a half-updated repository.
  for (const remote of configs) {
    if (allowedPaths(remote.tool) !== null) {
      assertSafeTarget(remote);
    }
  }

  const reports = [];

  for (const remote of configs) {
    const base = { tool: remote.tool, path: remote.path, revision: remote.revision };

    if (allowedPaths(remote.tool) === null) {
      reports.push({ ...base, kind: 'unsupported', written: false, shadows: [] });
      continue;
    }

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

    const shadows = await findShadows(remote.tool, remote.path, { root: options.root, env });

    reports.push({ ...base, kind, written, shadows });
  }

  return reports;
}
