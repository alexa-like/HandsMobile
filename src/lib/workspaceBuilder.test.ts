import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  buildCloudWorkspace,
  detectProjectStack,
  findStaticHtmlEntry,
  mapExternalPackageToCdnUrl,
  renderBuildErrorHtml,
  renderProjectPreviewHtml,
  runWorkspaceDiagnostics,
} from './workspaceBuilder.ts';
import { writeWorkspaceFile } from './workspaceSandbox.ts';

test('detectProjectStack identifies web frameworks, static roots, backends, and empty workspaces', () => {
  assert.equal(detectProjectStack([]).stack, 'empty');
  assert.equal(detectProjectStack(['index.html', 'src/main.tsx', 'src/App.tsx']).stack, 'react-ts');
  assert.equal(detectProjectStack(['index.html', 'src/main.ts', 'src/App.vue']).stack, 'vue');
  assert.equal(detectProjectStack(['index.html', 'src/main.ts', 'src/App.svelte']).stack, 'svelte');
  assert.equal(detectProjectStack(['public/index.html', 'public/style.css']).stack, 'static-html');
  assert.equal(detectProjectStack(['public/index.html', 'public/style.css']).entry, 'public/index.html');
  assert.equal(detectProjectStack(['main.py', 'requirements.txt']).stack, 'python');
  assert.equal(detectProjectStack(['package.json', 'server.js']).stack, 'node');
  assert.equal(detectProjectStack(['go.mod', 'main.go']).stack, 'go');
  assert.equal(detectProjectStack(['Cargo.toml', 'src/main.rs']).stack, 'rust');
  assert.equal(detectProjectStack(['index.html', 'styles.css']).stack, 'static-html');
});

test('findStaticHtmlEntry prioritizes built output directories over root index.html', () => {
  assert.equal(findStaticHtmlEntry(['index.html', 'public/index.html', 'dist/index.html']), 'dist/index.html');
  assert.equal(findStaticHtmlEntry(['index.html', 'build/index.html']), 'build/index.html');
  assert.equal(findStaticHtmlEntry(['index.html', 'out/index.html']), 'out/index.html');
  assert.equal(findStaticHtmlEntry(['public/index.html', 'public/app.js']), 'public/index.html');
  assert.equal(findStaticHtmlEntry(['src/main.py']), null);
});

test('mapExternalPackageToCdnUrl maps vue, three, react, and react-ecosystem deps to esm.sh', () => {
  assert.equal(mapExternalPackageToCdnUrl('vue', false), 'https://esm.sh/vue@3/dist/vue.esm-browser.js');
  assert.equal(mapExternalPackageToCdnUrl('three', false), 'https://esm.sh/three');
  assert.equal(mapExternalPackageToCdnUrl('react', true), 'https://esm.sh/react@19');
  assert.equal(
    mapExternalPackageToCdnUrl('recharts', true),
    'https://esm.sh/recharts?deps=react@19,react-dom@19'
  );
  assert.equal(
    mapExternalPackageToCdnUrl('lucide-react', true),
    'https://esm.sh/lucide-react?deps=react@19'
  );
});

test('buildCloudWorkspace compiles a real React 19 + TypeScript + lucide-react + CSS project into dist/', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-build-ok-'));
  try {
    writeWorkspaceFile(
      tmp,
      'index.html',
      '<!doctype html><html><head><title>Tasks</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>'
    );
    writeWorkspaceFile(
      tmp,
      'src/styles.css',
      'body { margin: 0; font-family: system-ui, sans-serif; }\n.app { padding: 24px; }\n'
    );
    writeWorkspaceFile(
      tmp,
      'src/components/Badge.tsx',
      'import { Check } from "lucide-react";\nexport function Badge({ label }: { label: string }) { return <span><Check size={14} /> {label}</span>; }\n'
    );
    writeWorkspaceFile(
      tmp,
      'src/App.tsx',
      'import { useState } from "react";\nimport { Badge } from "./components/Badge";\nexport function App() { const [n, setN] = useState(0); return <main className="app"><h1>Counter {n}</h1><Badge label="Ready" /><button onClick={() => setN(n + 1)}>Increment</button></main>; }\n'
    );
    writeWorkspaceFile(
      tmp,
      'src/main.tsx',
      'import { createRoot } from "react-dom/client";\nimport "./styles.css";\nimport { App } from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n'
    );

    const res = await buildCloudWorkspace(tmp, { force: true });
    assert.equal(res.ok, true, res.errors.map((e) => e.message).join('\n'));
    assert.equal(res.stack, 'react-ts');
    assert.ok(fs.existsSync(path.join(tmp, 'dist', 'index.html')));
    assert.ok(fs.existsSync(path.join(tmp, 'dist', 'bundle.js')));
    assert.ok(fs.existsSync(path.join(tmp, 'dist', 'bundle.css')));
    const html = fs.readFileSync(path.join(tmp, 'dist', 'index.html'), 'utf-8');
    assert.ok(html.includes('./bundle.js'));
    assert.ok(html.includes('./bundle.css'));
    assert.ok(!html.includes('/src/main.tsx'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildCloudWorkspace compiles a Vue 3 SFC project into dist/ with esm.sh vue runtime and style injection', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-build-vue-'));
  try {
    writeWorkspaceFile(
      tmp,
      'index.html',
      '<!doctype html><html><head><title>Vue App</title></head><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>'
    );
    writeWorkspaceFile(
      tmp,
      'src/App.vue',
      `<script setup>
import { ref } from 'vue';
const count = ref(0);
function increment() { count.value += 1; }
</script>
<template>
  <main class="card"><h1>Count: {{ count }}</h1><button @click="increment">Add</button></main>
</template>
<style>
.card { padding: 16px; }
</style>
`
    );
    writeWorkspaceFile(
      tmp,
      'src/main.ts',
      'import { createApp } from "vue";\nimport App from "./App.vue";\ncreateApp(App).mount("#app");\n'
    );

    const res = await buildCloudWorkspace(tmp, { force: true });
    assert.equal(res.ok, true, res.errors.map((e) => e.message).join('\n'));
    assert.equal(res.stack, 'vue');
    const bundle = fs.readFileSync(path.join(tmp, 'dist', 'bundle.js'), 'utf-8');
    assert.ok(bundle.includes('https://esm.sh/vue@3/dist/vue.esm-browser.js'));
    assert.ok(bundle.includes('.card { padding: 16px; }'));
    assert.ok(bundle.includes('createElement("style")'));
    assert.ok(bundle.includes('return { ref, count, increment }') || bundle.includes('count, increment'));
    const html = fs.readFileSync(path.join(tmp, 'dist', 'index.html'), 'utf-8');
    assert.ok(html.includes('./bundle.js'));
    assert.ok(!html.includes('/src/main.ts'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildCloudWorkspace compiles a Preact project with automatic JSX runtime via esm.sh', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-build-preact-'));
  try {
    writeWorkspaceFile(
      tmp,
      'package.json',
      JSON.stringify({ name: 'preact-demo', dependencies: { preact: '^10.24.0' } })
    );
    writeWorkspaceFile(
      tmp,
      'index.html',
      '<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.tsx"></script></body></html>'
    );
    writeWorkspaceFile(
      tmp,
      'src/main.tsx',
      'import { render } from "preact";\nrender(<h1>Hello Preact</h1>, document.getElementById("app")!);\n'
    );

    const res = await buildCloudWorkspace(tmp, { force: true });
    assert.equal(res.ok, true, res.errors.map((e) => e.message).join('\n'));
    assert.equal(res.stack, 'preact');
    const bundle = fs.readFileSync(path.join(tmp, 'dist', 'bundle.js'), 'utf-8');
    assert.ok(bundle.includes('https://esm.sh/preact'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildCloudWorkspace returns ok: true for static-html and python projects without forcing a bundle', async () => {
  const staticTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-static-ok-'));
  const pyTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-py-ok-'));
  try {
    writeWorkspaceFile(staticTmp, 'public/index.html', '<!doctype html><html><body><h1>Hi</h1></body></html>');
    const staticRes = await buildCloudWorkspace(staticTmp, { force: true });
    assert.equal(staticRes.ok, true);
    assert.equal(staticRes.stack, 'static-html');

    writeWorkspaceFile(pyTmp, 'main.py', 'print("hello")\n');
    const pyRes = await buildCloudWorkspace(pyTmp, { force: true });
    assert.equal(pyRes.ok, true);
    assert.equal(pyRes.stack, 'python');
  } finally {
    fs.rmSync(staticTmp, { recursive: true, force: true });
    fs.rmSync(pyTmp, { recursive: true, force: true });
  }
});

test('buildCloudWorkspace reports structured compiler errors for broken TSX syntax', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-build-err-'));
  try {
    writeWorkspaceFile(
      tmp,
      'src/main.tsx',
      'import bogus from "nonexistent-pkg-xyz";\nexport const x = <div;\n'
    );
    const res = await buildCloudWorkspace(tmp, { force: true });
    assert.equal(res.ok, false);
    assert.ok(res.errors.length > 0);
    const errorHtml = renderBuildErrorHtml(res);
    assert.ok(errorHtml.includes('Build Error'));
    assert.ok(errorHtml.includes('handsmobile-preview-error'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runWorkspaceDiagnostics catches JS/TS/JSON/HTML inline script/Python/Vue syntax errors', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-diag-'));
  try {
    writeWorkspaceFile(tmp, 'ok.ts', 'export const answer: number = 42;\n');
    writeWorkspaceFile(tmp, 'bad.json', '{ "a": }');
    writeWorkspaceFile(tmp, 'bad.py', 'def oops(\n  pass');
    writeWorkspaceFile(tmp, 'bad.vue', '<template><div>Hi</div></template><script>const x = ;</script>');
    writeWorkspaceFile(tmp, 'index.html', '<html><body><script>const x = ;</script></body></html>');

    const diag = await runWorkspaceDiagnostics(tmp);
    assert.equal(diag.ok, false);
    const errorFiles = diag.errors.map((e) => e.file);
    assert.ok(errorFiles.includes('bad.json'));
    assert.ok(errorFiles.includes('bad.py'));
    assert.ok(errorFiles.includes('bad.vue'));
    assert.ok(errorFiles.includes('index.html'));
    assert.ok(!errorFiles.includes('ok.ts'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('renderProjectPreviewHtml shows stack, endpoints, run command, syntax status, and escapes HTML', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-preview-py-'));
  try {
    writeWorkspaceFile(
      tmp,
      'package.json',
      JSON.stringify({ name: '<script>alert(1)</script>API' })
    );
    writeWorkspaceFile(
      tmp,
      'main.py',
      `from fastapi import FastAPI
app = FastAPI()

@app.get("/health")
def health():
    return {"ok": True}

@app.post("/api/tasks")
def create_task():
    return {"created": True}
`
    );

    const html = await renderProjectPreviewHtml(tmp);
    assert.ok(html.includes('PYTHON'));
    assert.ok(html.includes('GET /health'));
    assert.ok(html.includes('POST /api/tasks'));
    assert.ok(html.includes('python3 main.py'));
    assert.ok(html.includes('Syntax verified'));
    assert.ok(!html.includes('__pycache__'));
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;API'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
