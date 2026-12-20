const { mkdirSync } = require('node:fs');
const { spawnSync } = require('node:child_process');

const go = Bun.which('go');
if (!go) {
  console.error('Go not found in PATH. Install Go 1.23 or newer from https://go.dev/dl/ and check "go version" in this terminal.');
  process.exit(1);
}

mkdirSync('bin', { recursive: true });
const output = process.platform === 'win32' ? 'bin/brrr-engine.exe' : 'bin/brrr-engine';
const build = spawnSync(go, ['build', '-trimpath', '-ldflags=-s -w', '-o', output, '.'], {
  stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0' }
});
if (build.error) {
  console.error(`Could not run ${go}: ${build.error.message}`);
} else if (build.status !== 0) {
  console.error(`Backend build failed using ${go} (${build.signal || 'exit ' + build.status}).`);
}
process.exit(build.status ?? 1);
