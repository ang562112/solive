// Bundles src/web/main.js (and everything it imports, @solana/kit included) into public/app.js.
// Same esbuild settings as the HSK demo site (tap-lounge-hsk/site/build.mjs). Run: npm run build
// public/app.js is generated and git-ignored; test/no-secrets.test.mjs checks it holds no .dev.vars value.
// fileURLToPath (not URL.pathname) so a folder name with spaces or Korean is not %-encoded.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

await build({
  entryPoints: [fileURLToPath(new URL('./src/web/main.js', import.meta.url))],
  outfile: fileURLToPath(new URL('./public/app.js', import.meta.url)),
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  logLevel: 'info',
});
