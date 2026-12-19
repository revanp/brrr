const { spawnSync } = require('node:child_process');
const { mkdirSync, rmSync } = require('node:fs');
const platform = process.platform;
rmSync('bin', { recursive: true, force: true });
mkdirSync('bin');
const output = platform === 'win32' ? 'bin/brrr-engine.exe' : 'bin/brrr-engine';
const build = spawnSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', output, '.'], {
  stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0' }
});
process.exit(build.status ?? 1);
