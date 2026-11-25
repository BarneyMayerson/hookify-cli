import { createHash } from 'node:crypto';

/**
 * @typedef {object} RemoteConfig
 * @property {string} tool
 * @property {string} path
 * @property {number} revision
 * @property {string} hash
 * @property {string[]} knownHashes Hashes of all earlier revisions (API field: known_hashes).
 * @property {string} content
 */

/**
 * - create:     local file does not exist yet
 * - up-to-date: local file already matches the current revision
 * - update:     local file is an unmodified older revision, safe to overwrite
 * - conflict:   local file matches no known revision (edited by hand or foreign)
 * @typedef {{ kind: 'create' | 'up-to-date' | 'update' | 'conflict' }} ConfigPlan
 */

// Paths the CLI is willing to write. Never trust the server-provided path alone.
const ALLOWED_PATHS = Object.freeze({
  pint: 'pint.json',
  phpstan: 'phpstan.neon',
  oxlint: '.oxlintrc.json',
  gitleaks: '.gitleaks.toml',
});

// Must stay identical to ConfigCatalog::hash() on the server.
export function hashContent(content) {
  return createHash('sha256').update(content.replaceAll('\r\n', '\n')).digest('hex');
}

/** @param {RemoteConfig} remote */
export function assertSafeTarget(remote) {
  if (!Object.hasOwn(ALLOWED_PATHS, remote.tool) || ALLOWED_PATHS[remote.tool] !== remote.path) {
    throw new Error(`Refusing to write unexpected path for tool "${remote.tool}".`);
  }
}

/**
 * Stateless three-way decision: no lock file, so it works for teammates and in CI.
 *
 * @param {RemoteConfig} remote
 * @param {string | null} local Current file content, or null when the file is missing.
 * @returns {ConfigPlan}
 */
export function planConfig(remote, local) {
  if (local === null) {
    return { kind: 'create' };
  }

  const localHash = hashContent(local);

  if (localHash === remote.hash) {
    return { kind: 'up-to-date' };
  }

  if (remote.knownHashes.includes(localHash)) {
    return { kind: 'update' };
  }

  return { kind: 'conflict' };
}