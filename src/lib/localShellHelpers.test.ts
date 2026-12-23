import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractMissingCliTool,
  normalizeLocalInspectArgs,
  resolveLocalBuildPlan,
  resolveLocalDiagnosticsPlan,
  selectInspectUploadPaths,
} from './localShellHelpers';

test('extractMissingCliTool parses shell not-found diagnostics cleanly', () => {
  assert.equal(extractMissingCliTool('sh: 1: tsc: not found'), 'tsc');
  assert.equal(extractMissingCliTool('bash: line 1: vite: command not found'), 'vite');
  assert.equal(extractMissingCliTool('Build succeeded in 1.2s'), null);
});

test('resolveLocalBuildPlan auto-installs node_modules and typescript when npm run build uses tsc', () => {
  const plan = resolveLocalBuildPlan({
    filePaths: ['package.json', 'index.html', 'src/App.tsx'],
    packageJsonContent: JSON.stringify({
      name: 'test-app',
      scripts: { build: 'tsc && vite build' },
      dependencies: { react: '^19.0.0' },
      devDependencies: { vite: '^6.0.0' },
    }),
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.baseCommand, 'npm run build');
  assert.equal(plan.usesTsc, true);
  assert.match(plan.wrappedCommand, /node_modules\/\.bin/);
  assert.match(plan.wrappedCommand, /npm_config_script_shell=/);
  assert.match(plan.wrappedCommand, /\[ ! -d node_modules \]; then npm install --no-audit --no-fund/);
  assert.match(plan.wrappedCommand, /npm install --no-save --no-audit --no-fund typescript/);
  assert.match(plan.wrappedCommand, /&& npm run build$/);
});

test('resolveLocalBuildPlan returns helpful error when no buildCommand or package.json exists', () => {
  const plan = resolveLocalBuildPlan({
    filePaths: ['README.md', 'notes.txt'],
  });
  assert.equal(plan.ok, false);
  assert.match(plan.error ?? '', /No buildCommand configured/);
});

test('resolveLocalBuildPlan falls back to tsconfig when no package.json exists', () => {
  const plan = resolveLocalBuildPlan({
    filePaths: ['tsconfig.json', 'src/index.ts'],
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.baseCommand, 'npx --no-install tsc --noEmit');
  assert.equal(plan.usesTsc, true);
});

test('resolveLocalDiagnosticsPlan checks .tsx files even when tsconfig.json is absent', () => {
  const diag = resolveLocalDiagnosticsPlan({
    filePaths: ['package.json', 'index.html', 'src/main.tsx', 'src/App.tsx'],
    packageJsonContent: JSON.stringify({ name: 'test', scripts: {} }),
  });
  assert.equal(diag.kind, 'typescript');
  assert.match(diag.displayCommand, /src\/main\.tsx/);
  assert.match(diag.wrappedCommand, /npm install --no-save --no-audit --no-fund typescript/);
  assert.match(diag.wrappedCommand, /tsc --noEmit/);
});

test('resolveLocalDiagnosticsPlan selects python compileall or node --check appropriately', () => {
  const py = resolveLocalDiagnosticsPlan({ filePaths: ['app.py', 'README.md'] });
  assert.equal(py.kind, 'python');
  assert.equal(py.displayCommand, 'python3 -m compileall -q .');

  const js = resolveLocalDiagnosticsPlan({ filePaths: ['server.mjs', 'index.html'] });
  assert.equal(js.kind, 'node');
  assert.match(js.wrappedCommand, /node --check 'server\.mjs'/);
});

test('selectInspectUploadPaths skips node_modules and binaries and prioritizes dist', () => {
  const selected = selectInspectUploadPaths([
    'node_modules/react/index.js',
    '.git/HEAD',
    '.handsmobile/memory.json',
    'src/App.tsx',
    'dist/index.html',
    'dist/assets/index.js',
    'assets/logo.png',
    'package.json',
  ]);
  assert.deepEqual(selected, [
    'dist/index.html',
    'dist/assets/index.js',
    'package.json',
    'src/App.tsx',
  ]);
});

test('normalizeLocalInspectArgs clamps invalid viewports and actions cleanly', () => {
  const res = normalizeLocalInspectArgs({
    viewport: 'tablet',
    path: '/about',
    full_page: true,
    actions: [
      { type: 'click', text: 'Save' },
      { type: 'fill', selector: '#name', text: 'Ada' },
      { type: 'wait', ms: 99999 },
    ],
  });
  assert.equal(res.viewport, 'both');
  assert.equal(res.path, '/about');
  assert.equal(res.fullPage, true);
  assert.equal(res.actions.length, 3);
  assert.equal(res.actions[2].ms, 3000);
});
