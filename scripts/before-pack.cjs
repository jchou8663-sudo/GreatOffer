const { mkdir, readFile } = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const tar = require('tar');

// npm installs native optional dependencies for the host. Cross-packaging Windows
// must explicitly supply the matching N-API binary used by PDF text extraction.
module.exports = async function beforePack(context) {
  if (context.electronPlatformName !== 'win32') return;
  if (context.arch !== 1) throw new Error('当前 Windows 打包仅支持 x64');
  const name = '@napi-rs/canvas-win32-x64-msvc';
  const canvas = require('@napi-rs/canvas/package.json');
  const version = canvas.optionalDependencies[name];
  const appDir = context.packager.info.appDir;
  const destination = path.join(appDir, 'node_modules', name);
  try {
    const installed = JSON.parse(await readFile(path.join(destination, 'package.json'), 'utf8'));
    if (installed.version === version) return;
  } catch {}
  if (!process.env.npm_execpath) throw new Error('请通过 npm run dist:win 或 npm run dist:win:zip 打包');
  const cache = path.join(appDir, '.build-cache');
  await mkdir(cache, { recursive: true });
  const result = JSON.parse(execFileSync(process.execPath, [process.env.npm_execpath, 'pack', `${name}@${version}`, '--json', '--pack-destination', cache], { encoding: 'utf8' }));
  await mkdir(destination, { recursive: true });
  await tar.x({ file: path.join(cache, result[0].filename), cwd: destination, strip: 1, strict: true });
};
