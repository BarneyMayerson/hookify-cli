import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import { detectPackageManager, PRETTIER_CONFIG_FILES } from './migrate.js';

const ESLINT_CONFIG_CANDIDATES = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yml',
  '.eslintrc.yaml',
];

const CI_PATHS = [
  '.github/workflows',
  '.gitlab-ci.yml',
  '.circleci/config.yml',
  'azure-pipelines.yml',
];

const EDITOR_PATHS = [
  '.vscode/settings.json',
  '.idea',
  '.editorconfig',
];

/**
 * Analyzes the repository's current setup regarding code quality tools,
 * detecting installed packages, configuration files, and active references
 * in scripts, CI pipelines, hooks, and editor settings.
 */
export function analyze(root, exec = execFileSync) {
  const pkg = readPackageJson(root);
  const manager = detectPackageManager(root);

  const eslint = analyzeTool(root, {
    name: 'eslint',
    configCandidates: ESLINT_CONFIG_CANDIDATES,
    packageNames: ['eslint'],
  }, exec);

  const prettier = analyzeTool(root, {
    name: 'prettier',
    configCandidates: PRETTIER_CONFIG_FILES,
    packageNames: ['prettier'],
  }, exec);

  const oxc = {
    oxlint: hasPackage(pkg, 'oxlint')
      || existsSync(join(root, '.oxlintrc.json'))
      || existsSync(join(root, '.oxlintrc.jsonc')),
    oxfmt: hasPackage(pkg, 'oxfmt')
      || existsSync(join(root, '.oxfmtrc.json'))
      || existsSync(join(root, '.oxfmtrc.jsonc')),
    vitePlus: hasPackage(pkg, 'vite-plus'),
  };

  return {
    packageManager: manager,
    eslint,
    prettier,
    oxc,
  };
}

function analyzeTool(root, { name, configCandidates, packageNames }, exec) {
  const configs = configCandidates.filter((f) => existsSync(join(root, f)));
  const declared = packageNames.some((p) => hasPackage(readPackageJson(root), p));
  const packageJsonConfig = name === 'prettier' && !!readPackageJson(root).prettier;

  const references = findReferences(root, name, exec);
  const lastChanged = configs.length > 0
    ? gitLastChanged(root, configs[0], exec)
    : null;

  return {
    configs,
    packageJsonConfig,
    declared,
    references,
    lastChanged,
    probablyUnused: configs.length > 0 && !references.any && isStale(lastChanged),
  };
}

function mentionsTool(content, tool) {
  if (!content) return false;

  // Match as a separate word, command invocation, or quoted string rather than a substring.
  // This avoids false positives like "prettierrc" inside a glob pattern in .editorconfig.
  const patterns = [
    new RegExp(`\\b${tool}\\b`, 'i'),
    new RegExp(`npx\\s+${tool}\\b`, 'i'),
    new RegExp(`["']${tool}["']`, 'i'),
    new RegExp(`\\b${tool}\\s+--`, 'i'), // e.g., prettier --write
  ];

  return patterns.some((re) => re.test(content));
}

function findReferences(root, tool, exec) {
  const details = [];
  let scripts = false;
  let ci = false;
  let hooks = false;
  let editor = false;

  const pkg = readPackageJson(root);
  if (pkg.scripts) {
    for (const [script, cmd] of Object.entries(pkg.scripts)) {
      if (typeof cmd === 'string' && mentionsTool(cmd, tool)) {
        scripts = true;
        details.push(`package.json script "${script}"`);
      }
    }
  }

  for (const ciPath of CI_PATHS) {
    const full = join(root, ciPath);
    if (!existsSync(full)) continue;

    if (statSync(full).isDirectory()) {
      for (const file of readdirSync(full)) {
        if (file.endsWith('.yml') || file.endsWith('.yaml')) {
          const content = safeRead(join(full, file));
          if (mentionsTool(content, tool)) {
            ci = true;
            details.push(`${ciPath}/${file}`);
          }
        }
      }
    } else if (mentionsTool(safeRead(full), tool)) {
      ci = true;
      details.push(ciPath);
    }
  }

  // Check .husky hooks
  const huskyDir = join(root, '.husky');
  if (existsSync(huskyDir) && statSync(huskyDir).isDirectory()) {
    for (const file of readdirSync(huskyDir)) {
      const content = safeRead(join(huskyDir, file));
      if (mentionsTool(content, tool)) {
        hooks = true;
        details.push(`.husky/${file}`);
      }
    }
  }

  // Check editor settings
  for (const editorPath of EDITOR_PATHS) {
    const full = join(root, editorPath);
    if (!existsSync(full)) continue;

    // .editorconfig almost never "uses" a tool, it only configures style. Skip it entirely.
    if (editorPath === '.editorconfig') continue;

    if (mentionsTool(safeRead(full), tool)) {
      editor = true;
      details.push(editorPath);
    }
  }

  return {
    scripts,
    ci,
    hooks,
    editor,
    any: scripts || ci || hooks || editor,
    details,
  };
}

function gitLastChanged(root, file, exec) {
  try {
    const out = exec('git', ['log', '-1', '--format=%cI', '--', file], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim() || null;
  } catch {
    return null;
  }
}

function isStale(isoDate, months = 6) {
  if (!isoDate) return false;
  const then = new Date(isoDate);
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - months);
  return then < cutoff;
}

function hasPackage(pkg, name) {
  return !!(pkg.dependencies?.[name] || pkg.devDependencies?.[name]);
}

function safeRead(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function readPackageJson(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}