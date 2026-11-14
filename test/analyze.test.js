import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  collectFacts,
  evaluate,
  renderReport,
  usageVerdict,
} from '../src/analyze.js';

function tempProject(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hookify-analyze-'));
  for (const [name, content] of Object.entries(files)) {
    const full = join(dir, name);
    const parent = join(dir, name.split('/').slice(0, -1).join('/'));
    if (name.includes('/')) mkdirSync(parent, { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
  return dir;
}

function fakeExec(responses = {}) {
  return (cmd, args) => {
    const key = [cmd, ...args].join(' ');
    const response = responses[key];
    if (response instanceof Error) throw response;
    return response ?? '';
  };
}

const plain = (lines) => lines.join('\n').replace(/\x1b\[[0-9;]*m/g, '');

describe('usageVerdict', () => {
  test('returns in-use when there is strong evidence', () => {
    assert.equal(usageVerdict([{ strength: 'strong' }]), 'in-use');
    assert.equal(usageVerdict([{ strength: 'weak' }, { strength: 'strong' }]), 'in-use');
  });

  test('returns editor-only when only weak evidence exists', () => {
    assert.equal(usageVerdict([{ strength: 'weak' }]), 'editor-only');
  });

  test('returns no-evidence when empty', () => {
    assert.equal(usageVerdict([]), 'no-evidence');
  });
});

describe('evaluate', () => {
  test('warns when ESLint config exists but nothing runs it', () => {
    const facts = {
      packageManager: 'npm',
      eslint: { configs: [{ file: 'eslint.config.js' }], packages: ['eslint'] },
      prettier: { configs: [], packages: [] },
      oxc: { packages: [], vitePlus: false, configs: [] },
      usage: { eslint: [], prettier: [] },
      hooks: [],
      binaries: null,
    };

    const findings = evaluate(facts);

    assert.equal(findings.eslint.verdict, 'no-evidence');
    assert.ok(findings.suggestions.some((s) => s.level === 'warn' && s.text.includes('probably unused')));
  });

  test('suggests oxfmt migration when Prettier is in use and oxfmt is absent', () => {
    const facts = {
      packageManager: 'npm',
      eslint: { configs: [], packages: [] },
      prettier: { configs: [{ file: '.prettierrc' }], packages: ['prettier'], plugins: [] },
      oxc: { packages: [], vitePlus: false, configs: [] },
      usage: { eslint: [], prettier: [{ strength: 'strong', where: 'script' }] },
      hooks: [],
      binaries: null,
    };

    const findings = evaluate(facts);

    assert.equal(findings.prettier.verdict, 'in-use');
    assert.ok(findings.suggestions.some((s) => s.text.includes('oxfmt@latest --migrate prettier')));
  });

  test('does not suggest migration when oxfmt is already present', () => {
    const facts = {
      packageManager: 'npm',
      eslint: { configs: [], packages: [] },
      prettier: { configs: [{ file: '.prettierrc' }], packages: ['prettier'], plugins: [] },
      oxc: { packages: ['oxfmt'], vitePlus: false, configs: [] },
      usage: { eslint: [], prettier: [{ strength: 'strong' }] },
      hooks: [],
      binaries: null,
    };

    const findings = evaluate(facts);
    assert.ok(!findings.suggestions.some((s) => s.text.includes('--migrate prettier')));
  });

  test('warns about hook calling a missing binary', () => {
    const facts = {
      packageManager: 'npm',
      eslint: { configs: [], packages: [] },
      prettier: { configs: [], packages: [] },
      oxc: { packages: [], vitePlus: false, configs: [] },
      usage: { eslint: [], prettier: [] },
      hooks: [{ name: 'pre-commit', hookifyManaged: false, runs: ['eslint'] }],
      binaries: { eslint: false, prettier: true, oxlint: false, oxfmt: false },
    };

    const findings = evaluate(facts);
    assert.ok(findings.suggestions.some((s) => s.level === 'warn' && s.text.includes('pre-commit')));
  });
});

describe('renderReport', () => {
  test('renders a minimal report for an empty project', () => {
    const facts = {
      packageManager: 'npm',
      eslint: { configs: [], packages: [] },
      prettier: { configs: [], packages: [] },
      oxc: { packages: [], vitePlus: false, configs: [] },
      usage: { eslint: [], prettier: [] },
      hooks: [],
    };
    const findings = evaluate(facts);

    const text = plain(renderReport(facts, findings));

    assert.match(text, /package manager npm/);
    assert.match(text, /ESLint · not found/);
    assert.match(text, /Prettier · not found/);
    assert.match(text, /OXC · not found/);
  });

  test('shows last changed date and verdict', () => {
    const facts = {
      packageManager: 'pnpm',
      eslint: {
        configs: [{ file: 'eslint.config.js', lastChanged: { date: '2026-01-09', ageDays: 200 } }],
        packages: ['eslint'],
      },
      prettier: { configs: [], packages: [] },
      oxc: { packages: [], vitePlus: false, configs: [] },
      usage: { eslint: [{ where: 'package.json script "lint"', strength: 'strong' }], prettier: [] },
      hooks: [],
    };
    const findings = evaluate(facts);

    const text = plain(renderReport(facts, findings));

    assert.match(text, /config\s+eslint\.config\.js \(changed 2026-01-09/);
    assert.match(text, /ESLint · in use/);
    assert.match(text, /usage\s+package\.json script "lint"/);
  });
});

describe('collectFacts', () => {
  test('detects eslint config and script usage', () => {
    const dir = tempProject({
      'eslint.config.js': 'export default [];',
      'package.json': {
        scripts: { lint: 'eslint .' },
        devDependencies: { eslint: '^9.0.0' },
      },
    });

    const facts = collectFacts(dir, { exec: fakeExec() });

    assert.equal(facts.eslint.configs.length, 1);
    assert.equal(facts.eslint.packages.includes('eslint'), true);
    assert.equal(facts.usage.eslint.length, 1);
    assert.equal(facts.usage.eslint[0].strength, 'strong');
  });

  test('detects oxfmtrc.jsonc', () => {
    const dir = tempProject({
      '.oxfmtrc.jsonc': '{ "printWidth": 100 }',
      'package.json': { devDependencies: { oxfmt: '^0.1.0' } },
    });

    const facts = collectFacts(dir);
    assert.ok(facts.oxc.configs.includes('.oxfmtrc.jsonc'));
    assert.ok(facts.oxc.packages.includes('oxfmt'));
  });

  test('returns null binaries when node_modules is missing', () => {
    const dir = tempProject({ 'package.json': {} });
    const facts = collectFacts(dir);
    assert.equal(facts.binaries, null);
    assert.equal(facts.hasNodeModules, false);
  });
});