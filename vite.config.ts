import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import { resolveBuildFirebaseConfig } from './src/lib/firebaseConfig.ts';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

const pkg = JSON.parse(fs.readFileSync(path.resolve(ROOT_DIR, 'package.json'), 'utf-8')) as {
  version?: string;
};

function readOptionalFirebaseConfigText(): string | null {
  const cfgPath = path.resolve(ROOT_DIR, 'firebase-applet-config.json');
  try {
    return fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf-8') : null;
  } catch {
    return null;
  }
}

export default defineConfig(() => {
  const buildNum = Number(process.env.VITE_APP_BUILD || 0);
  const firebaseConfig = resolveBuildFirebaseConfig({
    fileText: readOptionalFirebaseConfigText(),
    envJson: process.env.VITE_FIREBASE_CONFIG || null,
  });

  return {
    define: {
      __APP_VERSION__: JSON.stringify(process.env.VITE_APP_VERSION || pkg.version || '1.0.0'),
      __APP_BUILD__: JSON.stringify(Number.isFinite(buildNum) && buildNum > 0 ? buildNum : 0),
      __APP_COMMIT__: JSON.stringify((process.env.VITE_APP_COMMIT || '').trim()),
      __GITHUB_REPO__: JSON.stringify((process.env.VITE_GITHUB_REPO || '').trim()),
      __DEFAULT_BACKEND_URL__: JSON.stringify((process.env.VITE_DEFAULT_BACKEND_URL || '').trim()),
      __FIREBASE_CONFIG__: JSON.stringify(firebaseConfig),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(ROOT_DIR, 'dist');
          const srcAssets = path.resolve(ROOT_DIR, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(ROOT_DIR, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
