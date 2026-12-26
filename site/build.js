// Assembles the GitHub Page. The demo runs the real engine, not a copy of its rules.
import fs from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const out = new URL('_site/', root);
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out);
for (const file of ['site/index.html', 'site/site.css', 'site/demo.js', 'src/engine.js', 'src/presets.js', 'public/icon.svg', 'site/dashboard.png']) {
  await fs.copyFile(new URL(file, root), new URL(file.split('/').pop(), out));
}
console.log('Built _site');
