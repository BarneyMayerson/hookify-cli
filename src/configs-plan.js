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

// The file names the CLI is willing to write, per tool, always in the repository root. Only
// formats that tools read as data are listed: a config that is executed as code (*.js, *.ts,
// *.php and similar) must never be added. The first name of a tool is its default. Never trust
// a server-provided path alone; keep in step with App\Support\ConfigCatalog on the server.
export const ALLOWED_PATHS = Object.freeze({
  pint: Object.freeze(['pint.json']),
  phpstan: Object.freeze(['phpstan.neon', 'phpstan.neon.dist', 'phpstan.dist.neon']),
  oxlint: Object.freeze(['.oxlintrc.json', '.oxlintrc.jsonc']),
  gitleaks: Object.freeze(['.gitleaks.toml']),
  prettier: Object.freeze([
    '.prettierrc.json',
    '.prettierrc',
    '.prettierrc.yaml',
    '.prettierrc.yml',
    '.prettierrc.json5',
    '.prettierrc.toml',
  ]),
  commitlint: Object.freeze([
    '.commitlintrc.json',
    '.commitlintrc',
    '.commitlintrc.yaml',
    '.commitlintrc.yml',
  ]),
});

/**
 * The names allowed for a tool, or null when this CLI does not know the tool.
 * @param {string} tool
 * @returns {readonly string[] | null}
 */
export function allowedPaths(tool) {
  return Object.hasOwn(ALLOWED_PATHS, tool) ? ALLOWED_PATHS[tool] : null;
}

/**
 * The other names the same tool would read its config from.
 * @param {string} tool
 * @param {string} path
 * @returns {string[]}
 */
export function siblingPaths(tool, path) {
  return (allowedPaths(tool) ?? []).filter((candidate) => candidate !== path);
}

/**
 * LF line endings and exactly one trailing newline. Must stay identical to
 * ConfigCatalog::normalize() on the server: both sides hash this form, so a file that differs
 * only in line endings or in the number of trailing newlines counts as the same content.
 * A loop instead of a regex, so a huge file of newlines cannot make it quadratic.
 *
 * @param {string} content
 * @returns {string}
 */
export function normalizeContent(content) {
  const text = content.replaceAll('\r\n', '\n');

  let end = text.length;
  while (end > 0 && text[end - 1] === '\n') {
    end -= 1;
  }

  return `${text.slice(0, end)}\n`;
}

// Must stay identical to ConfigCatalog::hash() on the server.
export function hashContent(content) {
  return createHash('sha256').update(normalizeContent(content)).digest('hex');
}

/**
 * Throws unless the path is one of the names allowed for the tool. Server-provided values are
 * quoted with JSON.stringify so control characters cannot reach the terminal.
 *
 * @param {RemoteConfig} remote
 */
export function assertSafeTarget(remote) {
  const allowed = allowedPaths(remote.tool);

  if (allowed === null || !allowed.includes(remote.path)) {
    throw new Error(
      `Refusing to write ${JSON.stringify(remote.path)} for tool ${JSON.stringify(remote.tool)}.`,
    );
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
