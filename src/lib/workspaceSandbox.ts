import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';

export const WORKSPACES_ROOT = path.join(os.tmpdir(), 'handsmobile-workspaces');

export const ALLOWED_COMMANDS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'find',
  'mkdir',
  'touch',
  'rm',
  'cp',
  'mv',
  'node',
  'echo',
  'pwd',
]);

const MAX_FILE_BYTES = 512 * 1024;
const MAX_BINARY_FILE_BYTES = 5 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 24 * 1024;
const COMMAND_TIMEOUT_MS = 10000;

export function isValidProjectId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{4,64}$/.test(id.trim());
}

export function getWorkspaceDir(projectId: string): string {
  if (!isValidProjectId(projectId)) {
    throw new Error('Invalid project ID.');
  }
  const resolvedRoot = path.resolve(WORKSPACES_ROOT);
  const target = path.resolve(resolvedRoot, projectId.trim());
  if (!target.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Invalid workspace path.');
  }
  return target;
}

export function ensureWorkspaceDir(projectId: string): string {
  const dir = getWorkspaceDir(projectId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Strictly confines a relative file path inside the workspace root directory.
 */
export function resolveSafeWorkspacePath(workspaceDir: string, rawPath: string): string {
  const normalizedRoot = path.resolve(workspaceDir);
  const cleaned = rawPath.replace(/\\/g, '/').trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) {
    throw new Error('Provide a valid relative file path.');
  }

  const resolved = path.resolve(normalizedRoot, cleaned);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    throw new Error('Access denied: path escapes the project workspace.');
  }

  if (fs.existsSync(resolved)) {
    const real = fs.realpathSync(resolved);
    const realRoot = fs.realpathSync(normalizedRoot);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
      throw new Error('Access denied: symlink points outside the project workspace.');
    }
  }

  return resolved;
}

export function listWorkspaceFiles(workspaceDir: string): Array<{ path: string; size: number; updatedAt: string }> {
  if (!fs.existsSync(workspaceDir)) return [];
  const results: Array<{ path: string; size: number; updatedAt: string }> = [];

  function walk(current: string) {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const stat = fs.statSync(fullPath);
        const rel = path.relative(workspaceDir, fullPath).replace(/\\/g, '/');
        results.push({
          path: rel,
          size: stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
      }
    }
  }

  walk(workspaceDir);
  return results;
}

export function readWorkspaceFile(workspaceDir: string, relPath: string): string {
  const fullPath = resolveSafeWorkspacePath(workspaceDir, relPath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new Error(`File not found: ${relPath}`);
  }
  const stat = fs.statSync(fullPath);
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`File is too large to read (${stat.size} bytes).`);
  }
  return fs.readFileSync(fullPath, 'utf-8');
}

export function writeWorkspaceFile(workspaceDir: string, relPath: string, content: string): { path: string; bytes: number } {
  const fullPath = resolveSafeWorkspacePath(workspaceDir, relPath);
  if (Buffer.byteLength(content, 'utf-8') > MAX_FILE_BYTES) {
    throw new Error('File content exceeds the 512 KB limit.');
  }
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf-8');
  const normalizedRel = path.relative(workspaceDir, fullPath).replace(/\\/g, '/');
  return { path: normalizedRel, bytes: Buffer.byteLength(content, 'utf-8') };
}

export function writeWorkspaceBinaryFile(
  workspaceDir: string,
  relPath: string,
  data: Buffer
): { path: string; bytes: number } {
  const fullPath = resolveSafeWorkspacePath(workspaceDir, relPath);
  if (data.byteLength > MAX_BINARY_FILE_BYTES) {
    throw new Error('Uploaded file exceeds the 5 MB limit.');
  }
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, data);
  const normalizedRel = path.relative(workspaceDir, fullPath).replace(/\\/g, '/');
  return { path: normalizedRel, bytes: data.byteLength };
}

export function captureWorkspaceSnapshot(workspaceDir: string): Map<string, Buffer> {
  const snapshot = new Map<string, Buffer>();
  const files = listWorkspaceFiles(workspaceDir);
  let totalBytes = 0;

  for (const entry of files) {
    if (totalBytes + entry.size > MAX_SNAPSHOT_BYTES) break;
    const fullPath = resolveSafeWorkspacePath(workspaceDir, entry.path);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) continue;
    const buf = fs.readFileSync(fullPath);
    snapshot.set(entry.path, buf);
    totalBytes += buf.byteLength;
  }

  return snapshot;
}

function removeEmptySubdirs(dir: string, root: string): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const child = path.join(dir, entry.name);
      removeEmptySubdirs(child, root);
    }
  }
  if (path.resolve(dir) !== path.resolve(root)) {
    try {
      if (fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir);
      }
    } catch {
      // Ignore non-empty race
    }
  }
}

export function restoreWorkspaceSnapshot(
  workspaceDir: string,
  snapshot: Map<string, Buffer>
): { restoredCount: number; removedCount: number } {
  const currentFiles = listWorkspaceFiles(workspaceDir);
  let removedCount = 0;
  for (const entry of currentFiles) {
    if (!snapshot.has(entry.path)) {
      const fullPath = resolveSafeWorkspacePath(workspaceDir, entry.path);
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
        removedCount += 1;
      }
    }
  }

  let restoredCount = 0;
  for (const [relPath, buf] of snapshot.entries()) {
    const fullPath = resolveSafeWorkspacePath(workspaceDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, buf);
    restoredCount += 1;
  }

  removeEmptySubdirs(workspaceDir, workspaceDir);
  return { restoredCount, removedCount };
}

export function injectPreviewErrorBridge(html: string, projectId: string): string {
  const safeProjectId = JSON.stringify(projectId);
  const bridge = `<script data-handsmobile-error-bridge>(function(){try{var _t='__hm_ls__';window.localStorage.setItem(_t,'1');window.localStorage.removeItem(_t);}catch(_){var _mem={};var _shim={getItem:function(k){return Object.prototype.hasOwnProperty.call(_mem,k)?_mem[k]:null;},setItem:function(k,v){_mem[String(k)]=String(v);},removeItem:function(k){delete _mem[String(k)];},clear:function(){_mem={};},key:function(i){var ks=Object.keys(_mem);return i<ks.length?ks[i]:null;},get length(){return Object.keys(_mem).length;}};try{Object.defineProperty(window,'localStorage',{value:_shim,configurable:true});}catch(__){}}var P=${safeProjectId};function send(m,s,l,c){try{window.parent.postMessage({type:'handsmobile-preview-error',projectId:P,message:String(m||'Unknown error').slice(0,1200),source:s?String(s).slice(0,300):'',line:typeof l==='number'?l:undefined,column:typeof c==='number'?c:undefined},'*');}catch(_){}}window.addEventListener('error',function(e){if(e&&e.message){send(e.message,e.filename,e.lineno,e.colno);}else if(e&&e.target&&e.target!==window){send('Failed to load resource: '+(e.target.src||e.target.href||e.target.tagName),'',0,0);}},true);window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;var msg=r&&r.message?r.message:String(r||'Unhandled promise rejection');send('Unhandled Promise Rejection: '+msg,'',0,0);});var orig=console.error;console.error=function(){try{var parts=[];for(var i=0;i<arguments.length;i++){var a=arguments[i];parts.push(a&&a.message?a.message:(typeof a==='object'?JSON.stringify(a):String(a)));}send('console.error: '+parts.join(' '),'',0,0);}catch(_){}return orig.apply(console,arguments);};})();</script>`;

  const withCrossOriginScripts = html.replace(
    /<script\b([^>]*?)\bsrc=["'](?!https?:|data:|\/\/)([^"']+)["']([^>]*)>/gi,
    (full, before: string, src: string, after: string) => {
      if (/\bcrossorigin\b/i.test(before) || /\bcrossorigin\b/i.test(after)) {
        return full;
      }
      return `<script${before}src="${src}" crossorigin="anonymous"${after}>`;
    }
  );

  if (/<head[^>]*>/i.test(withCrossOriginScripts)) {
    return withCrossOriginScripts.replace(/<head[^>]*>/i, (match) => `${match}${bridge}`);
  }
  return `${bridge}${withCrossOriginScripts}`;
}

export function editWorkspaceFile(
  workspaceDir: string,
  relPath: string,
  target: string,
  replacement: string
): { path: string; replaced: number } {
  const existing = readWorkspaceFile(workspaceDir, relPath);
  if (!target) {
    throw new Error('target text cannot be empty.');
  }
  const idx = existing.indexOf(target);
  if (idx === -1) {
    throw new Error(`Target snippet not found in ${relPath}. Read the file first and match exact text.`);
  }
  const updated = existing.slice(0, idx) + replacement + existing.slice(idx + target.length);
  writeWorkspaceFile(workspaceDir, relPath, updated);
  return { path: relPath, replaced: 1 };
}

export function deleteWorkspaceFile(workspaceDir: string, relPath: string): { deleted: string } {
  const fullPath = resolveSafeWorkspacePath(workspaceDir, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`File not found: ${relPath}`);
  }
  const stat = fs.statSync(fullPath);
  if (stat.isDirectory()) {
    fs.rmSync(fullPath, { recursive: true, force: false });
  } else {
    fs.unlinkSync(fullPath);
  }
  return { deleted: relPath };
}

export function moveWorkspaceFile(
  workspaceDir: string,
  fromPath: string,
  toPath: string
): { from: string; to: string } {
  const srcFull = resolveSafeWorkspacePath(workspaceDir, fromPath);
  const dstFull = resolveSafeWorkspacePath(workspaceDir, toPath);
  if (!fs.existsSync(srcFull)) {
    throw new Error(`Source path not found: ${fromPath}`);
  }
  fs.mkdirSync(path.dirname(dstFull), { recursive: true });
  fs.renameSync(srcFull, dstFull);
  return { from: fromPath, to: toPath };
}

/**
 * Quote-aware command tokenizer that rejects shell chaining/injection syntax.
 */
export function parseSafeCommand(rawCommand: string): { ok: true; bin: string; args: string[] } | { ok: false; error: string } {
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a command to run.' };
  }
  if (trimmed.length > 500) {
    return { ok: false, error: 'Command is too long.' };
  }

  // Block shell operators and subshells outside safe execution
  if (/[;&|`$<>]/.test(trimmed) || trimmed.includes('\n') || trimmed.includes('\r')) {
    return {
      ok: false,
      error: 'Chaining, pipes, redirects, and shell substitutions are blocked in the sandbox. Run one command at a time.',
    };
  }

  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }

  if (quote) {
    return { ok: false, error: 'Unclosed quote in command.' };
  }
  if (current) {
    tokens.push(current);
  }
  if (tokens.length === 0) {
    return { ok: false, error: 'Enter a command to run.' };
  }

  const [bin, ...args] = tokens;
  if (!ALLOWED_COMMANDS.has(bin)) {
    return {
      ok: false,
      error: `Command "${bin}" is not available in this sandbox. Allowed: ${Array.from(ALLOWED_COMMANDS).sort().join(', ')}.`,
    };
  }

  // Prevent escaping workspace via absolute paths or parent traversal
  for (const arg of args) {
    if (arg.startsWith('-')) {
      // Allow flags like -e only for node? Disallow inline eval code for node so scripts live in files.
      if (bin === 'node' && (arg === '-e' || arg === '--eval' || arg === '-p' || arg === '--print')) {
        return {
          ok: false,
          error: 'Inline node -e/--eval is blocked. Write a .js file in the workspace and run `node file.js` or `node --check file.js`.',
        };
      }
      continue;
    }
    if (arg.startsWith('/') || arg.startsWith('~') || arg.split(/[\\/]/).includes('..')) {
      return {
        ok: false,
        error: `Path argument "${arg}" must stay inside the project workspace.`,
      };
    }
  }

  return { ok: true, bin, args };
}

export async function runSafeWorkspaceCommand(
  workspaceDir: string,
  rawCommand: string
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const parsed = parseSafeCommand(rawCommand);
  if (!parsed.ok) {
    return { stdout: '', stderr: parsed.error, exitCode: 1 };
  }

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    const child = spawn(parsed.bin, parsed.args, {
      cwd: workspaceDir,
      shell: false,
      env: {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        HOME: workspaceDir,
        NODE_ENV: 'production',
      },
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        resolve({
          stdout,
          stderr: `${stderr}\nCommand timed out after ${COMMAND_TIMEOUT_MS / 1000}s.`.trim(),
          exitCode: 124,
        });
      }
    }, COMMAND_TIMEOUT_MS);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_BYTES) {
        stdout += chunk.toString('utf-8').slice(0, MAX_OUTPUT_BYTES - stdout.length);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_BYTES) {
        stderr += chunk.toString('utf-8').slice(0, MAX_OUTPUT_BYTES - stderr.length);
      }
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, stderr: err.message, exitCode: 1 });
      }
    });

    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, stderr, exitCode: code ?? 0 });
      }
    });
  });
}
