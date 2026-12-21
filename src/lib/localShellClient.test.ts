import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getLocalShellStatus,
  getNativeLocalShell,
  localShellExec,
  localShellListFiles,
  runLocalShellAgentTurn,
  type LocalShellBridge,
} from './localShellClient';

function installMockBridge(bridge: LocalShellBridge) {
  (globalThis as Record<string, unknown>).window = {
    Capacitor: {
      isNativePlatform: () => true,
      Plugins: {
        LocalShell: bridge,
      },
    },
  };
}

function clearMockWindow() {
  delete (globalThis as Record<string, unknown>).window;
}

test('returns null and non-native fallback outside Capacitor APK', async () => {
  clearMockWindow();
  assert.equal(getNativeLocalShell(), null);
  const status = await getLocalShellStatus();
  assert.equal(status.isNative, false);
  assert.equal(status.ready, false);
  assert.equal(status.prefixDir, '/data/data/ai.handsmb/files/usr');
});

test('localShellExec and localShellListFiles forward cleanly to Capacitor LocalShell plugin', async () => {
  installMockBridge({
    async getStatus() {
      return {
        isNative: true,
        packageId: 'ai.handsmb',
        targetSdk: 28,
        arch: 'aarch64',
        installed: true,
        ready: true,
        setupInProgress: false,
        prefixDir: '/data/data/ai.handsmb/files/usr',
        homeDir: '/data/data/ai.handsmb/files/home',
        workspaceDir: '/data/data/ai.handsmb/files/home/workspace',
        tools: {
          bash: 'GNU bash 5.2',
          git: 'git version 2.45.0',
          node: 'v22.12.0',
          npm: '10.9.0',
          python3: 'Python 3.12.7',
        },
      };
    },
    async setupEnvironment() {
      throw new Error('not called');
    },
    async exec({ command }) {
      return { stdout: `ran:${command}`, stderr: '', exitCode: 0 };
    },
    async listFiles() {
      return {
        files: [{ path: 'hello.txt', size: 12, updatedAt: '2026-01-01T00:00:00.000Z' }],
      };
    },
    async readFile({ path }) {
      return { path, content: 'hello world' };
    },
    async writeFile({ path, content }) {
      return { path, bytes: content.length };
    },
    async deleteFile({ path }) {
      return { ok: true, path };
    },
  });

  try {
    const status = await getLocalShellStatus();
    assert.equal(status.ready, true);
    assert.equal(status.packageId, 'ai.handsmb');
    assert.equal(status.targetSdk, 28);

    const files = await localShellListFiles();
    assert.equal(files.length, 1);
    assert.equal(files[0].path, 'hello.txt');

    const exec = await localShellExec('node -v');
    assert.equal(exec.stdout, 'ran:node -v');
    assert.equal(exec.exitCode, 0);
  } finally {
    clearMockWindow();
  }
});

test('runLocalShellAgentTurn dispatches agent tool calls on phone and returns assistant text', async () => {
  const originalFetch = globalThis.fetch;
  const written: Record<string, string> = {};
  const terminalEntries: Array<{ command: string; exitCode: number }> = [];
  const stepCalls: Array<Record<string, unknown>> = [];

  installMockBridge({
    async getStatus() {
      throw new Error('not needed');
    },
    async setupEnvironment() {
      throw new Error('not needed');
    },
    async exec({ command }) {
      return { stdout: 'tests passed\n', stderr: '', exitCode: 0 };
    },
    async listFiles() {
      return { files: Object.keys(written).map((p) => ({ path: p, size: 10, updatedAt: '' })) };
    },
    async readFile({ path }) {
      return { path, content: written[path] ?? '' };
    },
    async writeFile({ path, content }) {
      written[path] = content;
      return { path, bytes: content.length };
    },
    async deleteFile({ path }) {
      delete written[path];
      return { ok: true, path };
    },
  });

  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    stepCalls.push(body);
    if (stepCalls.length === 1) {
      return new Response(
        JSON.stringify({
          done: false,
          interactionId: 'int-1',
          functionCalls: [
            { id: 'c1', name: 'write_file', arguments: { path: 'app.js', content: 'console.log(1);' } },
            { id: 'c2', name: 'run_command', arguments: { command: 'node app.js' } },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        done: true,
        interactionId: 'int-2',
        text: 'Created app.js and verified output.',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const result = await runLocalShellAgentTurn({
      arch: 'aarch64',
      backendUrl: 'https://backend.example.run.app',
      message: 'Create app.js and run it',
      history: [],
      callbacks: {
        onToolStart: () => {},
        onToolFinish: () => {},
        onFilesChanged: () => {},
        onTerminalEntry: (entry) => terminalEntries.push({ command: entry.command, exitCode: entry.exitCode }),
      },
    });

    assert.equal(result.text, 'Created app.js and verified output.');
    assert.equal(written['app.js'], 'console.log(1);');
    assert.equal(terminalEntries.length, 1);
    assert.equal(terminalEntries[0].command, 'node app.js');
    assert.equal(stepCalls[0].mode, 'local-shell');
  } finally {
    globalThis.fetch = originalFetch;
    clearMockWindow();
  }
});
