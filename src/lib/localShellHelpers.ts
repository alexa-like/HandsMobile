import type { InspectAction, InspectViewportChoice } from './browserInspector';

export interface LocalBuildPlanInput {
  explicitCommand?: string;
  memoryBuildCommand?: string;
  filePaths: string[];
  packageJsonContent?: string | null;
}

export interface LocalBuildPlan {
  ok: boolean;
  baseCommand: string;
  wrappedCommand: string;
  usesTsc: boolean;
  hasPackageJson: boolean;
  error?: string;
}

interface ParsedPackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function safeParsePackageJson(raw: string | null | undefined): ParsedPackageJson | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as ParsedPackageJson;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * Builds a self-healing Phone Linux build command that:
 * 1) Ensures ./node_modules/.bin is on PATH
 * 2) Sets npm_config_script_shell to Termux's relocated POSIX sh (not missing /bin/sh)
 * 3) Auto-installs npm dependencies if node_modules/ doesn't exist yet
 * 4) Ensures typescript (tsc) is present when tsc is required by scripts.build or tsconfig.json
 */
export function resolveLocalBuildPlan(input: LocalBuildPlanInput): LocalBuildPlan {
  const pkg = safeParsePackageJson(input.packageJsonContent);
  const hasPackageJson = input.filePaths.includes('package.json') || Boolean(pkg);
  const hasTsConfig = input.filePaths.includes('tsconfig.json');
  const scriptBuild =
    pkg?.scripts && typeof pkg.scripts.build === 'string' ? pkg.scripts.build.trim() : '';

  const baseCommand =
    input.explicitCommand?.trim() ||
    input.memoryBuildCommand?.trim() ||
    (scriptBuild ? 'npm run build' : hasPackageJson ? 'npm run build' : '') ||
    (hasTsConfig ? 'npx --no-install tsc --noEmit' : '');

  if (!baseCommand) {
    return {
      ok: false,
      baseCommand: '',
      wrappedCommand: '',
      usesTsc: false,
      hasPackageJson,
      error:
        'No buildCommand configured and no package.json or tsconfig.json found. Pass or run your build command via run_command.',
    };
  }

  const usesTsc =
    /\btsc\b/.test(baseCommand) ||
    /\btsc\b/.test(scriptBuild) ||
    (baseCommand === 'npm run build' && hasTsConfig && !scriptBuild);

  const prepSteps: string[] = [
    'export PATH="$PWD/node_modules/.bin:$PATH"',
    'export npm_config_script_shell="${PREFIX:-/data/data/ai.handsmb/files/usr}/bin/sh"',
    'export SHELL="${PREFIX:-/data/data/ai.handsmb/files/usr}/bin/sh"',
  ];

  const isNodeBuild =
    hasPackageJson || /\b(npm|npx|vite|tsc|esbuild|rollup|webpack|next)\b/.test(baseCommand);

  if (hasPackageJson && isNodeBuild) {
    prepSteps.push(
      'if [ -f package.json ] && [ ! -d node_modules ]; then npm install --no-audit --no-fund; fi'
    );
  }

  if (usesTsc && isNodeBuild) {
    prepSteps.push(
      'if ! command -v tsc >/dev/null 2>&1 && [ ! -x ./node_modules/.bin/tsc ]; then npm install --no-save --no-audit --no-fund typescript; fi'
    );
  }

  prepSteps.push(baseCommand);

  return {
    ok: true,
    baseCommand,
    wrappedCommand: prepSteps.join(' && '),
    usesTsc,
    hasPackageJson,
  };
}

export interface LocalDiagnosticsPlan {
  kind: 'typescript' | 'python' | 'node' | 'info';
  displayCommand: string;
  wrappedCommand: string;
}

/**
 * Resolves syntax/type diagnostic commands for Phone Linux even when TypeScript files
 * exist without a tsconfig.json or before tsc has been installed locally.
 */
export function resolveLocalDiagnosticsPlan(input: {
  filePaths: string[];
  packageJsonContent?: string | null;
}): LocalDiagnosticsPlan {
  const hasTsConfig = input.filePaths.includes('tsconfig.json');
  const tsFiles = input.filePaths
    .filter((p) => /\.(ts|tsx|mts|cts)$/i.test(p) && !p.startsWith('node_modules/') && !p.startsWith('dist/'))
    .slice(0, 40);
  const hasPackageJson =
    input.filePaths.includes('package.json') || Boolean(safeParsePackageJson(input.packageJsonContent));

  if (hasTsConfig || tsFiles.length > 0) {
    const displayCommand = hasTsConfig
      ? 'tsc --noEmit'
      : `tsc --noEmit --jsx react-jsx --target es2022 --module esnext --moduleResolution bundler --skipLibCheck ${tsFiles.join(' ')}`;

    const quotedFiles = tsFiles.map(shellQuote).join(' ');
    const tscExec = hasTsConfig
      ? 'tsc --noEmit'
      : `tsc --noEmit --jsx react-jsx --target es2022 --module esnext --moduleResolution bundler --skipLibCheck ${quotedFiles}`;

    const steps = [
      'export PATH="$PWD/node_modules/.bin:$PATH"',
      ...(hasPackageJson
        ? ['if [ -f package.json ] && [ ! -d node_modules ]; then npm install --no-audit --no-fund; fi']
        : []),
      'if ! command -v tsc >/dev/null 2>&1 && [ ! -x ./node_modules/.bin/tsc ]; then npm install --no-save --no-audit --no-fund typescript; fi',
      tscExec,
    ];

    return {
      kind: 'typescript',
      displayCommand,
      wrappedCommand: steps.join(' && '),
    };
  }

  const pyFiles = input.filePaths.filter((p) => p.endsWith('.py'));
  if (pyFiles.length > 0) {
    return {
      kind: 'python',
      displayCommand: 'python3 -m compileall -q .',
      wrappedCommand: 'python3 -m compileall -q .',
    };
  }

  const jsFiles = input.filePaths
    .filter((p) => /\.(js|mjs|cjs)$/i.test(p) && !p.startsWith('dist/') && !p.startsWith('node_modules/'))
    .slice(0, 25);
  if (jsFiles.length > 0) {
    const checks = jsFiles.map((f) => `node --check ${shellQuote(f)}`).join(' && ');
    return {
      kind: 'node',
      displayCommand: `node --check ${jsFiles.join(' ')}`,
      wrappedCommand: checks,
    };
  }

  return {
    kind: 'info',
    displayCommand: 'node --version',
    wrappedCommand: 'node --version',
  };
}

const SKIP_BUNDLE_EXT_RX = /\.(png|jpe?g|gif|webp|ico|bmp|woff2?|ttf|eot|mp4|webm|mp3|wav|pdf|zip|tar|gz|apk|so|a|o)$/i;

/**
 * Selects up to maxFiles text/source/built files from a Phone Linux workspace
 * suitable for cloud fallback preview + headless browser inspection.
 */
export function selectInspectUploadPaths(filePaths: string[], maxFiles = 60): string[] {
  const candidates = filePaths.filter((raw) => {
    const p = raw.replace(/^\/+/, '');
    if (!p) return false;
    if (
      p.startsWith('node_modules/') ||
      p.startsWith('.git/') ||
      p.startsWith('.handsmobile/') ||
      p.startsWith('.cache/')
    ) {
      return false;
    }
    if (SKIP_BUNDLE_EXT_RX.test(p)) return false;
    return true;
  });

  // Prioritize dist/, public/, index.html, src/, package.json first
  const priority = (p: string): number => {
    if (p === 'dist/index.html' || p === 'index.html') return 0;
    if (p.startsWith('dist/')) return 1;
    if (p === 'package.json' || p === 'tsconfig.json') return 2;
    if (p.startsWith('src/')) return 3;
    return 4;
  };

  return candidates.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b)).slice(0, maxFiles);
}

export function normalizeLocalInspectArgs(args: Record<string, unknown>): {
  viewport: InspectViewportChoice;
  path: string;
  fullPage: boolean;
  actions: InspectAction[];
} {
  const rawVp = typeof args.viewport === 'string' ? args.viewport.trim().toLowerCase() : 'both';
  const viewport: InspectViewportChoice =
    rawVp === 'desktop' || rawVp === 'mobile' ? rawVp : 'both';
  const path = typeof args.path === 'string' ? args.path.trim() : '';
  const fullPage = Boolean(args.full_page ?? args.fullPage);

  const actions: InspectAction[] = [];
  if (Array.isArray(args.actions)) {
    for (const item of args.actions.slice(0, 6)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      if (obj.type === 'click') {
        const selector = typeof obj.selector === 'string' ? obj.selector.trim() : undefined;
        const text = typeof obj.text === 'string' ? obj.text.trim() : undefined;
        if (selector || text) actions.push({ type: 'click', selector, text });
      } else if (obj.type === 'fill' && typeof obj.selector === 'string' && obj.selector.trim()) {
        actions.push({
          type: 'fill',
          selector: obj.selector.trim(),
          text: typeof obj.text === 'string' ? obj.text : '',
        });
      } else if (obj.type === 'wait') {
        const ms = typeof obj.ms === 'number' && Number.isFinite(obj.ms) ? obj.ms : 300;
        actions.push({ type: 'wait', ms: Math.max(50, Math.min(3000, Math.floor(ms))) });
      }
    }
  }

  return { viewport, path, fullPage, actions };
}

/**
 * Extracts a missing binary name from standard POSIX/Android shell errors like
 * "sh: 1: tsc: not found" or "vite: command not found".
 */
export function extractMissingCliTool(output: string): string | null {
  const match = output.match(/\b([a-zA-Z0-9_.-]+):\s*(?:command )?not found\b/i);
  return match ? match[1].toLowerCase() : null;
}

