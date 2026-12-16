import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const { name } = JSON.parse(await readFile('package.json', 'utf8'));
const css = await readFile('src/client/styles/layout.css', 'utf8');

await build({
  entryPoints: ['src/server/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  loader: { '.css': 'text' },
});

await build({
  entryPoints: ['src/client/index.tsx'],
  outfile: 'dist/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives/client'],
  banner: {
    js: `window.__ModuleLoader__.load({
      id: ${JSON.stringify(name)},
      meta: () => ({ stylesheets: { 'layout.css': { text: () => ${JSON.stringify(css)} } } }),
      factory(require) {
        const module = { exports: {} };`,
  },
  footer: { js: 'return module.exports; } });' },
});

const licenses = await Promise.all(
  ['openid-client', 'oauth4webapi', 'jose'].map(async (name) => {
    const dir = 'node_modules/' + name;
    const { version } = JSON.parse(await readFile(dir + '/package.json', 'utf8'));
    return name + ' ' + version + '\n\n' + (await readFile(dir + '/LICENSE.md', 'utf8'));
  }),
);
await writeFile('dist/THIRD-PARTY-NOTICES.txt', licenses.join('\n'));
