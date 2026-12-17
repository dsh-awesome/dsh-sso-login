// Shared by every @dsh-awesome plugin. Keep this file identical across them.
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const { name, dsh } = JSON.parse(await readFile('package.json', 'utf8'));
const css = await readFile('src/client/styles/layout.css', 'utf8');

// Stale files in dist would ship with the next npm pack.
await rm('dist', { recursive: true, force: true });
await mkdir('dist');

const server = await build({
  entryPoints: ['src/server/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  metafile: true,
  loader: { '.css': 'text', '.py': 'text' },
  // Native addons stay out of the bundle; the libraries fall back to JavaScript without them.
  external: ['*.node', 'cpu-features'],
  // Bundled CommonJS libraries call require and read __dirname.
  banner: {
    js: "import { createRequire } from 'node:module';const require = createRequire(import.meta.url);const __dirname = import.meta.dirname;",
  },
});

const client = await build({
  entryPoints: ['src/client/index.tsx'],
  outfile: 'dist/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  metafile: true,
  loader: { '.png': 'dataurl' },
  // Host client modules a plugin reuses come from DSH's module table, as listed in dsh.client.external.
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives/client', ...(dsh.client.external ?? [])],
  banner: {
    js: `window.__ModuleLoader__.load({
      id: ${JSON.stringify(name)},
      meta: () => ({ stylesheets: { 'layout.css': { text: () => ${JSON.stringify(css)} } } }),
      factory(require) {
        const module = { exports: {} };`,
  },
  footer: { js: 'return module.exports; } });' },
});

// Every bundled package's licence travels with each copy of dist, including indirect dependencies.
const packages = new Set();
for (const { metafile } of [server, client]) {
  for (const input of Object.keys(metafile.inputs)) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (match) packages.add(match[1]);
  }
}
const notices = [];
for (const dir of [...packages].sort()) {
  const manifest = JSON.parse(await readFile(dir + '/package.json', 'utf8'));
  const licence = (await readdir(dir)).find((file) => /^(licen[cs]e|copying)(\.|$)/i.test(file));
  if (!licence) throw new Error(`${manifest.name} ${manifest.version} has no licence file to ship`);
  notices.push(`${manifest.name} ${manifest.version}\n\n${(await readFile(dir + '/' + licence, 'utf8')).trim()}\n`);
}
if (notices.length) await writeFile('dist/THIRD-PARTY-NOTICES.txt', notices.join('\n'));
