'use strict';
// Builds the extension bundles from src/ with esbuild. The output is committed
// (extension/) so the unpacked extension can be loaded straight from the repo.
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '..');

let esbuild;
try {
  esbuild = require('esbuild');
} catch (_) {
  console.error('esbuild is not installed. Run `npm install` first.');
  process.exit(1);
}

const shared = {
  bundle: true,
  format: 'iife',
  target: ['chrome110', 'edge110'],
  logLevel: 'warning',
  // Readable output: this project ships reviewable source, not minified blobs.
  // utf8 keeps Chinese UI literals (option labels) legible in the bundle.
  charset: 'utf8',
  minify: false,
  legalComments: 'none',
  sourcemap: false
};

const builds = [
  { entryPoints: [path.join(root, 'src/content/index.ts')], outfile: path.join(root, 'extension/content.js') },
  { entryPoints: [path.join(root, 'src/content/listing.ts')], outfile: path.join(root, 'extension/listing.js') },
  { entryPoints: [path.join(root, 'src/content/offer1688.ts')], outfile: path.join(root, 'extension/offer1688.js') },
  { entryPoints: [path.join(root, 'src/options/options.ts')], outfile: path.join(root, 'extension/options.js') },
  { entryPoints: [path.join(root, 'src/background/index.ts')], outfile: path.join(root, 'extension/background.js') }
];

(async () => {
  for (const config of builds) {
    await esbuild.build({ ...shared, ...config });
    const size = fs.statSync(config.outfile).size;
    console.log(`built ${path.relative(root, config.outfile)} (${size} bytes)`);
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
