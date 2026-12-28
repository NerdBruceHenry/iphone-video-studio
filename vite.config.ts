import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

function pwa(): Plugin {
  const ortFiles = [
    'ort-wasm-simd-threaded.asyncify.mjs',
    'ort-wasm-simd-threaded.asyncify.wasm',
  ];
  return {
    name: 'local-pwa',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0];
        const name = url.split('/ort/')[1];
        if (name && ortFiles.includes(name)) {
          res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
          fs.createReadStream(path.resolve('node_modules/onnxruntime-web/dist', name)).pipe(res);
          return;
        }
        next();
      });
    },
    closeBundle() {
      const dist = path.resolve('dist');
      if (!fs.existsSync(dist)) return;
      fs.mkdirSync(path.join(dist, 'ort'), { recursive: true });
      for (const f of ortFiles) {
        fs.copyFileSync(path.resolve('node_modules/onnxruntime-web/dist', f), path.join(dist, 'ort', f));
      }
      // Keep only one copy of the speech recognition runtime.
      const assetsDir = path.join(dist, 'assets');
      for (const name of fs.readdirSync(assetsDir)) {
        const match = name.match(/^ort-wasm-simd-threaded\.asyncify-.*\.wasm$/);
        if (!match) continue;
        for (const js of fs.readdirSync(assetsDir).filter(f => f.endsWith('.js'))) {
          const file = path.join(assetsDir, js);
          const content = fs.readFileSync(file, 'utf8');
          if (content.includes(name)) {
            fs.writeFileSync(file, content.split(name).join('../ort/ort-wasm-simd-threaded.asyncify.wasm'));
          }
        }
        fs.unlinkSync(path.join(assetsDir, name));
      }

      const files: string[] = [];
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else files.push(path.relative(dist, full).split(path.sep).join('/'));
        }
      };
      walk(dist);
      // Speech recognition assets are cached only when the user enables that feature.
      const initial = files.filter(f =>
        f !== 'sw.js' && !f.startsWith('ort/') && !f.includes('asr.worker') && !f.endsWith('.map'));
      const version = Date.now().toString(36);
      const sw = `
const CACHE = 'lumiere-${version}';
const RUNTIME = 'lumiere-runtime';
const FILES = ${JSON.stringify(initial)};
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new URL(f, self.registration.scope).href))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('lumiere-') && k !== CACHE && k !== RUNTIME).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.open(CACHE).then(c => c.match(new URL('index.html', self.registration.scope).href))));
    return;
  }
  event.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(RUNTIME).then(c => c.put(req, copy));
    }
    return res;
  })));
});
`;
      fs.writeFileSync(path.join(dist, 'sw.js'), sw);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), pwa()],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2500 },
  server: { port: 5178 },
});
