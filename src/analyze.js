import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { detectPackageManager, PRETTIER_CONFIG_FILES, readPackageJson } from './migrate.js';
import { HOOKIFY_MARKER } from './hooks.js';
import { c } from './output.js';

/**
 * `hookify analyze` — read-only. It looks at what is in the repository and
 * says what it sees, with the evidence. No network, no writes, no installs.
 *
 * Three stages, kept apart so each can be tested on its own:
 *   collectFacts()  touches the disk / git
 *   evaluate()      pure: facts in, findings out
 *   renderReport()  pure: findings in, lines of text out
 */
const ESLINT_CONFIG_FILES = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yaml',
  '.eslintrc.yml',
];

const OXC_CONFIG_FILES = ['.oxlintrc.json', '.oxfmtrc.json', '.oxfmtrc.jsonc'];

const LINT_STAGED_FILES = [
  '.lintstagedrc',
  '.lintstagedrc.json',
  '.lintstagedrc.js',
  '.lintstagedrc.cjs',
  '.lintstagedrc.mjs',
  '.lintstagedrc.yaml',
  '.lintstagedrc.yml',
  'lint-staged.config.js',
  'lint-staged.config.cjs',
  'lint-staged.config.mjs',
];

const SINGLE_CI_FILES = [
  '.gitlab-ci.yml',
  'bitbucket-pipelines.yml',
  'azure-pipelines.yml',
  '.circleci/config.yml',
  'Jenkinsfile',
];

const EDITOR_FILES = ['.vscode/settings.json', '.vscode/extensions.json'];

const KNOWN_PRETTIER_PLUGINS = ['prettier-plugin-organize-imports', 'prettier-plugin-tailwindcss'];

const ESLINT_PACKAGE = /^(eslint|@eslint\/.+|typescript-eslint|@typescript-eslint\/.+|eslint-.+|@vue\/eslint-config-.+|vue-eslint-parser)$/;
const PRETTIER_PACKAGE = /^(prettier|prettier-plugin-.+|@prettier\/.+)$/;

const TOOL_PATTERN = {
  eslint: /\beslint\b/i,
  prettier: /\bprettier\b/i,
  oxlint: /\boxlint\b/i,
  oxfmt: /\boxfmt\b/i,
};

const DAY_MS = 24 * 60 * 60 * 1000;

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function listFiles(dir) {
  try {
    return readdirSync(dir).filter((name) => {
      try {
        return statSync(join(dir, name)).isFile();
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

/** Date of the last commit touching `file`, or null (no history / not tracked). */
function lastChanged(root, file, exec, now) {
  try {
    const iso = exec('git', ['log', '-1', '--format=%cI', '--', file], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!iso) return null;

    const ageDays = Math.max(0, Math.floor((now - new Date(iso)) / DAY_MS));
    return { date: iso.slice(0, 10), ageDays };
  } catch {
    return null;
  }
}

/**
 * Where do ESLint / Prettier actually get *run*? Only literal mentions are
 * visible: a script that reaches the tool indirectly, a global editor
 * setting, or another repository's CI will not show up here. Merely being
 * listed in devDependencies is deliberately not counted as usage.
 *
 * "strong" = something executes it. "weak" = only editor integration.
 */
function collectUsage(root, gitDir, pkg) {
  const usage = { eslint: [], prettier: [] };

  const scan = (text, where, strength) => {
    if (typeof text !== 'string') return;
    for (const tool of ['eslint', 'prettier']) {
      if (TOOL_PATTERN[tool].test(text)) usage[tool].push({ where, strength });
    }
  };

  for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
    scan(command, `package.json script "${name}"`, 'strong');
  }

  if (pkg['lint-staged'] !== undefined) {
    scan(JSON.stringify(pkg['lint-staged']), 'package.json "lint-staged"', 'strong');
  }
  for (const file of LINT_STAGED_FILES) {
    scan(readText(join(root, file)), file, 'strong');
  }

  const workflows = join(root, '.github', 'workflows');
  for (const name of listFiles(workflows)) {
    scan(readText(join(workflows, name)), `.github/workflows/${name}`, 'strong');
  }
  for (const file of SINGLE_CI_FILES) {
    scan(readText(join(root, file)), file, 'strong');
  }

  const husky = join(root, '.husky');
  for (const name of listFiles(husky)) {
    scan(readText(join(husky, name)), `.husky/${name}`, 'strong');
  }

  if (gitDir) {
    const hooksDir = join(gitDir, 'hooks');
    for (const name of listFiles(hooksDir)) {
      if (name.endsWith('.sample') || name.includes('.backup.')) continue;
      scan(readText(join(hooksDir, name)), `.git/hooks/${name}`, 'strong');
    }
  }

  for (const file of EDITOR_FILES) {
    scan(readText(join(root, file)), file, 'weak');
  }

  return usage;
}

function collectHooks(gitDir) {
  if (!gitDir) return [];

  const hooksDir = join(gitDir, 'hooks');
  return listFiles(hooksDir)
    .filter((name) => !name.endsWith('.sample') && !name.includes('.backup.'))
    .map((name) => {
      const text = readText(join(hooksDir, name)) ?? '';
      return {
        name,
        hookifyManaged: text.includes(HOOKIFY_MARKER),
        runs: Object.keys(TOOL_PATTERN).filter((tool) => TOOL_PATTERN[tool].test(text)),
      };
    })
    .filter((hook) => hook.runs.length > 0);
}

/** Which tool binaries exist in node_modules/.bin? null when nothing is installed yet. */
function collectBinaries(root) {
  const binDir = join(root, 'node_modules', '.bin');
  if (!existsSync(join(root, 'node_modules'))) return null;

  return Object.fromEntries(
    Object.keys(TOOL_PATTERN).map((tool) => [
      tool,
      existsSync(join(binDir, tool)) || existsSync(join(binDir, `${tool}.cmd`)),
    ]),
  );
}

export function collectFacts(root, { gitDir = null, exec = execFileSync, now = new Date() } = {}) {
  const pkg = readPackageJson(root);
  const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });

  const configEntry = (file) => ({ file, lastChanged: lastChanged(root, file, exec, now) });

  const eslintConfigs = ESLINT_CONFIG_FILES.filter((f) => existsSync(join(root, f))).map(configEntry);
  if (pkg.eslintConfig !== undefined) {
    eslintConfigs.push({ file: 'package.json (eslintConfig)', lastChanged: null });
  }

  const prettierConfigs = PRETTIER_CONFIG_FILES.filter((f) => existsSync(join(root, f))).map(configEntry);
  if (pkg.prettier !== undefined) {
    prettierConfigs.push({ file: 'package.json (prettier)', lastChanged: null });
  }

  const prettierConfigText = [
    ...prettierConfigs.map((c) => readText(join(root, c.file)) ?? ''),
    JSON.stringify(pkg.prettier ?? ''),
  ].join('\n');

  return {
    packageManager: detectPackageManager(root),
    hasNodeModules: existsSync(join(root, 'node_modules')),
    eslint: {
      configs: eslintConfigs,
      packages: declared.filter((name) => ESLINT_PACKAGE.test(name)),
    },
    prettier: {
      configs: prettierConfigs,
      packages: declared.filter((name) => PRETTIER_PACKAGE.test(name)),
      plugins: KNOWN_PRETTIER_PLUGINS.filter((name) => prettierConfigText.includes(name)),
      hasIgnoreFile: existsSync(join(root, '.prettierignore')),
    },
    oxc: {
      configs: OXC_CONFIG_FILES.filter((f) => existsSync(join(root, f))),
      packages: ['oxlint', 'oxfmt'].filter((name) => declared.includes(name)),
      vitePlus: declared.includes('vite-plus'),
    },
    usage: collectUsage(root, gitDir, pkg),
    hooks: collectHooks(gitDir),
    binaries: collectBinaries(root),
  };
}

// ---------------------------------------------------------------------------

export function usageVerdict(evidence) {
  if (evidence.some((e) => e.strength === 'strong')) return 'in-use';
  if (evidence.length > 0) return 'editor-only';
  return 'no-evidence';
}

function removalCommand(manager, packages) {
  const verb = { npm: 'uninstall', pnpm: 'remove', yarn: 'remove', bun: 'remove' }[manager] ?? 'uninstall';
  return `${manager} ${verb} ${packages.join(' ')}`;
}

function tidyList(items) {
  return items.join(', ');
}

function installHint(manager, packages) {
  const prefix =
    { npm: 'npm install -D', pnpm: 'pnpm add -D', yarn: 'yarn add -D', bun: 'bun add -d' }[manager] ??
    'npm install -D';
  return `${prefix} ${packages.join(' ')}`;
}

/** Pure: turns facts into per-tool findings and a list of suggestions. */
export function evaluate(facts) {
  const eslint = {
    found: facts.eslint.configs.length > 0 || facts.eslint.packages.length > 0,
    verdict: usageVerdict(facts.usage.eslint),
  };
  const prettier = {
    found: facts.prettier.configs.length > 0 || facts.prettier.packages.length > 0,
    verdict: usageVerdict(facts.usage.prettier),
  };

  const oxcPresent = facts.oxc.packages.length > 0 || facts.oxc.vitePlus || facts.oxc.configs.length > 0;
  const hasOxlint = facts.oxc.packages.includes('oxlint') || facts.oxc.vitePlus;
  const hasOxfmt = facts.oxc.packages.includes('oxfmt') || facts.oxc.vitePlus;

  const suggestions = [];
  const warn = (text) => suggestions.push({ level: 'warn', text });
  const info = (text) => suggestions.push({ level: 'info', text });

  if (eslint.found) {
    const configNames = tidyList(facts.eslint.configs.map((c) => c.file));
    const allLegacy = facts.eslint.configs.length > 0 && facts.eslint.configs.every((c) => !c.file.startsWith('eslint.config.'));
    const removal =
      facts.eslint.packages.length > 0
        ? ` and run \`${removalCommand(facts.packageManager, facts.eslint.packages)}\``
        : '';

    if (eslint.verdict === 'no-evidence') {
      warn(
        `ESLint is set up (${configNames || 'packages only'}) but nothing in this repository runs it — no package.json script, lint-staged, CI workflow, Husky or git hook mentions it. It is probably unused. If so, remove it instead of migrating it: delete the config${removal}.`,
      );
    } else if (eslint.verdict === 'editor-only') {
      info(
        'ESLint shows up only in editor settings, not in any script, CI or hook. Check whether anyone relies on it before removing or migrating it.',
      );
    } else if (!hasOxlint) {
      info(
        'ESLint is in use. oxlint can replace much of it, but there is no safe automatic conversion: `npx @oxlint/migrate eslint.config.js` translates rules mechanically and tends to produce a large .oxlintrc.json with many skipped rules (many vue/* rules have no equivalent). Review the result, and keep ESLint until oxlint covers what you need.',
      );
      if (allLegacy) {
        info(
          'Your ESLint config uses the legacy .eslintrc format. Hookify has only been tried with flat configs (eslint.config.js) — convert first.',
        );
      }
    }
  }

  if (prettier.found) {
    const configNames = tidyList(facts.prettier.configs.map((c) => c.file));
    const removal =
      facts.prettier.packages.length > 0
        ? ` and run \`${removalCommand(facts.packageManager, facts.prettier.packages)}\``
        : '';

    if (prettier.verdict === 'no-evidence') {
      warn(
        `Prettier is set up (${configNames || 'packages only'}) but nothing in this repository runs it — no package.json script, lint-staged, CI workflow, Husky or git hook mentions it. It is probably unused. If so, remove it instead of migrating it: delete the config${removal}.`,
      );
    } else if (prettier.verdict === 'editor-only') {
      info(
        'Prettier shows up only in editor settings, not in any script, CI or hook. Check whether anyone relies on it before removing or migrating it.',
      );
    } else if (!hasOxfmt) {
      info(
        'Prettier is in use. oxfmt can replace it: `npx oxfmt@latest --migrate prettier` converts printWidth, quotes, overrides, .prettierignore and Tailwind plugin settings into .oxfmtrc.json. Then run `npx oxfmt` and review the diff — formatting is close to Prettier\'s but not identical, so expect some files to change.',
      );
    }

    if (prettier.verdict !== 'no-evidence' && facts.prettier.plugins.includes('prettier-plugin-organize-imports')) {
      info(
        'prettier-plugin-organize-imports is not supported by oxfmt. Its built-in "sortImports" option is the nearest replacement, but it orders imports with a different algorithm (similar to eslint-plugin-perfectionist), so turning it on reorders imports across the codebase. Enable it deliberately and review the diff.',
      );
    }
    if (prettier.verdict !== 'no-evidence' && facts.prettier.plugins.includes('prettier-plugin-tailwindcss')) {
      info('prettier-plugin-tailwindcss: the oxfmt migration carries this over as its "sortTailwindcss" option.');
    }
  }

  if (oxcPresent && (eslint.found || prettier.found)) {
    info(
      'OXC tooling is installed alongside ESLint/Prettier. Check which pair actually runs, so you are not maintaining two toolchains.',
    );
  }

  // Hooks that call tools which aren't installed fail every commit. Skip when
  // node_modules is missing: a fresh clone would make everything look absent.
  if (facts.binaries) {
    for (const hook of facts.hooks) {
      const missing = hook.runs.filter((tool) => !facts.binaries[tool]);
      if (missing.length === 0) continue;

      const install = installHint(facts.packageManager, missing);
      const fix = hook.hookifyManaged
        ? `Install ${missing.length > 1 ? 'them' : 'it'} with \`${install}\`, or switch this project's checks in the Hookify dashboard and run \`npx hookify-cli sync\`.`
        : `Install ${missing.length > 1 ? 'them' : 'it'} with \`${install}\`, or fix the hook.`;

      warn(
        `Git hook "${hook.name}" runs ${tidyList(missing)}, which ${missing.length > 1 ? 'are' : 'is'} not installed in this project, so every commit will fail. ${fix}`,
      );
    }
  }

  if (!eslint.found && !prettier.found) {
    info(
      oxcPresent
        ? 'No ESLint or Prettier setup found, and OXC tooling is already in place — nothing to migrate.'
        : 'No ESLint or Prettier setup found — nothing to migrate.',
    );
  }

  return { eslint, prettier, oxcPresent, suggestions };
}

// ---------------------------------------------------------------------------

function ageLabel(ageDays) {
  if (ageDays < 1) return 'today';
  if (ageDays < 60) return `${ageDays} day${ageDays === 1 ? '' : 's'} ago`;
  if (ageDays < 730) return `${Math.floor(ageDays / 30)} months ago`;
  return `${Math.floor(ageDays / 365)} years ago`;
}

const VERDICT = {
  'in-use': { text: 'in use', paint: c.green },
  'editor-only': { text: 'editor integration only', paint: c.yellow },
  'no-evidence': { text: 'probably unused', paint: c.yellow },
};

const MAX_EVIDENCE = 5;
const LABEL_WIDTH = 10;

const row = (label, value) => `  ${c.dim(label.padEnd(LABEL_WIDTH))}${value}`;
const continuation = (value) => `  ${' '.repeat(LABEL_WIDTH)}${value}`;

/** Greedy word wrap of plain text (no ANSI codes inside). */
function wrap(text, width) {
  const lines = [];
  let line = '';

  // Inline `code` spans are kept on one line.
  for (const word of text.match(/`[^`]*`[^\s`]*|\S+/g) ?? []) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }

  if (line) lines.push(line);
  return lines;
}

/** "  ! text" with a hanging indent for wrapped lines. */
function bullet(marker, text, width) {
  return wrap(text, width - 4).map((line, i) => `  ${i === 0 ? marker : ' '} ${line}`);
}

function toolSection(title, section, found, verdict, usage) {
  if (!found) return [`${c.bold(title)} ${c.dim('· not found')}`];

  const v = VERDICT[verdict];
  const lines = [`${c.bold(title)} ${c.dim('·')} ${v.paint(v.text)}`];

  for (const config of section.configs) {
    const changed = config.lastChanged
      ? c.dim(` (changed ${config.lastChanged.date}, ${ageLabel(config.lastChanged.ageDays)})`)
      : '';
    lines.push(row('config', `${config.file}${changed}`));
  }

  if (section.configs.length === 0) lines.push(row('config', c.dim('none (packages only)')));
  if (section.packages.length > 0) lines.push(row('packages', tidyList(section.packages)));
  if (section.plugins?.length > 0) lines.push(row('plugins', tidyList(section.plugins)));

  if (usage.length === 0) {
    lines.push(row('usage', c.yellow('no evidence it runs')));
  } else {
    usage.slice(0, MAX_EVIDENCE).forEach((entry, i) => {
      const where = `${entry.where}${entry.strength === 'weak' ? c.dim(' (editor only)') : ''}`;
      lines.push(i === 0 ? row('usage', where) : continuation(where));
    });
    if (usage.length > MAX_EVIDENCE) {
      lines.push(continuation(c.dim(`…and ${usage.length - MAX_EVIDENCE} more`)));
    }
  }

  return lines;
}

/** Pure: facts + findings -> lines of text. */
export function renderReport(facts, findings, { width = 80 } = {}) {
  const lines = [];

  lines.push(`${c.dim('package manager')} ${facts.packageManager}`, '');

  lines.push(
    ...toolSection('ESLint', facts.eslint, findings.eslint.found, findings.eslint.verdict, facts.usage.eslint),
    '',
    ...toolSection('Prettier', facts.prettier, findings.prettier.found, findings.prettier.verdict, facts.usage.prettier),
    '',
  );

  if (!findings.oxcPresent) {
    lines.push(`${c.bold('OXC')} ${c.dim('· not found')}`);
  } else {
    lines.push(`${c.bold('OXC')} ${c.dim('· installed')}`);
    const packages = [...facts.oxc.packages, ...(facts.oxc.vitePlus ? ['vite-plus (bundles oxlint/oxfmt)'] : [])];
    if (packages.length > 0) lines.push(row('packages', tidyList(packages)));
    if (facts.oxc.configs.length > 0) lines.push(row('config', tidyList(facts.oxc.configs)));
  }
  lines.push('');

  if (facts.hooks.length > 0) {
    lines.push(c.bold('Git hooks that run these tools'));
    for (const hook of facts.hooks) {
      const managed = hook.hookifyManaged ? c.dim(' (Hookify)') : '';
      const tools = hook.runs.map((tool) =>
        facts.binaries && !facts.binaries[tool] ? `${c.red(tool)} ${c.dim('(not installed)')}` : tool,
      );
      lines.push(`  ${hook.name}${managed} ${c.dim('runs')} ${tidyList(tools)}`);
    }
    lines.push('');
  }

  const attention = findings.suggestions.filter((s) => s.level === 'warn');
  const consider = findings.suggestions.filter((s) => s.level !== 'warn');

  const group = (title, items, marker) => {
    lines.push(c.bold(title));
    items.forEach((item, i) => {
      if (i > 0) lines.push('');
      lines.push(...bullet(marker, item.text, width));
    });
    lines.push('');
  };

  if (attention.length === 0 && consider.length === 0) {
    lines.push(c.bold('Suggestions'), '  Nothing to suggest.', '');
  } else {
    if (attention.length > 0) group('Needs attention', attention, c.yellow('!'));
    if (consider.length > 0) group('Worth considering', consider, c.dim('·'));
  }

  lines.push(
    ...wrap(
      'This is based only on files in this repository. Global editor settings, ' +
      "other repositories' CI and scripts that reach a tool indirectly are invisible " +
      'here, so treat "probably unused" as a prompt to verify, not a verdict.',
      width,
    ).map((line) => c.dim(line)),
  );

  return lines;
}