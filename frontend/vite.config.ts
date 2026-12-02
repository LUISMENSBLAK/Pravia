import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import type { Plugin, ProxyOptions } from 'vite';
import { assertFrontendDeployment } from './src/config/deploymentGuard.ts';

function pdfImageDecoders(): Plugin {
  const require = createRequire(import.meta.url);
  const packageFile = require.resolve('pdfjs-dist/package.json');
  const { version } = JSON.parse(readFileSync(packageFile, 'utf8')) as { version: string };
  const directory = `assets/pdfjs-${version}/`;
  // PDF.js imports these exact filenames at runtime, so the usual hashed Vite
  // asset URLs do not work. The directory itself is versioned for CDN caching.
  const assets = new Map([
    'jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js',
    'LICENSE_JBIG2', 'LICENSE_PDFJS_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_OPENJPEG',
  ].map(name => [name, readFileSync(join(dirname(packageFile), 'wasm', name))] as const));
  return {
    name: 'pravia-pdf-image-decoders',
    configureServer(server) {
      const prefix = `${server.config.base}${directory}`;
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0] || '';
        const name = path.startsWith(prefix) ? path.slice(prefix.length) : '';
        const bytes = assets.get(name);
        if (!bytes || (request.method !== 'GET' && request.method !== 'HEAD')) return next();
        response.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/plain; charset=utf-8');
        response.setHeader('Content-Length', bytes.length);
        response.end(request.method === 'HEAD' ? undefined : bytes);
      });
    },
    generateBundle() {
      for (const [name, source] of assets) this.emitFile({ type: 'asset', fileName: directory + name, source });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  assertFrontendDeployment(env, mode);

  const localApiProxyTarget = String(env.LOCAL_API_PROXY_TARGET || '').trim().replace(/\/+$/, '');
  const localApiProxy = localApiProxyTarget
    ? {
        '/api': {
          target: localApiProxyTarget,
          changeOrigin: true,
          secure: true,
          configure(proxy) {
            // El navegador habla same-origin con Vite. El proxy no debe reenviar
            // el Origin local a un backend productivo con allowlist estricta.
            proxy.on('proxyReq', (proxyRequest) => proxyRequest.removeHeader('origin'));
          },
        } satisfies ProxyOptions,
      }
    : undefined;

  return {
    plugins: [react(), pdfImageDecoders()],
    // PDF.js API and worker must resolve from the same installed package.
    // Prebundling can retain an older API after dependency updates while the
    // worker URL points to the new version, making every PDF preview fail.
    optimizeDeps: { exclude: ['pdfjs-dist'] },
    server: {
      host: '127.0.0.1',
      port: 4173,
      proxy: localApiProxy,
    },
    preview: {
      host: '127.0.0.1',
      port: 4173,
      proxy: localApiProxy,
    },
    test: {
      environment: 'jsdom',
      setupFiles: './src/test/setup.ts',
      exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
      css: true,
      // Los archivos ejercitan la aplicación completa. Un solo worker evita
      // transformar en paralelo los mismos route chunks. El margen explícito
      // evita falsos negativos cuando jsdom carga rutas completas bajo la
      // regresión global, sin alterar aserciones ni cobertura funcional.
      maxWorkers: 1,
      testTimeout: 15_000,
    },
  };
});
