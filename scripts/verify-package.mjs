import { open, access } from 'node:fs/promises';
import path from 'node:path';
const directory = path.resolve(process.argv[2] ?? 'release/win-unpacked');
const file = await open(path.join(directory, 'resources/app.asar'));
try {
  const header = Buffer.alloc(16); await file.read(header, 0, 16, 0);
  const jsonSize = header.readUInt32LE(12);
  if (jsonSize > 32 * 1024 * 1024) throw new Error('ASAR header too large');
  const json = Buffer.alloc(jsonSize); await file.read(json, 0, jsonSize, 16);
  const root = JSON.parse(json.toString());
  const entry = relative => relative.split('/').reduce((node, name) => node?.files?.[name], root);
  for (const relative of ['dist/index.html', 'dist/audio-worklet.js', 'dist-electron/main.cjs', 'dist-electron/preload.cjs', 'node_modules/pdf-parse/package.json', 'node_modules/mammoth/package.json']) {
    if (!entry(relative)) throw new Error(`Missing packaged file: ${relative}`);
  }
  const native = 'node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node';
  if (!entry(native)?.unpacked) throw new Error('Windows PDF native module is missing or was not unpacked');
  await access(path.join(directory, 'resources/app.asar.unpacked', native));
  const exe = await open(path.join(directory, 'Interview Workbench.exe'));
  try { const mz = Buffer.alloc(2); await exe.read(mz, 0, 2, 0); if (mz.toString() !== 'MZ') throw new Error('Invalid Windows executable'); } finally { await exe.close(); }
  console.log('Windows package structure verified: executable, renderer, preload, audio worklet, document parsers and x64 native PDF module.');
} finally { await file.close(); }
