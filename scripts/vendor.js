// Copies browser-ready dependencies into public/js/vendor. Run after upgrading them.
import { cpSync, mkdirSync } from 'node:fs';
import { build } from 'esbuild';
const from = 'node_modules/tinybase/min/', to = 'public/js/vendor/tinybase/';
mkdirSync(to, { recursive: true });
cpSync(from + 'index.js', to + 'tinybase.js');
cpSync(from + 'persisters/persister-indexed-db/index.js', to + 'persister-indexed-db.js');
cpSync(from + 'synchronizers/synchronizer-ws-client/index.js', to + 'synchronizer-ws-client.js');
cpSync('node_modules/preact/dist/preact.mjs', 'public/js/vendor/preact.mjs');
cpSync('node_modules/preact/LICENSE', 'public/js/vendor/preact.LICENSE');
cpSync('node_modules/preact-iso/LICENSE', 'public/js/vendor/preact-iso.LICENSE');
await build({
  entryPoints: ['node_modules/preact-iso/src/router.js'],
  bundle: true,
  format: 'esm',
  minify: true,
  outfile: 'public/js/vendor/preact-router.mjs',
  plugins: [{
    name: 'shared-preact',
    setup(builder) {
      builder.onResolve({ filter: /^preact$/ }, () => ({ path: './preact.mjs', external: true }));
    }
  }]
});
console.log('vendored browser dependencies');
