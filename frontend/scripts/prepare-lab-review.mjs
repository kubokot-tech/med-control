import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const source = new URL('../../experiments/hitl/', import.meta.url);
const out = new URL('../public/lab-review/', import.meta.url);
const require = createRequire(import.meta.url);
const pdfjs = dirname(require.resolve('pdfjs-dist/package.json'));
await mkdir(out, { recursive: true });
const html = (await readFile(new URL('index.html', source), 'utf8'))
  .replace('<style>/* HITL_STYLES */</style>', '<link rel="stylesheet" href="/lab-review/styles.css">')
  .replace('/* HITL_ASSETS */', '{"embedded":true}')
  .replace('<script type="module">/* HITL_APP */</script>', '<script type="module" src="/lab-review/app.mjs"></script>');
await Promise.all([
  writeFile(new URL('workspace.txt', out), html),
  ...['styles.css', 'app.mjs', 'charts.mjs', 'detect.mjs', 'layout.mjs', 'completion.mjs']
    .map(name => copyFile(new URL(name, source), new URL(name, out))),
  ...['pdf.min.mjs', 'pdf.worker.min.mjs'].map(name =>
    copyFile(join(pdfjs, 'legacy', 'build', name), new URL(name, out))),
  copyFile(join(pdfjs, 'LICENSE'), new URL('PDFjs-LICENSE.txt', out)),
]);
