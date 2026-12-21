import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  captureWorkspaceSnapshot,
  deleteWorkspaceFile,
  editWorkspaceFile,
  injectPreviewErrorBridge,
  isValidProjectId,
  listWorkspaceFiles,
  parseSafeCommand,
  readWorkspaceFile,
  resolveSafeWorkspacePath,
  restoreWorkspaceSnapshot,
  writeWorkspaceBinaryFile,
  writeWorkspaceFile,
} from './workspaceSandbox';

test('isValidProjectId accepts safe IDs and rejects traversal', () => {
  assert.equal(isValidProjectId('starter-app'), true);
  assert.equal(isValidProjectId('proj_abc123'), true);
  assert.equal(isValidProjectId('../secret'), false);
  assert.equal(isValidProjectId('a/b'), false);
});

test('resolveSafeWorkspacePath confines files strictly inside workspace', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-test-'));
  try {
    const inside = resolveSafeWorkspacePath(tmp, 'src/app.js');
    assert.ok(inside.startsWith(tmp + path.sep));
    assert.throws(() => resolveSafeWorkspacePath(tmp, '../../etc/passwd'));
    assert.throws(() => resolveSafeWorkspacePath(tmp, '../other/file.txt'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('workspace file CRUD (write, list, read, edit, delete) works cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-crud-'));
  try {
    writeWorkspaceFile(tmp, 'index.html', '<h1>Hello</h1>');
    writeWorkspaceFile(tmp, 'app.js', 'const x = 1;');

    const listed = listWorkspaceFiles(tmp).map((f) => f.path);
    assert.deepEqual(listed, ['app.js', 'index.html']);

    assert.equal(readWorkspaceFile(tmp, 'index.html'), '<h1>Hello</h1>');

    editWorkspaceFile(tmp, 'index.html', 'Hello', 'World');
    assert.equal(readWorkspaceFile(tmp, 'index.html'), '<h1>World</h1>');

    deleteWorkspaceFile(tmp, 'app.js');
    assert.deepEqual(
      listWorkspaceFiles(tmp).map((f) => f.path),
      ['index.html']
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseSafeCommand allows safe single commands and blocks chaining/injection/traversal', () => {
  const ok = parseSafeCommand('node --check app.js');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.bin, 'node');
    assert.deepEqual(ok.args, ['--check', 'app.js']);
  }

  assert.equal(parseSafeCommand('ls && whoami').ok, false);
  assert.equal(parseSafeCommand('cat index.html | head').ok, false);
  assert.equal(parseSafeCommand('cat ../../etc/passwd').ok, false);
  assert.equal(parseSafeCommand('cat /etc/passwd').ok, false);
  assert.equal(parseSafeCommand('node -e "process.exit(0)"').ok, false);
  assert.equal(parseSafeCommand('curl https://example.com').ok, false);
});

test('writeWorkspaceBinaryFile writes binary assets safely inside workspace', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-bin-'));
  try {
    const sample = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const written = writeWorkspaceBinaryFile(tmp, 'assets/logo.png', sample);
    assert.equal(written.path, 'assets/logo.png');
    assert.equal(written.bytes, sample.byteLength);
    assert.deepEqual(fs.readFileSync(path.join(tmp, 'assets/logo.png')), sample);
    assert.throws(() => writeWorkspaceBinaryFile(tmp, '../escape.png', sample));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('captureWorkspaceSnapshot and restoreWorkspaceSnapshot revert edits, deletes, and new files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-snap-'));
  try {
    writeWorkspaceFile(tmp, 'index.html', '<h1>Original</h1>');
    writeWorkspaceFile(tmp, 'old.txt', 'keep me');
    const snap = captureWorkspaceSnapshot(tmp);

    writeWorkspaceFile(tmp, 'index.html', '<h1>Edited</h1>');
    deleteWorkspaceFile(tmp, 'old.txt');
    writeWorkspaceFile(tmp, 'nested/new.js', 'console.log(1);');

    const result = restoreWorkspaceSnapshot(tmp, snap);
    assert.equal(result.removedCount, 1);
    assert.equal(readWorkspaceFile(tmp, 'index.html'), '<h1>Original</h1>');
    assert.equal(readWorkspaceFile(tmp, 'old.txt'), 'keep me');
    assert.equal(fs.existsSync(path.join(tmp, 'nested/new.js')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('injectPreviewErrorBridge injects bridge inside head or prepends cleanly', () => {
  const withHead = injectPreviewErrorBridge('<html><head><title>App</title></head><body></body></html>', 'starter-app');
  assert.match(withHead, /<head><script data-handsmobile-error-bridge>/);
  assert.match(withHead, /handsmobile-preview-error/);
  assert.match(withHead, /"starter-app"/);

  const withoutHead = injectPreviewErrorBridge('<div>Hello</div>', 'proj-123');
  assert.ok(withoutHead.startsWith('<script data-handsmobile-error-bridge>'));
});
