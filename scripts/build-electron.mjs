import { build } from 'esbuild';

export const options = {
  entryPoints: ['electron/main.ts', 'electron/preload.ts'],
  bundle: true, platform: 'node', format: 'cjs', target: 'node22',
  external: ['electron', 'pdf-parse', 'mammoth'], outdir: 'dist-electron', outExtension: { '.js': '.cjs' },
  sourcemap: true,
};
await build(options);
