import { cp, mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const output = join(root, 'dist');
const pages = ['index.html', 'landing.html', 'features.html', 'help.html', 'about.html'];
const pageAssets = [];
for (const page of pages) {
  const html = await readFile(join(root, page), 'utf8');
  pageAssets.push(...[...html.matchAll(/(?:src|href)=["']\.\/([^"'?#]+)["']/g)].map((match) => match[1]));
}
const checkedAssets = [...new Set(pageAssets)];
for (const asset of checkedAssets) {
  const path = resolve(root, asset);
  if (!path.startsWith(root + '\\') && !path.startsWith(root + '/')) throw new Error('Invalid local asset path.');
  await stat(path);
}
await mkdir(output, { recursive: true });
for (const file of ['index.html', 'landing.html', 'features.html', 'help.html', 'about.html', 'landing.css', 'public-pages.css', 'app.js', 'styles.css']) await cp(join(root, file), join(output, file));
const builtHtml = await readFile(join(output, 'index.html'), 'utf8');
const builtApp = await readFile(join(output, 'app.js'), 'utf8');
if (!builtHtml.includes('name="mobiletracker-api"') || !builtApp.includes('dc_csrf')) throw new Error('Built dashboard is missing same-origin API/CSRF configuration.');
const moduleAssets = [...builtApp.matchAll(/from\s+['"](\.\/[^'"]+)['"]/g)].map((match) => match[1]);
for (const asset of moduleAssets) {
  const source = resolve(root, asset);
  if (!source.startsWith(root + '\\') && !source.startsWith(root + '/')) throw new Error('Invalid dashboard module path.');
  await stat(source);
  const destination = resolve(output, asset.slice(2));
  if (!destination.startsWith(output + '\\') && !destination.startsWith(output + '/')) throw new Error('Invalid dashboard output path.');
  await mkdir(dirname(destination), { recursive: true });
  await cp(source, destination);
  const [sourceText, builtText] = await Promise.all([readFile(source, 'utf8'), readFile(destination, 'utf8')]);
  if (sourceText !== builtText) throw new Error('Built dashboard module differs from source: ' + asset);
}
process.stdout.write('Static RTL site and dashboard built to web/dist (' + (checkedAssets.length + 1 + moduleAssets.length) + ' checked assets).\n');
