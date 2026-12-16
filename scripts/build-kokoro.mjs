import { build } from 'esbuild';
import { mkdir, copyFile, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static module worker, separate from both the Next client and server bundles.
const out = 'public/vendor/kokoro-v1';
const assets = dirname(fileURLToPath(import.meta.resolve('@huggingface/transformers')));
const kokoro = dirname(fileURLToPath(import.meta.resolve('kokoro-js')));
await mkdir(`${out}/voices`, { recursive: true });
for (const ext of ['mjs', 'wasm']) {
  const name = `ort-wasm-simd-threaded.jsep.${ext}`;
  await copyFile(join(assets, name), join(out, name));
}
await copyFile(join(kokoro, '../LICENSE'), `${out}/LICENSE.txt`);
for (const voice of [
  'af_heart',
  'bf_emma',
  'af_bella',
  'af_nicole',
  'af_sky',
  'bf_isabella',
  'am_michael',
  'bm_george',
]) {
  await copyFile(join(kokoro, `../voices/${voice}.bin`), `${out}/voices/${voice}.bin`);
}
await build({
  entryPoints: ['scripts/kokoro-worker.mjs'],
  outfile: `${out}/speech.js`,
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  minify: true,
  plugins: [
    {
      name: 'local-kokoro-voices',
      setup(ctx) {
        // kokoro-js 1.2.1 hardcodes its voice URL. Serve the exact presets
        // shipped by the pinned npm package even when the model hub is offline.
        ctx.onLoad({ filter: /\/kokoro-js\/dist\/kokoro\.js$/ }, async ({ path }) => {
          const src = await readFile(path, 'utf8');
          const prefix =
            'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/';
          if (!src.includes(prefix))
            throw new Error('Check the voice loader before upgrading kokoro-js');
          return { contents: src.replace(prefix, '/vendor/kokoro-v1/voices/'), loader: 'js' };
        });
      },
    },
  ],
});
