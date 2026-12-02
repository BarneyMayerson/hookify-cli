import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { siblingPaths } from './configs-plan.js';

async function exists(path) {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function hasPackageJsonKey(root, key) {
  try {
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

    return manifest !== null && typeof manifest === 'object' && Object.hasOwn(manifest, key);
  } catch {
    return false;
  }
}

// Places a tool reads its config from besides the file names in the catalog. Each detector
// returns a description of what it found, or null. They only read; nothing is ever changed.
const EXTRA_SOURCES = {
  // A "prettier" key in package.json takes precedence over every .prettierrc* file.
  prettier: [
    async ({ root }) =>
      (await hasPackageJsonKey(root, 'prettier')) ? 'package.json ("prettier" key)' : null,
  ],
  // These variables take precedence over a .gitleaks.toml in the repository.
  gitleaks: [
    async ({ env }) => {
      const name = ['GITLEAKS_CONFIG', 'GITLEAKS_CONFIG_TOML'].find((key) => env[key]);

      return name ? `environment variable ${name}` : null;
    },
  ],
};

/**
 * Finds other config sources of the same tool that could shadow, or conflict with, the file
 * Hookify manages: sibling file names in the repository root, and tool-specific extras.
 *
 * @param {string} tool A tool known to the CLI.
 * @param {string} path The file name Hookify manages for it.
 * @param {{ root: string, env?: Record<string, string | undefined> }} context
 * @returns {Promise<string[]>}
 */
export async function findShadows(tool, path, { root, env = process.env }) {
  const found = [];

  for (const sibling of siblingPaths(tool, path)) {
    if (await exists(join(root, sibling))) {
      found.push(sibling);
    }
  }

  for (const detect of Object.hasOwn(EXTRA_SOURCES, tool) ? EXTRA_SOURCES[tool] : []) {
    const hit = await detect({ root, env });

    if (hit !== null) {
      found.push(hit);
    }
  }

  return found;
}
