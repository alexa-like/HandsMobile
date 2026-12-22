import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import * as esbuild from 'esbuild';
import { listWorkspaceFiles, readWorkspaceFile } from './workspaceSandbox.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HOST_NODE_MODULES = path.resolve(__dirname, '..', '..', 'node_modules');

export type DetectedStack =
  | 'react-ts'
  | 'react-js'
  | 'vue'
  | 'svelte'
  | 'preact'
  | 'solid'
  | 'typescript-web'
  | 'static-html'
  | 'python'
  | 'node'
  | 'go'
  | 'rust'
  | 'empty'
  | 'other';

export interface DiagnosticIssue {
  file: string;
  line?: number;
  column?: number;
  message: string;
  severity: 'error' | 'warning';
}

export interface BuildWorkspaceResult {
  ok: boolean;
  stack: DetectedStack;
  entry?: string;
  outputDir?: string;
  outputFiles: string[];
  errors: DiagnosticIssue[];
  warnings: DiagnosticIssue[];
  durationMs: number;
  summary: string;
}

export interface DiagnosticsResult {
  ok: boolean;
  stack: DetectedStack;
  checkedFiles: number;
  errors: DiagnosticIssue[];
  warnings: DiagnosticIssue[];
}

const PREBUNDLED_PACKAGES = ['react', 'react-dom', 'lucide-react'];
const JS_TS_EXTS = ['.tsx', '.ts', '.jsx', '.js', '.mjs'];
const WEB_ROOT_CANDIDATES = ['dist/index.html', 'build/index.html', 'out/index.html', 'public/index.html', 'index.html'];
const CANDIDATE_ENTRIES = [
  'src/main.tsx',
  'src/index.tsx',
  'src/main.jsx',
  'src/index.jsx',
  'src/main.ts',
  'src/index.ts',
  'src/main.js',
  'src/app.tsx',
  'src/App.tsx',
  'src/app.jsx',
  'src/App.jsx',
  'main.tsx',
  'main.jsx',
  'main.ts',
  'app.tsx',
  'app.jsx',
  'app.ts',
];

const EXTERNAL_REACT_DEPS_HINT = new Set([
  'framer-motion',
  'motion',
  'recharts',
  'react-router',
  'react-router-dom',
  'zustand',
  'react-icons',
  '@tanstack/react-query',
  'react-hook-form',
  'radix-ui',
  '@radix-ui',
]);

function extractHtmlModuleEntry(html: string): string | null {
  const rx = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(html)) !== null) {
    const raw = match[1].trim();
    if (!raw || /^(https?:|data:|\/\/)/i.test(raw)) continue;
    const cleaned = raw.replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0].split('#')[0];
    if (/\.(tsx|jsx|ts|vue)$/i.test(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

function detectFrameworkFromText(workspaceDir: string, paths: string[]): DetectedStack | null {
  if (paths.some((p) => p.endsWith('.vue'))) return 'vue';
  if (paths.some((p) => p.endsWith('.svelte'))) return 'svelte';

  const pkgPath = path.join(workspaceDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if (deps.vue) return 'vue';
      if (deps.svelte) return 'svelte';
      if (deps['solid-js']) return 'solid';
      if (deps.preact) return 'preact';
      if (deps.react && paths.some((p) => p.endsWith('.tsx'))) return 'react-ts';
      if (deps.react && paths.some((p) => p.endsWith('.jsx'))) return 'react-js';
    } catch {
      // ignore invalid package.json
    }
  }
  return null;
}

export function findStaticHtmlEntry(filePaths: string[]): string | null {
  const set = new Set(filePaths);
  for (const candidate of WEB_ROOT_CANDIDATES) {
    if (set.has(candidate)) return candidate;
  }
  return null;
}

export function detectProjectStack(filePaths: string[]): { stack: DetectedStack; entry?: string } {
  if (filePaths.length === 0) {
    return { stack: 'empty' };
  }
  const set = new Set(filePaths);

  if (filePaths.some((p) => p.endsWith('.vue'))) {
    const entry = ['src/main.ts', 'src/main.js', 'main.ts', 'main.js', 'src/App.vue'].find((p) => set.has(p));
    return { stack: 'vue', entry };
  }
  if (filePaths.some((p) => p.endsWith('.svelte'))) {
    const entry = ['src/main.ts', 'src/main.js', 'main.ts', 'main.js'].find((p) => set.has(p));
    return { stack: 'svelte', entry };
  }

  for (const candidate of CANDIDATE_ENTRIES) {
    if (set.has(candidate)) {
      const lower = candidate.toLowerCase();
      if (lower.endsWith('.tsx')) return { stack: 'react-ts', entry: candidate };
      if (lower.endsWith('.jsx')) return { stack: 'react-js', entry: candidate };
      if (lower.endsWith('.ts')) return { stack: 'typescript-web', entry: candidate };
      if (lower.endsWith('.js') && set.has('index.html')) {
        return { stack: 'static-html', entry: 'index.html' };
      }
    }
  }

  const staticEntry = findStaticHtmlEntry(filePaths);
  if (staticEntry) {
    return { stack: 'static-html', entry: staticEntry };
  }

  if (filePaths.some((p) => p.endsWith('.py')) || set.has('requirements.txt') || set.has('pyproject.toml')) {
    const pyEntry = ['main.py', 'app.py', 'server.py', 'cli.py'].find((p) => set.has(p));
    return { stack: 'python', entry: pyEntry };
  }
  if (filePaths.some((p) => p.endsWith('.go')) || set.has('go.mod')) {
    return { stack: 'go', entry: set.has('main.go') ? 'main.go' : filePaths.find((p) => p.endsWith('.go')) };
  }
  if (filePaths.some((p) => p.endsWith('.rs')) || set.has('Cargo.toml')) {
    return { stack: 'rust', entry: set.has('src/main.rs') ? 'src/main.rs' : filePaths.find((p) => p.endsWith('.rs')) };
  }
  if (set.has('package.json') || filePaths.some((p) => p.endsWith('.js') || p.endsWith('.ts') || p.endsWith('.mjs'))) {
    const nodeEntry = ['server.ts', 'server.js', 'index.ts', 'index.js', 'src/index.ts', 'src/index.js'].find((p) =>
      set.has(p)
    );
    return { stack: 'node', entry: nodeEntry };
  }

  return { stack: 'other' };
}

export function resolveBuildEntry(
  workspaceDir: string,
  filePaths?: string[]
): { stack: DetectedStack; entry: string | null } {
  const paths = filePaths ?? listWorkspaceFiles(workspaceDir).map((f) => f.path);
  const set = new Set(paths);
  const pkgStack = detectFrameworkFromText(workspaceDir, paths);

  if (set.has('index.html')) {
    try {
      const html = readWorkspaceFile(workspaceDir, 'index.html');
      const htmlEntry = extractHtmlModuleEntry(html);
      if (htmlEntry && set.has(htmlEntry)) {
        const lower = htmlEntry.toLowerCase();
        const stack: DetectedStack =
          pkgStack ??
          (lower.endsWith('.vue')
            ? 'vue'
            : lower.endsWith('.tsx')
              ? 'react-ts'
              : lower.endsWith('.jsx')
                ? 'react-js'
                : 'typescript-web');
        return { stack, entry: htmlEntry };
      }
      // If index.html references a local .js module that imports bare npm packages (e.g. "vue", "three", "preact"),
      // bundle it through esbuild so bare imports rewrite to browser-runnable ESM URLs!
      const jsModuleRx = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+\.m?js)["'][^>]*>/gi;
      let jm: RegExpExecArray | null;
      while ((jm = jsModuleRx.exec(html)) !== null) {
        const raw = jm[1].trim().replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0];
        if (!raw || /^(https?:|data:|\/\/)/.test(jm[1].trim()) || !set.has(raw)) continue;
        try {
          const src = readWorkspaceFile(workspaceDir, raw);
          if (/^\s*(?:import|export)\b[^'"]*['"](?![./]|https?:)/m.test(src)) {
            return { stack: pkgStack ?? 'typescript-web', entry: raw };
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore read errors
    }
  }

  for (const candidate of CANDIDATE_ENTRIES) {
    if (!set.has(candidate)) continue;
    // Don't force-bundle plain src/main.js for a pure static HTML page unless a framework is detected
    if (candidate.endsWith('.js') && !pkgStack) continue;
    const lower = candidate.toLowerCase();
    const stack: DetectedStack =
      pkgStack ??
      (lower.endsWith('.tsx')
        ? 'react-ts'
        : lower.endsWith('.jsx')
          ? 'react-js'
          : 'typescript-web');
    return { stack, entry: candidate };
  }

  const detected = detectProjectStack(paths);
  return { stack: pkgStack ?? detected.stack, entry: null };
}

function getWorkspaceMtimeSignature(workspaceDir: string): string {
  const files = listWorkspaceFiles(workspaceDir).filter((f) => !f.path.startsWith('dist/'));
  return files.map((f) => `${f.path}:${f.updatedAt}:${f.size}`).join('|');
}

function buildHtmlShell(title: string, originalHtml: string | null, hasCss: boolean): string {
  const cssTag = hasCss ? '<link rel="stylesheet" href="./bundle.css" />' : '';
  const jsTag = '<script type="module" src="./bundle.js"></script>';

  if (originalHtml && originalHtml.trim()) {
    let html = originalHtml;
    html = html.replace(
      /<script\b[^>]*\bsrc=["'][^"']*\.(?:tsx|jsx|ts|vue)(?:\?[^"']*)?["'][^>]*>\s*<\/script>/gi,
      ''
    );
    // Replace bare-import module entry scripts that were bundled into ./bundle.js
    html = html.replace(
      /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["'](?:\.\/|\/)?(?:src\/)?(?:main|index|app)\.m?js(?:\?[^"']*)?["'][^>]*>\s*<\/script>/gi,
      ''
    );
    if (hasCss && !html.includes('bundle.css')) {
      html = /<\/head>/i.test(html)
        ? html.replace(/<\/head>/i, `  ${cssTag}\n</head>`)
        : `${cssTag}\n${html}`;
    }
    if (!html.includes('bundle.js')) {
      html = /<\/body>/i.test(html)
        ? html.replace(/<\/body>/i, `  ${jsTag}\n</body>`)
        : `${html}\n${jsTag}`;
    }
    if (!/id=["'](?:root|app)["']/i.test(html)) {
      html = /<body[^>]*>/i.test(html)
        ? html.replace(/<body[^>]*>/i, (m) => `${m}\n  <div id="app"></div><div id="root"></div>`)
        : `<div id="app"></div><div id="root"></div>\n${html}`;
    }
    return html;
  }

  const safeTitle = escapeHtml(title);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  ${cssTag}
</head>
<body>
  <div id="root"></div>
  <div id="app"></div>
  ${jsTag}
</body>
</html>
`;
}

function shouldExternalizeReactStack(workspaceDir: string): boolean {
  const pkgPath = path.join(workspaceDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
      dependencies?: Record<string, string>;
    };
    const depNames = Object.keys(pkg.dependencies ?? {});
    return depNames.some(
      (d) =>
        EXTERNAL_REACT_DEPS_HINT.has(d) ||
        Array.from(EXTERNAL_REACT_DEPS_HINT).some((p) => p.startsWith('@') && d.startsWith(`${p}/`))
    );
  } catch {
    return false;
  }
}

export function mapExternalPackageToCdnUrl(pkgSpecifier: string, withReactDeps: boolean): string {
  if (pkgSpecifier === 'vue') {
    return 'https://esm.sh/vue@3/dist/vue.esm-browser.js';
  }
  if (pkgSpecifier === 'react') {
    return 'https://esm.sh/react@19';
  }
  if (pkgSpecifier === 'react-dom') {
    return 'https://esm.sh/react-dom@19';
  }
  if (pkgSpecifier === 'react-dom/client') {
    return 'https://esm.sh/react-dom@19/client';
  }
  if (pkgSpecifier === 'react/jsx-runtime') {
    return 'https://esm.sh/react@19/jsx-runtime';
  }
  if (pkgSpecifier === 'react/jsx-dev-runtime') {
    return 'https://esm.sh/react@19/jsx-dev-runtime';
  }
  if (pkgSpecifier === 'lucide-react' && withReactDeps) {
    return 'https://esm.sh/lucide-react?deps=react@19';
  }
  if (withReactDeps) {
    const sep = pkgSpecifier.includes('?') ? '&' : '?';
    return `https://esm.sh/${pkgSpecifier}${sep}deps=react@19,react-dom@19`;
  }
  return `https://esm.sh/${pkgSpecifier}`;
}

function createVueSfcPlugin(): esbuild.Plugin {
  return {
    name: 'handsmobile-vue-sfc',
    setup(build) {
      build.onLoad({ filter: /\.vue$/ }, async (args) => {
        const source = await fs.promises.readFile(args.path, 'utf8');
        const templateMatch = source.match(/<template\b[^>]*>([\s\S]*?)<\/template>/i);
        const scriptSetupMatch = source.match(/<script\b[^>]*\bsetup\b[^>]*>([\s\S]*?)<\/script>/i);
        const scriptMatch = source.match(/<script\b(?![^>]*\bsetup\b)[^>]*>([\s\S]*?)<\/script>/i);
        const styleMatches = Array.from(source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi));

        const templateStr = templateMatch ? templateMatch[1].trim() : '';
        const cssStr = styleMatches.map((m) => m[1].trim()).filter(Boolean).join('\n');

        let styleInjector = '';
        if (cssStr) {
          styleInjector = `
if (typeof document !== 'undefined') {
  const _hmStyle = document.createElement('style');
  _hmStyle.textContent = ${JSON.stringify(cssStr)};
  document.head.appendChild(_hmStyle);
}
`;
        }

        let moduleCode = '';
        if (scriptMatch) {
          const rawScript = scriptMatch[1].trim();
          const replaced = rawScript.replace(/\bexport\s+default\s+/, 'const __hmComp = ');
          moduleCode = `${styleInjector}\n${replaced}\nif (typeof __hmComp === 'object' && __hmComp) { __hmComp.template = ${JSON.stringify(templateStr)}; }\nexport default __hmComp;\n`;
        } else if (scriptSetupMatch) {
          const rawSetup = scriptSetupMatch[1].trim();
          const importLines: string[] = [];
          const bodyLines: string[] = [];
          const exposedNames = new Set<string>();
          for (const line of rawSetup.split(/\r?\n/)) {
            if (/^\s*import\s+/.test(line)) {
              importLines.push(line);
              const defMatch = line.match(/import\s+([A-Za-z_$][\w$]*)\s+from/);
              if (defMatch) exposedNames.add(defMatch[1]);
              continue;
            }
            const decl = line.match(/^\s*(?:const|let|var|function|async\s+function)\s+([A-Za-z_$][\w$]*)/);
            if (decl) exposedNames.add(decl[1]);
            bodyLines.push(line);
          }
          const returnObj = Array.from(exposedNames).join(', ');
          moduleCode = `${importLines.join('\n')}\n${styleInjector}\nexport default {\n  template: ${JSON.stringify(templateStr)},\n  setup() {\n${bodyLines.join('\n')}\n    return { ${returnObj} };\n  }\n};\n`;
        } else {
          moduleCode = `${styleInjector}\nexport default { template: ${JSON.stringify(templateStr)} };\n`;
        }

        const isTs = /<script\b[^>]*\blang=["']ts["']/i.test(source);
        return {
          contents: moduleCode,
          loader: isTs ? 'ts' : 'js',
          resolveDir: path.dirname(args.path),
        };
      });
    },
  };
}

function createHostResolvePlugin(workspaceDir: string, useExternalReact: boolean): esbuild.Plugin {
  return {
    name: 'handsmobile-universal-packages',
    setup(build) {
      if (!useExternalReact) {
        build.onResolve({ filter: /^(react|react-dom|lucide-react)(\/.*)?$/ }, (args) => {
          const localCandidate = path.join(workspaceDir, 'node_modules', args.path);
          if (fs.existsSync(localCandidate)) {
            return undefined;
          }
          return { path: args.path, namespace: 'host-pkg' };
        });

        build.onLoad({ filter: /.*/, namespace: 'host-pkg' }, async (args) => {
          const target = path.resolve(HOST_NODE_MODULES, args.path);
          if (!target.startsWith(HOST_NODE_MODULES + path.sep)) {
            return { errors: [{ text: `Package not allowed: ${args.path}` }] };
          }
          const resolved = resolvePackageFile(target);
          if (!resolved) {
            return { errors: [{ text: `Could not resolve package "${args.path}" in cloud runtime.` }] };
          }
          const contents = await fs.promises.readFile(resolved, 'utf8');
          const ext = path.extname(resolved);
          const loader: esbuild.Loader = ext === '.json' ? 'json' : 'js';
          return {
            contents,
            loader,
            resolveDir: path.dirname(resolved),
          };
        });
      }

      // Universal bare package resolver:
      // 1) Local workspace node_modules if present (e.g. built in Phone Linux)
      // 2) Transitive deps inside HOST_NODE_MODULES (e.g. react-dom -> scheduler)
      // 3) Any other web npm package automatically mapped to esm.sh browser ESM URL (Vue, Preact, Solid, Three, Chart.js, D3, etc.)
      build.onResolve({ filter: /^[^./]/ }, (args) => {
        if (args.kind === 'entry-point' || /^(https?:|data:)/.test(args.path)) {
          return { path: args.path, external: true };
        }
        const fromHost =
          !useExternalReact &&
          (args.namespace === 'host-pkg' ||
            (args.resolveDir && args.resolveDir.startsWith(HOST_NODE_MODULES)));
        if (
          fromHost ||
          (!useExternalReact &&
            PREBUNDLED_PACKAGES.some((pkg) => args.path === pkg || args.path.startsWith(`${pkg}/`)))
        ) {
          return { path: args.path, namespace: 'host-pkg' };
        }
        const localCandidate = path.join(workspaceDir, 'node_modules', args.path);
        if (fs.existsSync(localCandidate)) {
          return undefined;
        }
        // Rewrite bare package imports to browser-native ESM CDN URLs so ANY JS framework previews cleanly!
        return {
          path: mapExternalPackageToCdnUrl(args.path, useExternalReact),
          external: true,
        };
      });
    },
  };
}

function resolvePackageFile(basePath: string): string | null {
  if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) {
    return basePath;
  }
  const pkgJsonPath = path.join(basePath, 'package.json');
  if (fs.existsSync(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8')) as {
        module?: string;
        main?: string;
        exports?: Record<string, unknown>;
      };
      const candidates: string[] = [];
      const rootExport = pkg.exports?.['.'];
      if (typeof rootExport === 'string') {
        candidates.push(rootExport);
      } else if (rootExport && typeof rootExport === 'object') {
        const expObj = rootExport as Record<string, unknown>;
        if (typeof expObj.import === 'string') candidates.push(expObj.import);
        if (typeof expObj.default === 'string') candidates.push(expObj.default);
      }
      if (pkg.module) candidates.push(pkg.module);
      if (pkg.main) candidates.push(pkg.main);
      for (const rel of candidates) {
        const full = path.resolve(basePath, rel);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      }
    } catch {
      // fall through
    }
  }
  for (const ext of ['.js', '.mjs', '.cjs', '/index.js']) {
    const candidate = basePath + ext;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  const relFromNm = path.relative(HOST_NODE_MODULES, basePath).replace(/\\/g, '/');
  const slashIdx = relFromNm.indexOf('/');
  if (slashIdx > 0) {
    const pkgName = relFromNm.slice(0, slashIdx);
    const subpath = `./${relFromNm.slice(slashIdx + 1)}`;
    const parentPkgJson = path.join(HOST_NODE_MODULES, pkgName, 'package.json');
    if (fs.existsSync(parentPkgJson)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(parentPkgJson, 'utf-8')) as {
          exports?: Record<string, unknown>;
        };
        const sub = pkg.exports?.[subpath];
        if (typeof sub === 'string') {
          const full = path.resolve(HOST_NODE_MODULES, pkgName, sub);
          if (fs.existsSync(full)) return full;
        } else if (sub && typeof sub === 'object') {
          const subObj = sub as Record<string, unknown>;
          for (const key of ['import', 'default', 'browser', 'require']) {
            const val = subObj[key];
            if (typeof val === 'string') {
              const full = path.resolve(HOST_NODE_MODULES, pkgName, val);
              if (fs.existsSync(full)) return full;
            }
          }
        }
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function formatEsbuildMessage(
  workspaceDir: string,
  msg: esbuild.Message,
  severity: 'error' | 'warning'
): DiagnosticIssue {
  const file = msg.location?.file
    ? path.relative(workspaceDir, msg.location.file).replace(/\\/g, '/')
    : 'build';
  return {
    file: file.startsWith('..') ? msg.location?.file || 'build' : file,
    line: msg.location?.line,
    column: msg.location?.column,
    message: msg.text,
    severity,
  };
}

const buildCache = new Map<string, { sig: string; result: BuildWorkspaceResult }>();

export async function buildCloudWorkspace(
  workspaceDir: string,
  options?: { force?: boolean }
): Promise<BuildWorkspaceResult> {
  const startedAt = Date.now();
  const files = listWorkspaceFiles(workspaceDir);
  const paths = files.map((f) => f.path);
  const { stack, entry } = resolveBuildEntry(workspaceDir, paths);

  if (!entry) {
    return {
      ok: stack !== 'empty',
      stack,
      outputFiles: [],
      errors: [],
      warnings: [],
      durationMs: Date.now() - startedAt,
      summary:
        stack === 'empty'
          ? 'Workspace is empty.'
          : stack === 'static-html'
            ? 'Static HTML/CSS/JS project is ready to serve directly.'
            : `No browser bundle needed for stack "${stack}". Use check_diagnostics to verify source syntax.`,
    };
  }

  const sig = getWorkspaceMtimeSignature(workspaceDir);
  const cached = buildCache.get(workspaceDir);
  if (
    !options?.force &&
    cached &&
    cached.sig === sig &&
    fs.existsSync(path.join(workspaceDir, 'dist', 'index.html'))
  ) {
    return cached.result;
  }

  const outDir = path.join(workspaceDir, 'dist');
  fs.mkdirSync(outDir, { recursive: true });

  const entryAbs = path.join(workspaceDir, entry);
  let rawHtml: string | null = null;
  if (fs.existsSync(path.join(workspaceDir, 'index.html'))) {
    try {
      rawHtml = fs.readFileSync(path.join(workspaceDir, 'index.html'), 'utf-8');
    } catch {
      rawHtml = null;
    }
  }

  const useExternalReact =
    (stack === 'react-ts' || stack === 'react-js') && shouldExternalizeReactStack(workspaceDir);

  try {
    const buildRes = await esbuild.build({
      entryPoints: [entryAbs],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: ['es2020'],
      jsx: stack === 'preact' || stack === 'solid' ? 'automatic' : 'automatic',
      jsxImportSource: stack === 'preact' ? 'preact' : stack === 'solid' ? 'solid-js' : 'react',
      outdir: outDir,
      entryNames: 'bundle',
      assetNames: 'assets/[name]-[hash]',
      loader: {
        '.svg': 'dataurl',
        '.png': 'dataurl',
        '.jpg': 'dataurl',
        '.jpeg': 'dataurl',
        '.gif': 'dataurl',
        '.webp': 'dataurl',
        '.css': 'css',
        '.json': 'json',
      },
      nodePaths: useExternalReact ? [] : [HOST_NODE_MODULES],
      plugins: [createVueSfcPlugin(), createHostResolvePlugin(workspaceDir, useExternalReact)],
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      logLevel: 'silent',
      sourcemap: false,
      minify: false,
      metafile: true,
    });

    const hasCss = fs.existsSync(path.join(outDir, 'bundle.css'));
    const pkgTitle = readProjectTitle(workspaceDir);
    const distHtml = buildHtmlShell(pkgTitle, rawHtml, hasCss);
    fs.writeFileSync(path.join(outDir, 'index.html'), distHtml, 'utf-8');

    const outputFiles = Object.keys(buildRes.metafile?.outputs ?? {}).map((o) =>
      path.relative(workspaceDir, path.resolve(o)).replace(/\\/g, '/')
    );
    if (!outputFiles.includes('dist/index.html')) {
      outputFiles.push('dist/index.html');
    }

    const warnings = buildRes.warnings.map((w) => formatEsbuildMessage(workspaceDir, w, 'warning'));
    const result: BuildWorkspaceResult = {
      ok: true,
      stack,
      entry,
      outputDir: 'dist',
      outputFiles,
      errors: [],
      warnings,
      durationMs: Date.now() - startedAt,
      summary: `Built ${entry} (${stack}) into dist/ (${outputFiles.join(', ')}) in ${Date.now() - startedAt}ms.`,
    };
    buildCache.set(workspaceDir, { sig, result });
    return result;
  } catch (err) {
    const esbuildErr = err as { errors?: esbuild.Message[]; warnings?: esbuild.Message[]; message?: string };
    const errors: DiagnosticIssue[] =
      Array.isArray(esbuildErr?.errors) && esbuildErr.errors.length > 0
        ? esbuildErr.errors.map((e) => formatEsbuildMessage(workspaceDir, e, 'error'))
        : [{ file: entry, message: esbuildErr?.message || 'Build failed.', severity: 'error' }];
    const warnings: DiagnosticIssue[] = Array.isArray(esbuildErr?.warnings)
      ? esbuildErr.warnings.map((w) => formatEsbuildMessage(workspaceDir, w, 'warning'))
      : [];

    const result: BuildWorkspaceResult = {
      ok: false,
      stack,
      entry,
      outputFiles: [],
      errors,
      warnings,
      durationMs: Date.now() - startedAt,
      summary: `Build failed with ${errors.length} error${errors.length === 1 ? '' : 's'}.`,
    };
    buildCache.set(workspaceDir, { sig, result });
    return result;
  }
}

function readProjectTitle(workspaceDir: string): string {
  const pkgPath = path.join(workspaceDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { name?: string };
      if (pkg.name?.trim()) return pkg.name.trim();
    } catch {
      // ignore
    }
  }
  return 'Live App';
}

function escapeHtml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

function checkPythonSyntax(fileAbsPath: string): Promise<DiagnosticIssue | null> {
  return new Promise((resolve) => {
    execFile(
      'python3',
      ['-B', '-c', 'import ast, sys; p = sys.argv[1]; ast.parse(open(p, "rb").read(), filename=p)', fileAbsPath],
      { timeout: 5000 },
      (err, _stdout, stderr) => {
        if (!err) {
          resolve(null);
          return;
        }
        const msg = (stderr || err.message || 'Python syntax error').trim();
        const lineMatch = msg.match(/line\s+(\d+)/i);
        resolve({
          file: path.basename(fileAbsPath),
          line: lineMatch ? Number(lineMatch[1]) : undefined,
          message: msg.split(/\r?\n/).slice(-2).join(' ').slice(0, 300),
          severity: 'error',
        });
      }
    );
  });
}

export async function runWorkspaceDiagnostics(workspaceDir: string): Promise<DiagnosticsResult> {
  const files = listWorkspaceFiles(workspaceDir).filter((f) => !f.path.startsWith('dist/'));
  const paths = files.map((f) => f.path);
  const { stack } = detectProjectStack(paths);
  const errors: DiagnosticIssue[] = [];
  const warnings: DiagnosticIssue[] = [];
  let checkedFiles = 0;

  for (const file of files) {
    const ext = path.extname(file.path).toLowerCase();
    if (JS_TS_EXTS.includes(ext)) {
      checkedFiles += 1;
      try {
        const content = readWorkspaceFile(workspaceDir, file.path);
        const loader: esbuild.Loader =
          ext === '.tsx' ? 'tsx' : ext === '.ts' ? 'ts' : ext === '.jsx' ? 'jsx' : 'js';
        await esbuild.transform(content, {
          loader,
          sourcefile: file.path,
          jsx: 'automatic',
          format: 'esm',
        });
      } catch (err) {
        const esbuildErr = err as { errors?: esbuild.Message[]; message?: string };
        if (Array.isArray(esbuildErr?.errors) && esbuildErr.errors.length > 0) {
          for (const e of esbuildErr.errors.slice(0, 4)) {
            errors.push({
              file: file.path,
              line: e.location?.line,
              column: e.location?.column,
              message: e.text,
              severity: 'error',
            });
          }
        } else {
          errors.push({
            file: file.path,
            message: esbuildErr?.message || 'Syntax error',
            severity: 'error',
          });
        }
      }
    } else if (ext === '.vue') {
      checkedFiles += 1;
      try {
        const content = readWorkspaceFile(workspaceDir, file.path);
        if (!/<template\b/i.test(content)) {
          warnings.push({
            file: file.path,
            message: 'Vue SFC has no <template> block.',
            severity: 'warning',
          });
        }
        const scriptMatch = content.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i);
        if (scriptMatch) {
          const isTs = /<script\b[^>]*\blang=["']ts["']/i.test(content);
          await esbuild.transform(scriptMatch[1], {
            loader: isTs ? 'ts' : 'js',
            sourcefile: file.path,
            format: 'esm',
          });
        }
      } catch (err) {
        const esbuildErr = err as { errors?: esbuild.Message[]; message?: string };
        const first = esbuildErr?.errors?.[0];
        errors.push({
          file: file.path,
          line: first?.location?.line,
          column: first?.location?.column,
          message: first?.text || esbuildErr?.message || 'Vue script syntax error',
          severity: 'error',
        });
      }
    } else if (ext === '.json') {
      checkedFiles += 1;
      try {
        JSON.parse(readWorkspaceFile(workspaceDir, file.path));
      } catch (err) {
        errors.push({
          file: file.path,
          message: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
          severity: 'error',
        });
      }
    } else if (ext === '.py') {
      checkedFiles += 1;
      const issue = await checkPythonSyntax(path.join(workspaceDir, file.path));
      if (issue) {
        errors.push({ ...issue, file: file.path });
      }
    } else if (ext === '.html' || ext === '.htm') {
      checkedFiles += 1;
      try {
        const html = readWorkspaceFile(workspaceDir, file.path);
        const scriptRx = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
        let m: RegExpExecArray | null;
        while ((m = scriptRx.exec(html)) !== null) {
          const attrs = m[1] || '';
          const body = m[2] || '';
          if (!body.trim() || /\bsrc=/i.test(attrs)) continue;
          const typeMatch = attrs.match(/\btype=["']([^"']+)["']/i);
          const scriptType = (typeMatch?.[1] || '').toLowerCase();
          if (scriptType === 'importmap' || scriptType === 'application/json' || scriptType === 'application/ld+json') {
            try {
              JSON.parse(body);
            } catch (err) {
              errors.push({
                file: file.path,
                message: `Invalid JSON inside <script type="${scriptType}">: ${err instanceof Error ? err.message : 'parse error'}`,
                severity: 'error',
              });
            }
            continue;
          }
          try {
            await esbuild.transform(body, {
              loader: 'js',
              sourcefile: `${file.path}#inline-script`,
              format: scriptType === 'module' ? 'esm' : undefined,
            });
          } catch (err) {
            const esbuildErr = err as { errors?: esbuild.Message[]; message?: string };
            const first = esbuildErr?.errors?.[0];
            errors.push({
              file: file.path,
              line: first?.location?.line,
              column: first?.location?.column,
              message: `Inline <script> syntax error: ${first?.text || esbuildErr?.message || 'parse error'}`,
              severity: 'error',
            });
          }
        }
      } catch {
        // ignore read error
      }
    }
  }

  return {
    ok: errors.length === 0,
    stack,
    checkedFiles,
    errors,
    warnings,
  };
}

export function renderBuildErrorHtml(result: BuildWorkspaceResult): string {
  const items = result.errors
    .map((e) => {
      const loc = [e.file, e.line ? `line ${e.line}${e.column ? `:${e.column}` : ''}` : ''].filter(Boolean).join(':');
      return `<li style="padding:10px 12px;border:1px solid #fecaca;background:#fff;border-radius:8px;margin-bottom:8px">
        <div style="font-weight:600;color:#991b1b;font-size:12px;margin-bottom:4px">${escapeHtml(loc)}</div>
        <pre style="margin:0;white-space:pre-wrap;font-size:12px;color:#7f1d1d">${escapeHtml(e.message)}</pre>
      </li>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>Build Error</title>
</head>
<body style="margin:0;min-height:100vh;padding:24px;font-family:system-ui,-apple-system,sans-serif;background:#fef2f2;color:#7f1d1d;box-sizing:border-box">
  <main style="max-width:680px;margin:0 auto">
    <h1 style="font-size:18px;margin:0 0 6px">Build Error</h1>
    <p style="font-size:13px;margin:0 0 16px;color:#991b1b">${escapeHtml(result.summary)}</p>
    <ul style="list-style:none;padding:0;margin:0">${items}</ul>
  </main>
  <script>
    try {
      window.parent.postMessage({
        type: 'handsmobile-preview-error',
        message: ${JSON.stringify(result.errors.map((e) => `${e.file}${e.line ? `:${e.line}` : ''}: ${e.message}`).join(' | ').slice(0, 1000))},
        source: ${JSON.stringify(result.errors[0]?.file || 'build')},
        line: ${JSON.stringify(result.errors[0]?.line)}
      }, '*');
    } catch (_) {}
  </script>
</body>
</html>`;
}

function detectApiEndpoints(workspaceDir: string, paths: string[]): string[] {
  const routes: string[] = [];
  for (const p of paths.slice(0, 40)) {
    if (!/\.(py|js|ts|mjs|go|rs)$/i.test(p)) continue;
    try {
      const content = readWorkspaceFile(workspaceDir, p);
      // FastAPI / Flask / Express / Fastify route discovery
      const pyRx = /@(?:app|router|bp)\.(get|post|put|patch|delete|route)\(\s*["']([^"']+)["']/gi;
      let m: RegExpExecArray | null;
      while ((m = pyRx.exec(content)) !== null && routes.length < 16) {
        routes.push(`${m[1].toUpperCase()} ${m[2]}`);
      }
      const jsRx = /\b(?:app|router|fastify)\.(get|post|put|patch|delete)\(\s*["']([^"']+)["']/gi;
      while ((m = jsRx.exec(content)) !== null && routes.length < 16) {
        routes.push(`${m[1].toUpperCase()} ${m[2]}`);
      }
    } catch {
      // skip unreadable
    }
  }
  return Array.from(new Set(routes));
}

function suggestRunCommand(stack: DetectedStack, entry?: string): string {
  switch (stack) {
    case 'python':
      return entry ? `python3 ${entry}` : 'python3 main.py';
    case 'node':
      return entry?.endsWith('.ts') ? `npx tsx ${entry}` : entry ? `node ${entry}` : 'npm start';
    case 'go':
      return 'go run .';
    case 'rust':
      return 'cargo run';
    default:
      return 'Open the Code or Terminal tab to inspect and run this project.';
  }
}

export async function renderProjectPreviewHtml(workspaceDir: string): Promise<string> {
  const files = listWorkspaceFiles(workspaceDir).filter((f) => !f.path.startsWith('dist/'));
  const paths = files.map((f) => f.path);
  const detected = detectProjectStack(paths);
  const diagnostics = await runWorkspaceDiagnostics(workspaceDir);
  const routes = detectApiEndpoints(workspaceDir, paths);
  const runCmd = suggestRunCommand(detected.stack, detected.entry);

  let snippet = '';
  if (detected.entry && paths.includes(detected.entry)) {
    try {
      snippet = readWorkspaceFile(workspaceDir, detected.entry).split(/\r?\n/).slice(0, 24).join('\n');
    } catch {
      snippet = '';
    }
  }

  const stackLabel = detected.stack.toUpperCase();
  const statusBg = diagnostics.ok ? '#f0fdf4' : '#fef2f2';
  const statusBorder = diagnostics.ok ? '#bbf7d0' : '#fecaca';
  const statusColor = diagnostics.ok ? '#166534' : '#b91c1c';
  const statusText = diagnostics.ok
    ? `Syntax verified (${diagnostics.checkedFiles} file${diagnostics.checkedFiles === 1 ? '' : 's'} checked)`
    : `${diagnostics.errors.length} syntax issue${diagnostics.errors.length === 1 ? '' : 's'} found`;

  const routesHtml =
    routes.length > 0
      ? `<section style="margin-top:16px">
          <h2 style="font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#475569;margin:0 0 8px">Detected Endpoints</h2>
          <ul style="list-style:none;padding:0;margin:0;display:grid;gap:6px">
            ${routes
              .map(
                (r) =>
                  `<li style="font-family:ui-monospace,monospace;font-size:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:6px 10px;color:#0f172a">${escapeHtml(r)}</li>`
              )
              .join('')}
          </ul>
        </section>`
      : '';

  const errorsHtml =
    diagnostics.errors.length > 0
      ? `<section style="margin-top:16px">
          <h2 style="font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#991b1b;margin:0 0 8px">Issues</h2>
          <ul style="list-style:none;padding:0;margin:0;display:grid;gap:6px">
            ${diagnostics.errors
              .slice(0, 8)
              .map(
                (e) =>
                  `<li style="font-family:ui-monospace,monospace;font-size:12px;background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:8px 10px;color:#7f1d1d">${escapeHtml(`${e.file}${e.line ? `:${e.line}` : ''} — ${e.message}`)}</li>`
              )
              .join('')}
          </ul>
        </section>`
      : '';

  const snippetHtml = snippet
    ? `<section style="margin-top:16px">
        <h2 style="font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#475569;margin:0 0 8px">Entry Preview (${escapeHtml(detected.entry || '')})</h2>
        <pre style="margin:0;background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow:auto;font-size:12px;line-height:1.5;max-height:240px">${escapeHtml(snippet)}</pre>
      </section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>${escapeHtml(readProjectTitle(workspaceDir))} — Project Preview</title>
</head>
<body style="margin:0;padding:24px;font-family:system-ui,-apple-system,sans-serif;background:#f6f7f9;color:#0f172a;box-sizing:border-box">
  <main style="max-width:680px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:20px;box-shadow:0 2px 10px rgba(15,23,42,.04)">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
      <div>
        <span style="display:inline-block;font-size:11px;font-weight:600;padding:3px 8px;border-radius:6px;background:#eff6ff;color:#1d4ed8;margin-bottom:6px">${escapeHtml(stackLabel)}</span>
        <h1 style="font-size:18px;margin:0">${escapeHtml(readProjectTitle(workspaceDir))}</h1>
      </div>
      <span style="font-size:12px;font-weight:500;padding:5px 10px;border-radius:8px;background:${statusBg};border:1px solid ${statusBorder};color:${statusColor}">${escapeHtml(statusText)}</span>
    </div>
    <div style="margin-top:14px;padding:10px 12px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;font-family:ui-monospace,monospace;font-size:12px;color:#334155">
      Run command: <strong>${escapeHtml(runCmd)}</strong>
    </div>
    ${errorsHtml}
    ${routesHtml}
    ${snippetHtml}
    <section style="margin-top:16px">
      <h2 style="font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#475569;margin:0 0 8px">Files (${files.length})</h2>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${files
          .slice(0, 32)
          .map(
            (f) =>
              `<span style="font-family:ui-monospace,monospace;font-size:11px;padding:4px 8px;background:#f1f5f9;border-radius:6px;color:#334155">${escapeHtml(f.path)}</span>`
          )
          .join('')}
      </div>
    </section>
  </main>
</body>
</html>`;
}
