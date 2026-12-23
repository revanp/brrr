const fs = require('node:fs');
const path = require('node:path');

// The updater looks up `{os}-{arch}-{installer}` first, then falls back to `{os}-{arch}`.
// It rejects a payload that does not match how the app was installed on Linux.
const TARGET_RULES = [
  { key: 'linux-x86_64', prefix: 'linux-x64-', suffixes: ['.AppImage'] },
  { key: 'linux-x86_64-deb', prefix: 'linux-x64-', suffixes: ['.deb'] },
  { key: 'linux-x86_64-rpm', prefix: 'linux-x64-', suffixes: ['.rpm'] },
  { key: 'windows-x86_64', prefix: 'windows-x64-', suffixes: ['.exe', '.msi'] },
  { key: 'windows-x86_64-msi', prefix: 'windows-x64-', suffixes: ['.msi'] },
  { key: 'darwin-aarch64', prefix: 'macos-arm64-', suffixes: ['.app.tar.gz'] },
  { key: 'darwin-x86_64', prefix: 'macos-x64-', suffixes: ['.app.tar.gz'] },
];

function buildLatestJson({ filesDir, repo, tag, version, notes = '', pubDate = new Date().toISOString() }) {
  const entries = fs.readdirSync(filesDir);
  const platforms = {};

  for (const rule of TARGET_RULES) {
    for (const suffix of rule.suffixes) {
      const artifact = entries.find(
        (name) => name.startsWith(rule.prefix) && name.endsWith(suffix)
      );
      if (!artifact) continue;
      const sigName = `${artifact}.sig`;
      if (!entries.includes(sigName)) continue;
      const signature = fs.readFileSync(path.join(filesDir, sigName), 'utf8').trim();
      platforms[rule.key] = {
        signature,
        url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(artifact)}`,
      };
      break;
    }
  }

  return {
    version,
    notes,
    pub_date: pubDate,
    platforms,
  };
}

if (require.main === module) {
  const filesDir = process.argv[2] || 'release-files';
  const tag = process.env.GITHUB_REF_NAME;
  const repo = process.env.GITHUB_REPOSITORY || 'revanp/brrr';
  if (!tag) {
    console.error('GITHUB_REF_NAME is required');
    process.exit(1);
  }
  const version = tag.replace(/^v/, '');
  const manifest = buildLatestJson({ filesDir, repo, tag, version });
  if (Object.keys(manifest.platforms).length === 0) {
    console.error('No signed updater artifacts found in ' + filesDir);
    process.exit(1);
  }
  const outPath = path.join(filesDir, 'latest.json');
  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Generated ${outPath} with platforms: ${Object.keys(manifest.platforms).join(', ')}`);
}

module.exports = { buildLatestJson };
