export const PROOT_BRIDGE_SERVER_JS = `#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || 4141);
const HOST = '127.0.0.1';
const USE_PROOT = process.env.USE_PROOT !== 'false' && fs.existsSync('/data/data/com.termux/files/usr/bin/proot-distro');
const PROOT_DISTRO = process.env.PROOT_DISTRO || 'ubuntu';
const WORKSPACE_ROOT = path.resolve(
  process.env.HANDSMOBILE_WORKSPACE || path.join(os.homedir(), 'handsmobile-workspace')
);
const TOKEN_FILE = path.join(os.homedir(), '.handsmobile-token');
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 30000;
const EXEC_TIMEOUT_MS = 120000;

fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

function loadOrCreateToken() {
  if (process.env.HANDSMOBILE_TOKEN && process.env.HANDSMOBILE_TOKEN.trim()) {
    return process.env.HANDSMOBILE_TOKEN.trim();
  }
  if (fs.existsSync(TOKEN_FILE)) {
    const existing = fs.readFileSync(TOKEN_FILE, 'utf-8').trim();
    if (existing.length >= 16) return existing;
  }
  const generated = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(TOKEN_FILE, generated + '\\n', { mode: 0o600 });
  return generated;
}

const TOKEN = loadOrCreateToken();

function setCors(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function isAuthorized(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return false;
  const provided = header.slice(7).trim();
  const a = Buffer.from(provided);
  const b = Buffer.from(TOKEN);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function resolveSafePath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error('File path is required.');
  }
  if (relPath.includes('\\0')) {
    throw new Error('Invalid file path.');
  }
  const clean = relPath.replace(/^\\/+/, '').replace(/^\\.\\//, '');
  const resolved = path.resolve(WORKSPACE_ROOT, clean);
  if (resolved !== WORKSPACE_ROOT && !resolved.startsWith(WORKSPACE_ROOT + path.sep)) {
    throw new Error('Path escapes the HandsMobile workspace directory.');
  }
  return { resolved, relative: path.relative(WORKSPACE_ROOT, resolved).replace(/\\\\/g, '/') };
}

function walkFiles(dir, base = dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, base, acc);
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      acc.push({
        path: path.relative(base, full).replace(/\\\\/g, '/'),
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    }
    if (acc.length >= 400) break;
  }
  return acc;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request payload exceeds 5 MB limit.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

async function runInUbuntu(command) {
  const safeCwd = WORKSPACE_ROOT.replace(/'/g, "'\\\\''");
  const wrapped = \`mkdir -p '\${safeCwd}' && cd '\${safeCwd}' && \${command}\`;
  try {
    const result = USE_PROOT
      ? await execFileAsync('proot-distro', ['login', PROOT_DISTRO, '--shared-tmp', '--', 'bash', '-lc', wrapped], {
          timeout: EXEC_TIMEOUT_MS,
          maxBuffer: 2 * 1024 * 1024,
        })
      : await execFileAsync('bash', ['-lc', wrapped], {
          timeout: EXEC_TIMEOUT_MS,
          maxBuffer: 2 * 1024 * 1024,
        });
    return {
      stdout: String(result.stdout || '').slice(0, MAX_OUTPUT_CHARS),
      stderr: String(result.stderr || '').slice(0, MAX_OUTPUT_CHARS),
      exitCode: 0,
    };
  } catch (err) {
    return {
      stdout: String(err?.stdout || '').slice(0, MAX_OUTPUT_CHARS),
      stderr: String(err?.stderr || err?.message || 'Command failed.').slice(0, MAX_OUTPUT_CHARS),
      exitCode: typeof err?.code === 'number' ? err.code : 1,
    };
  }
}

const server = http.createServer(async (req, res) => {
  setCors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url || '/', \`http://\${HOST}:\${PORT}\`);
  const pathname = parsedUrl.pathname;

  if (!isAuthorized(req)) {
    sendJson(res, 401, { error: 'Unauthorized. Check your HandsMobile pairing token.' });
    return;
  }

  try {
    if (req.method === 'GET' && pathname === '/health') {
      const probe = await runInUbuntu('uname -srm; git --version 2>/dev/null || true; node --version 2>/dev/null || true; python3 --version 2>/dev/null || true');
      sendJson(res, 200, {
        ok: true,
        engine: USE_PROOT ? \`proot-\${PROOT_DISTRO}\` : 'local-linux',
        workspace: WORKSPACE_ROOT,
        info: probe.stdout.trim(),
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/files') {
      const files = walkFiles(WORKSPACE_ROOT).sort((a, b) => a.path.localeCompare(b.path));
      sendJson(res, 200, { files });
      return;
    }

    if (req.method === 'GET' && pathname === '/file') {
      const rel = parsedUrl.searchParams.get('path') || '';
      const { resolved, relative } = resolveSafePath(rel);
      if (!fs.existsSync(resolved)) {
        sendJson(res, 404, { error: 'File not found.' });
        return;
      }
      const stat = fs.statSync(resolved);
      if (stat.size > 2 * 1024 * 1024) {
        sendJson(res, 400, { error: 'File is larger than 2 MB text limit.' });
        return;
      }
      const content = fs.readFileSync(resolved, 'utf-8');
      sendJson(res, 200, { path: relative, content });
      return;
    }

    if (req.method === 'PUT' && pathname === '/file') {
      const body = await readJsonBody(req);
      const { resolved, relative } = resolveSafePath(body.path);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      const content = typeof body.content === 'string' ? body.content : '';
      fs.writeFileSync(resolved, content, 'utf-8');
      sendJson(res, 200, { ok: true, path: relative, bytes: Buffer.byteLength(content, 'utf-8') });
      return;
    }

    if (req.method === 'DELETE' && pathname === '/file') {
      const rel = parsedUrl.searchParams.get('path') || '';
      const { resolved, relative } = resolveSafePath(rel);
      if (resolved === WORKSPACE_ROOT) {
        sendJson(res, 400, { error: 'Cannot delete workspace root.' });
        return;
      }
      if (fs.existsSync(resolved)) {
        fs.rmSync(resolved, { recursive: true, force: true });
      }
      sendJson(res, 200, { ok: true, path: relative });
      return;
    }

    if (req.method === 'POST' && pathname === '/exec') {
      const body = await readJsonBody(req);
      const command = typeof body.command === 'string' ? body.command.trim() : '';
      if (!command) {
        sendJson(res, 400, { error: 'Command is required.' });
        return;
      }
      const result = await runInUbuntu(command);
      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 404, { error: 'Route not found.' });
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'Request failed.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('HandsMobile Ubuntu PRoot Bridge is running!');
  console.log(\`  URL:       http://\${HOST}:\${PORT}\`);
  console.log(\`  Engine:    \${USE_PROOT ? 'Termux proot-distro (' + PROOT_DISTRO + ')' : 'Direct Linux shell'}\`);
  console.log(\`  Workspace: \${WORKSPACE_ROOT}\`);
  console.log(\`  Token:     \${TOKEN}\`);
  console.log('');
  console.log('Paste the URL and Token into HandsMobile -> Settings -> PRoot.');
  console.log('Keep Termux running in the background while using the agent.');
});
`;

/**
 * Generates a single self-contained shell script (no ZIP!) that installs
 * Ubuntu PRoot inside Termux, writes the local bridge server, starts it,
 * and automatically verifies git, node, python3, and /health.
 */
export function buildSingleFileProotInstaller(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

echo ""
echo "============================================"
echo "  HandsMobile Ubuntu PRoot Auto-Installer"
echo "============================================"
echo ""

IS_TERMUX=0
if [ -d "/data/data/com.termux" ]; then
  IS_TERMUX=1
  echo "[1/5] Installing Termux packages (proot-distro, nodejs-lts, git, python, curl)..."
  pkg update -y
  pkg install -y proot-distro nodejs-lts git python curl

  echo "[2/5] Setting up Ubuntu via proot-distro (skips if already installed)..."
  if ! proot-distro list 2>/dev/null | grep -q "ubuntu (installed)"; then
    proot-distro install ubuntu
  else
    echo "      Ubuntu is already installed."
  fi

  echo "[3/5] Installing git, python3, nodejs, npm, curl inside Ubuntu..."
  proot-distro login ubuntu -- bash -lc "apt-get update -y && apt-get install -y git curl ca-certificates python3 python3-pip nodejs npm build-essential"
else
  echo "[1/5] Non-Termux Linux detected — installing directly using your system shell."
  command -v node >/dev/null 2>&1 || { echo "Error: node is required. Please install Node.js 18+."; exit 1; }
  command -v curl >/dev/null 2>&1 || { echo "Error: curl is required for automatic verification."; exit 1; }
fi

echo "[4/5] Writing local bridge server to ~/handsmobile-bridge/bridge-server.mjs..."
mkdir -p "$HOME/handsmobile-bridge"
cat <<'HANDSMOBILE_BRIDGE_EOF' > "$HOME/handsmobile-bridge/bridge-server.mjs"
${PROOT_BRIDGE_SERVER_JS.trimEnd()}
HANDSMOBILE_BRIDGE_EOF
chmod +x "$HOME/handsmobile-bridge/bridge-server.mjs"

# Create quick restart shortcut
cat <<'HANDSMOBILE_START_EOF' > "$HOME/handsmobile-bridge/start.sh"
#!/usr/bin/env bash
exec node "$HOME/handsmobile-bridge/bridge-server.mjs"
HANDSMOBILE_START_EOF
chmod +x "$HOME/handsmobile-bridge/start.sh"

# Stop any older instance on port 4141 if running
if command -v pkill >/dev/null 2>&1; then
  pkill -f "handsmobile-bridge/bridge-server.mjs" 2>/dev/null || true
  sleep 0.4
fi

echo "[5/5] Starting bridge and verifying Ubuntu PRoot automatically..."
node "$HOME/handsmobile-bridge/bridge-server.mjs" &
BRIDGE_PID=$!

cleanup() {
  if kill -0 "$BRIDGE_PID" 2>/dev/null; then
    kill "$BRIDGE_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM

# Wait up to 20 seconds for token file & health endpoint
TOKEN=""
HEALTH_FILE="\${TMPDIR:-$HOME}/.hm-health.json"
rm -f "$HEALTH_FILE"
for _ in $(seq 1 40); do
  if [ -f "$HOME/.handsmobile-token" ]; then
    TOKEN="$(tr -d '[:space:]' < "$HOME/.handsmobile-token")"
    if [ -n "$TOKEN" ]; then
      if curl -fsS -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:4141/health" >"$HEALTH_FILE" 2>/dev/null; then
        break
      fi
    fi
  fi
  sleep 0.5
done

if [ -f "$HEALTH_FILE" ] && [ -s "$HEALTH_FILE" ]; then
  echo ""
  echo "============================================"
  echo "  VERIFIED: Ubuntu PRoot Bridge is READY!"
  echo "============================================"
  cat "$HEALTH_FILE"
  echo ""
  echo ""
  echo "  URL:   http://127.0.0.1:4141"
  echo "  Token: $TOKEN"
  echo ""
  echo "  Next time, restart anytime with:"
  echo "    bash ~/handsmobile-bridge/start.sh"
  echo "============================================"
  rm -f "$HEALTH_FILE"
else
  rm -f "$HEALTH_FILE"
  echo ""
  echo "Warning: Bridge started, but automatic health check did not respond yet."
  echo "Run 'bash ~/handsmobile-bridge/start.sh' to inspect logs."
fi

if [ "$IS_TERMUX" -eq 1 ]; then
  echo ""
  echo "Android 12+ tip: If Termux closes with 'signal 9', enable"
  echo "'Disable child process restrictions' in Developer Options."
fi

# Keep bridge running while this Termux session stays open
wait "$BRIDGE_PID"
`;
}

/**
 * Downloads the single self-contained installer script directly (no ZIP!).
 */
export function downloadProotInstallerScript(): void {
  const script = buildSingleFileProotInstaller();
  const blob = new Blob([script], { type: 'text/x-shellscript;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'install-handsmobile-proot.sh';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
