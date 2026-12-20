const fs = require('node:fs');
const path = require('node:path');

const next = process.argv[2]?.replace(/^v/, '');
if (!next || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(next)) {
  console.error('Usage: bun run bump <x.y.z> (e.g. bun run bump 0.2.0)');
  process.exit(1);
}

const root = path.resolve(__dirname, '..');

function updateJson(relPath) {
  const file = path.join(root, relPath);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.version = next;
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

function updateCargoToml(relPath) {
  const file = path.join(root, relPath);
  const raw = fs.readFileSync(file, 'utf8');
  const updated = raw.replace(/^version = "[^"]+"/m, `version = "${next}"`);
  if (raw === updated) {
    throw new Error(`Could not find version field in ${relPath}`);
  }
  fs.writeFileSync(file, updated);
}

updateJson('package.json');
updateJson('src-tauri/tauri.conf.json');
updateCargoToml('src-tauri/Cargo.toml');
updateCargoToml('src-tauri/engine/Cargo.toml');

console.log(`Updated version to ${next} in:`);
console.log('  - package.json');
console.log('  - src-tauri/tauri.conf.json');
console.log('  - src-tauri/Cargo.toml');
console.log('  - src-tauri/engine/Cargo.toml');
console.log(`\nNext steps:\n  git commit -am "chore: release v${next}"\n  git tag v${next}\n  git push origin HEAD v${next}`);
